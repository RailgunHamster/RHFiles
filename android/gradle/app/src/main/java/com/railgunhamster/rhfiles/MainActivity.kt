package com.railgunhamster.rhfiles

import android.content.ClipData
import android.content.Intent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.res.Configuration
import android.content.IntentFilter
import android.graphics.Color
import android.net.Uri
import android.os.*
import android.provider.Settings
import android.provider.MediaStore
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.core.content.FileProvider
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.core.view.ViewCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors

/** Only the trusted main frame gets this bridge. I/O never runs on Android's UI thread. */
class MainActivity : TauriActivity() {
  private val workspaceTexture = WorkspaceTexture()
  // Called by the Cordis workspace on the Activity's UI thread. The original
  // WebView retains keyboard, drag, IME and platform back dispatch.
  @androidx.annotation.Keep
  fun workspaceSurface(): android.view.Surface? = onUi { appWebView?.let { workspaceTexture.attach(it) } }
  @androidx.annotation.Keep
  fun workspaceVisible(visible: Boolean): Boolean = onUi { workspaceTexture.show(visible) }
  private val connectionControl=Executors.newSingleThreadExecutor()
  private val io=Executors.newFixedThreadPool(3)
  private val mediaIo=Executors.newFixedThreadPool(2)
  internal val storage by lazy {NativeStorage(applicationContext)}
  internal val pdfReads by lazy {PdfReadSession(storage)}
  internal val updates by lazy {AppUpdates.get(this)}
  private val thumbnailDelegate=lazy {MediaThumbnails(storage)}
  internal val thumbnails by thumbnailDelegate
  internal val appIcons by lazy {AppIcons(applicationContext)}
  internal val remoteImages by lazy {RemoteImages(storage.remote)}
  internal val adaptiveWindow by lazy {AdaptiveWindow(this){appWebView}}
  internal val lanDiscovery by lazy {LanDiscovery(applicationContext)}
  private var pendingUpdateInstall:Boolean
    get()=getSharedPreferences("updates-v1",Context.MODE_PRIVATE).getBoolean("pendingInstall",false)
    set(value){getSharedPreferences("updates-v1",Context.MODE_PRIVATE).edit().putBoolean("pendingInstall",value).commit()}
  internal var picker:((Any?,String?)->Unit)?=null
  internal var scanResult:((Any?,String?)->Unit)?=null
  internal var shared=JSONArray()
  internal var deliveryId=0L
  @Volatile internal var incomingImage:IncomingImage?=null
  internal fun clearDelivery(id:Long):Boolean {
    if(id!=deliveryId)return false
    val old=incomingImage
    incomingImage=null
    shared=JSONArray()
    if(old!=null)io.execute{old.cancel()}
    return true
  }
  internal var appWebView:WebView?=null
  internal var restoreNavigation=false
  internal val fileServerLaunchLock=Any()
  internal var fileServerLaunchHandled=false
  @Volatile internal var fileServerLaunchError:String?=null
  internal val paneTouch=PaneTouchRelay()
  internal val settingsLock=Any()
  internal val sharedConfig by lazy {ConfigSync(applicationContext,storage.remote,settingsLock)}
  internal val backup by lazy {SettingsBackup(applicationContext,storage.remote){updates.validateBackup(it)}}
  internal val backupUi by lazy {SettingsBackupUi(this,io,backup,{updates.config()}){payload,currentWeb->synchronized(settingsLock){
    UsageAnalysis.requireConnectionsIdle()
    val jobs=FileTasks.list(this);require((0 until jobs.length()).none{jobs.getJSONObject(it).optString("state") in listOf("queued","scanning","running","paused")}){"请先结束当前文件任务再导入配置"}
    sharedConfig.invalidate()
    updates.restoreSettings{val result=backup.apply(payload,currentWeb);RemoteStorage.discardReadSessions();result}
  }}}
  private var watching=false
  internal val mainHandler=Handler(Looper.getMainLooper())
  internal val changed=Runnable {appWebView?.evaluateJavascript("window.dispatchEvent(new Event('rhfiles-storage-changed'))",null)}
  internal fun locationsChanged(){mainHandler.post{appWebView?.evaluateJavascript("window.dispatchEvent(new Event('rhfiles-locations-changed'))",null)}}
  private val storageReceiver=object:BroadcastReceiver(){override fun onReceive(context:Context?,intent:Intent?){mainHandler.removeCallbacks(changed);mainHandler.postDelayed(changed,400)}}
  private val mediaObserver=object:android.database.ContentObserver(mainHandler){override fun onChange(selfChange:Boolean){mainHandler.removeCallbacks(changed);mainHandler.postDelayed(changed,800)}}
  private val backNavigation by lazy {
    AppBackNavigation({ script, reply ->
      val webView=appWebView
      if(webView==null) reply("true") else webView.evaluateJavascript(script) { result -> reply(result) }
    }, { moveTaskToBack(true) })
  }
  override fun onCreate(savedInstanceState:Bundle?) {
    restoreNavigation=savedInstanceState?.getBoolean("rhfilesRestoreNavigation",false)==true
    // Wry's startup version RPC times out after 10 seconds. A cold Chromium
    // provider can block the UI thread longer; its late reply then panics in
    // Wry. Initialize the provider before super starts that native runtime.
    WebView(applicationContext).destroy()
    super.onCreate(savedInstanceState)
    backup.recover()
    sharedConfig.recover()
    onBackPressedDispatcher.addCallback(this,object:OnBackPressedCallback(true){
      override fun handleOnBackPressed(){backNavigation.back()}
    })
    NativeAutomation.install(this);NativeAutomation.debugging(this)
    setSystemTheme(false);receive(intent)
    val filter=IntentFilter().apply{addAction(Intent.ACTION_MEDIA_MOUNTED);addAction(Intent.ACTION_MEDIA_UNMOUNTED);addAction(Intent.ACTION_MEDIA_REMOVED);addAction(Intent.ACTION_MEDIA_BAD_REMOVAL);addDataScheme("file")}
    if(Build.VERSION.SDK_INT>=33)registerReceiver(storageReceiver,filter,Context.RECEIVER_NOT_EXPORTED)else registerReceiver(storageReceiver,filter)
    watching=true
    try{contentResolver.registerContentObserver(MediaStore.Files.getContentUri("external"),true,mediaObserver)}catch(_:Exception){}
  }
  override fun onDestroy(){clearDelivery(deliveryId);workspaceTexture.close();pdfReads.close();connectionControl.shutdown();if(watching)unregisterReceiver(storageReceiver);contentResolver.unregisterContentObserver(mediaObserver);mainHandler.removeCallbacks(changed);if(thumbnailDelegate.isInitialized())thumbnails.close();RemoteStorage.discardReadSessions();sharedConfig.close();lanDiscovery.close();io.shutdown();mediaIo.shutdown();appWebView=null;super.onDestroy()}
  override fun onSaveInstanceState(outState:Bundle){outState.putBoolean("rhfilesRestoreNavigation",true);super.onSaveInstanceState(outState)}
  override fun onStart(){super.onStart();adaptiveWindow.start()}
  override fun onStop(){adaptiveWindow.stop();super.onStop()}
  override fun onConfigurationChanged(newConfig:Configuration){
    super.onConfigurationChanged(newConfig)
    appWebView?.post{adaptiveWindow.publish()}
  }
  override fun onNewIntent(intent:Intent) {super.onNewIntent(intent);setIntent(intent);receive(intent);if(intent.action==Intent.ACTION_VIEW||intent.action==Intent.ACTION_SEND||intent.action==Intent.ACTION_SEND_MULTIPLE)appWebView?.evaluateJavascript("window.dispatchEvent(new Event('rhfiles-incoming'))",null) else mainHandler.post(changed);if(intent.action=="com.railgunhamster.rhfiles.FILE_SERVER")appWebView?.post{appWebView?.evaluateJavascript("window.dispatchEvent(new Event('rhfiles-file-server-open'))",null)}}
  override fun onResume() {
    super.onResume()
    if(systemFullscreen) setSystemFullscreen(true)
    if(pendingUpdateInstall && (Build.VERSION.SDK_INT<26 || packageManager.canRequestPackageInstalls())) {
      pendingUpdateInstall=false
      mainHandler.post {if(!io.isShutdown)io.execute {try{installUpdate()}catch(e:Exception){runOnUiThread{android.widget.Toast.makeText(this,e.message ?: "安装更新失败",android.widget.Toast.LENGTH_LONG).show()}}}}
    }
  }
  internal fun installUpdate():String = try {
    val file=updates.installFile()
    onUi {
      if(Build.VERSION.SDK_INT>=26 && !packageManager.canRequestPackageInstalls()) {
        pendingUpdateInstall=true
        try{startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,Uri.parse("package:$packageName")))}catch(e:Exception){pendingUpdateInstall=false;throw e}
        "permission"
      } else {
        pendingUpdateInstall=false
        val uri=FileProvider.getUriForFile(this,"$packageName.fileprovider",file)
        startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri,"application/vnd.android.package-archive")
          .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION).apply {clipData=ClipData.newRawUri("RHFiles 更新",uri)})
        "installer"
      }
    }
  }catch(e:Exception){updates.installationFailed(e);throw e}
  internal fun <T> onUi(block:()->T):T {
    if(Looper.myLooper()==Looper.getMainLooper())return block()
    val task=java.util.concurrent.FutureTask<T>{block()};runOnUiThread(task);return task.get()
  }
  @Suppress("DEPRECATION") private fun receive(intent:Intent?) {
    if(intent?.action !in listOf(Intent.ACTION_SEND,Intent.ACTION_SEND_MULTIPLE,Intent.ACTION_VIEW)) return
    clearDelivery(deliveryId)
    deliveryId++
    if(intent?.action==Intent.ACTION_VIEW){
      incomingImage=IncomingImage(deliveryId,intent)
      return
    }
    val uris=mutableListOf<Uri>()
    intent?.clipData?.let {c->for(i in 0 until c.itemCount.coerceAtMost(1000)) c.getItemAt(i).uri?.let{uris.add(it)}}
    intent?.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)?.let{uris.add(it)}
    intent?.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)?.let{uris.addAll(it)}
    shared=JSONArray(uris.distinct().filter{it.scheme=="content"}.take(1000).map{it.toString()})
  }
  private var systemFullscreen=false
  internal fun setSystemFullscreen(enabled:Boolean) {
    systemFullscreen=enabled
    WindowCompat.getInsetsController(window,window.decorView).apply {
      systemBarsBehavior=WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      if(enabled) hide(WindowInsetsCompat.Type.systemBars()) else show(WindowInsetsCompat.Type.systemBars())
    }
    appWebView?.post{adaptiveWindow.publish()}
  }
  @Suppress("DEPRECATION") internal fun setSystemTheme(dark:Boolean) {
    val color=if(dark) Color.rgb(23,29,41) else Color.rgb(244,247,252)
    window.statusBarColor=color;window.navigationBarColor=color
    WindowCompat.getInsetsController(window,window.decorView).apply{isAppearanceLightStatusBars=!dark;isAppearanceLightNavigationBars=!dark}
  }
  override fun onWebViewCreate(webView:WebView) {
    super.onWebViewCreate(webView)
    appWebView=webView
    webView.setOnTouchListener{_,event->paneTouch.sample(event,webView.width,webView.height)?.let{webView.evaluateJavascript("window.RHFilesWorkbench?.touch($it)",null)};false}
    // Honor the responsive viewport instead of WebView's fixed layout width.
    webView.settings.useWideViewPort=true
    webView.addOnLayoutChangeListener{_,_,_,_,_,_,_,_,_->adaptiveWindow.publish()}
    ViewCompat.setOnApplyWindowInsetsListener(webView){_,insets->webView.post{if(appWebView===webView)adaptiveWindow.publish(insets)};insets}
    ViewCompat.setWindowInsetsAnimationCallback(webView,object:androidx.core.view.WindowInsetsAnimationCompat.Callback(androidx.core.view.WindowInsetsAnimationCompat.Callback.DISPATCH_MODE_CONTINUE_ON_SUBTREE){
      override fun onProgress(insets:androidx.core.view.WindowInsetsCompat,running:MutableList<androidx.core.view.WindowInsetsAnimationCompat>):androidx.core.view.WindowInsetsCompat {if(appWebView===webView)adaptiveWindow.publish(insets);return insets}
    })
    if(!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return
    WebViewCompat.addWebMessageListener(webView,"RHFilesNative",setOf("http://tauri.localhost","https://tauri.localhost")) {sourceView,message,_,mainFrame,reply->
      if(mainFrame && appWebView===sourceView && !io.isShutdown) {
        val request=try{JSONObject(message.data ?: "{}")}catch(_:Exception){null}
        if(request!=null) {
          val id=request.optInt("id");val command=request.optString("command");val args=request.optJSONObject("args") ?: JSONObject()
          val respond:(Any?,String?)->Unit={value,error->runOnUiThread {
            val response=JSONObject().put("id",id)
            if(error!=null) response.put("error",error) else response.put("result",value ?: JSONObject.NULL)
            try{reply.postMessage(response.toString())}catch(_:Exception){}
          }}
          val uiCommands=setOf("theme","window.fullscreen","settings","tree.pick","document.pick","usage.settings","shares","shares.clear","panes.touch","config.export.pick","config.import.pick","groups.scan","qr.scan","rhvideo.open","automation.status","automation.enable","automation.ui.list","automation.ui.invoke","automation.ui.set","automation.ui.scroll","automation.back","automation.media.state","automation.media.control","automation.grid.state","automation.grid.control")
          val work={try { nativeModules.invoke(command,args,respond) } catch(e:Exception) { respond(null,e.message ?: "系统操作失败") }}
          if(command in uiCommands||BuildConfig.RHVIDEO_QA_LOCAL_CLOCK&&command=="automation.qa.localClock") work() else if(command in setOf("groups.cancel","groups.diagnostics","text.preview.cancel","pdf.close"))connectionControl.execute(work) else if(command in setOf("media.thumbnail","media.image","view.image","app.icon"))mediaIo.execute(work) else io.execute(work)
        }
      }
    }
  }
  @Suppress("DEPRECATION") internal fun pick(tree:Boolean,respond:(Any?,String?)->Unit) {
    require(picker==null&&!backupUi.busy){"已有系统选择器打开"};picker=respond
    val intent=Intent(if(tree) Intent.ACTION_OPEN_DOCUMENT_TREE else Intent.ACTION_OPEN_DOCUMENT).apply {
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
      if(!tree) {type="*/*";addCategory(Intent.CATEGORY_OPENABLE);putExtra(Intent.EXTRA_ALLOW_MULTIPLE,true)}
    }
    try{startActivityForResult(intent,if(tree) 101 else 102)}catch(e:Exception){picker=null;throw e}
  }
  @Deprecated("Android result bridge") override fun onActivityResult(requestCode:Int,resultCode:Int,data:Intent?) {
    super.onActivityResult(requestCode,resultCode,data)
    if(requestCode==103){if(data?.getBooleanExtra("changed",false)==true)locationsChanged();val callback=scanResult;scanResult=null;try{callback?.invoke(if(resultCode==RESULT_OK)JSONObject().put("changed",data?.getBooleanExtra("changed",false)==true)else JSONObject.NULL,null)}catch(e:Exception){callback?.invoke(null,e.message)};return}
    if(backupUi.result(requestCode,resultCode,data))return
    if(requestCode !in listOf(101,102))return
    val callback=picker;picker=null
    if(resultCode!=RESULT_OK || data==null){callback?.invoke(null,null);return}
    try {
      val uris=mutableListOf<Uri>();data.data?.let{uris.add(it)};data.clipData?.let{c->for(i in 0 until c.itemCount)uris.add(c.getItemAt(i).uri)}
      for(uri in uris)try{contentResolver.takePersistableUriPermission(uri,data.flags and (Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION))}catch(_:SecurityException){}
      callback?.invoke(JSONArray(uris.map{if(requestCode==101) storage.document(it.toString()).toString() else it.toString()}),null)
    }catch(e:Exception){callback?.invoke(null,e.message)}
  }
  private fun shareUri(path:String):Uri = if(storage.isDocument(path)) storage.docUri(path) else {
    val f=storage.local(path);require(f.isFile && f.canRead()){"文件不可读取"};FileProvider.getUriForFile(this,"$packageName.fileprovider",f)
  }
  internal fun fileServerState()=DeviceFileServer.state(this).put("autoStartError",fileServerLaunchError?:JSONObject.NULL)

  internal fun startFileServerOnLaunch(args:JSONObject)=synchronized(fileServerLaunchLock){
    if(!fileServerLaunchHandled&&(args.optJSONArray("roots")?.length()?:0)>0){
      fileServerLaunchHandled=true
      try{
        if(!DeviceFileServer.state().optBoolean("running"))DeviceFileServer.start(this,args)
      }catch(e:Exception){
        fileServerLaunchError=e.message?:"文件服务启动失败"
      }
    }
    fileServerState()
  }
  internal val nativeModules: FeatureModules by lazy {
    val registry=FeatureModules()
    registry.managed(this, "transfers", CordisTransfers::class.java)
    registry.managed(this, "file-server", CordisFileServer::class.java)
    registry.managed(this, "rhvideo", CordisRhvideo::class.java)
    registry.managed(this, "device-groups", CordisDeviceGroups::class.java)
    registry.managed(this, "automation", CordisAutomation::class.java)
    registry.managed(this, "nearby", CordisNearby::class.java)
    registry.managed(this, "application", CordisApplication::class.java)
    registry.managed(this, "storage-analysis", CordisStorageAnalysis::class.java)
    registry.managed(this, "config-sync", CordisConfigSync::class.java)
    registry.managed(this, "window", CordisWindow::class.java)
    registry.managed(this, "preferences", CordisPreferences::class.java)
    registry.managed(this, "documents", CordisDocuments::class.java)
    registry.managed(this, "pdf", CordisPdf::class.java)
    registry.managed(this, "media", CordisMedia::class.java)
    registry.managed(this, "updates", CordisUpdates::class.java)
    registry.managed(this, "permissions", CordisPermissions::class.java)
    registry.managed(this, "storage", CordisStorage::class.java)
    registry.managed(this, "files", CordisFiles::class.java)
    registry.managed(this, "network", CordisNetwork::class.java)
    registry.managed(this, "scanner", CordisScanner::class.java)
    registry.managed(this, "applications", CordisApplications::class.java)
    registry.managed(this, "intents", CordisIntents::class.java)
    registry.managed(this, "tasks", CordisTasks::class.java)
    registry.managed(this, "trash", CordisTrash::class.java)
    registry.managed(this, "archive", CordisArchive::class.java)
    registry.bind(filesDir)
    registry
  }

  internal fun openOrShare(command:String,args:JSONObject):Any = run {
    val paths=args.optJSONArray("paths") ?: JSONArray().put(args.getString("path"))
      require(paths.length() in 1..1000){"分享数量无效"}
      val uris=ArrayList<Uri>((0 until paths.length()).map{shareUri(paths.getString(it))})
      val share=command=="share"
      val mime=if(uris.size==1) contentResolver.getType(uris.first()) ?: "application/octet-stream" else "*/*"
      if(!share && mime=="application/vnd.android.package-archive" && Build.VERSION.SDK_INT>=26 && !packageManager.canRequestPackageInstalls()) {
        onUi{startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,Uri.parse("package:$packageName")))}
        error("请允许 RHFiles 安装未知来源应用，再次点击 APK；安装仍需系统确认")
      }
      val intent=if(share) Intent(if(uris.size==1)Intent.ACTION_SEND else Intent.ACTION_SEND_MULTIPLE).apply{
        type=mime;if(uris.size==1)putExtra(Intent.EXTRA_STREAM,uris.first()) else putParcelableArrayListExtra(Intent.EXTRA_STREAM,uris)
      } else Intent(Intent.ACTION_VIEW).setDataAndType(uris.first(),mime)
      intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      intent.clipData=ClipData.newRawUri("RHFiles",uris.first()).also{c->uris.drop(1).forEach{c.addItem(ClipData.Item(it))}}
      onUi{startActivity(if(!share&&mime=="application/vnd.android.package-archive")intent else Intent.createChooser(intent,if(share) "分享文件" else "打开方式"))};true
  }
}
