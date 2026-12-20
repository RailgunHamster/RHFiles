package com.railgunhamster.rhfiles

import android.content.Context
import okhttp3.HttpUrl
import okhttp3.ConnectionPool
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import java.net.Proxy
import java.util.UUID
import java.util.concurrent.TimeUnit

/** RHFiles client of RHVideo's API. No database access, persisted password or
 * bearer in the WebView/Intent. Only registered opaque media IDs can be read. */
internal class RhVideoClient(context:Context,operationManifest:JSONObject?=null,private val credentialStore:RhVideoCredentials=RhVideoCredentials(context.applicationContext),private val loginClock:()->Long=System::currentTimeMillis) {
  private val appContext=context.applicationContext
  companion object {
    private val processId=UUID.randomUUID().toString()
    @Volatile private var instance:RhVideoClient?=null
    fun get(context:Context):RhVideoClient=instance?:synchronized(this){instance?:RhVideoClient(context.applicationContext).also{instance=it}}
    fun base(value:String):HttpUrl {
      require(value.length<=4096&&!value.any{it.code<32}){"服务器地址无效"}
      val input=value.trim().toHttpUrl()
      require(input.username.isEmpty()&&input.password.isEmpty()&&input.query==null&&input.fragment==null){"地址不能包含账号、查询或片段"}
      var path=input.encodedPath.trimEnd('/')
      for(suffix in listOf("/static/index.html","/api/v1"))if(path.endsWith(suffix))path=path.removeSuffix(suffix)
      return input.newBuilder().encodedPath("$path/").build()
    }
    private fun id(args:JSONObject):String=args.getString("id").also{require(it.matches(Regex("[A-Za-z0-9_-]{1,128}"))){"媒体编号无效"}}
    private fun kind(args:JSONObject):String=args.optString("kind","video").also{require(it in listOf("video","picture","novel","favorite")){"媒体分类无效"}}
    internal fun storagePath(value:String):String {
      val decoded=java.net.URLDecoder.decode(value.replace("+","%2B"),"UTF-8")
      val path=decoded.removePrefix("/").let{if(it.startsWith("storage/"))it else "storage/$it"}
      require(path.length<=8192&&!path.contains(Regex("[%\\\\?#\\x00-\\x1f]"))&&path.split('/').none{it=="."||it==".."||it.isEmpty()}){"服务器返回了无效的媒体地址"}
      return path
    }
    internal fun imagePath(value:String):String {
      val path=value.trimStart('/')
      if(path.startsWith("api/")){
        require(path.matches(Regex("api/v1/(videos|pictures)/[A-Za-z0-9_-]{1,128}/thumbnail"))||path.matches(Regex("api/v1/duplicates/preview/(video|picture)/[A-Za-z0-9_-]{1,128}(\\?v=[a-fA-F0-9]{64})?"))){"不支持的缩略图接口"}
        return path
      }
      return storagePath(value)
    }
  }
  private data class Session(val base:HttpUrl,val username:String,@Volatile var token:String,val generation:Long,@Volatile var refreshAt:Long,val password:String?=null)
  private data class Asset(val session:Session,val path:String,val image:Boolean)
  private val lock=Any()
  private val prefs=context.getSharedPreferences("rhvideo-client-v1",Context.MODE_PRIVATE)
  private val syncContext=context
  private val contract by lazy{RhVideoContract(operationManifest?:JSONObject(context.assets.open("rhvideo/rhvideo-operations.json").bufferedReader().use{it.readText()}))}
  private val sharedContract by lazy{RhVideoSharedContract(JSONObject(appContext.assets.open("rhvideo/vendor/rhvideo/frontend/static/operation-contract.json").bufferedReader().use{it.readText()}))}
  private val refreshLock=Any()
  private val restoreLock=Any()
  private var restoreAttempted=false
  private var restoring=false
  private var loginWarning=""
  private class LoginRestoreFailure(message:String):java.io.IOException(message)
  private val configuration=RhVideoBackups()
  private val exports=RhVideoExports()
  private data class ZipPick(val metadata:JSONObject,val expires:Long)
  private val zipPicks=linkedMapOf<String,ZipPick>()
  private val http=OkHttpClient.Builder().proxy(Proxy.NO_PROXY).followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(true)
    .connectTimeout(8,TimeUnit.SECONDS).readTimeout(25,TimeUnit.SECONDS).callTimeout(45,TimeUnit.SECONDS).build()
  private val mediaHttp=http.newBuilder().callTimeout(0,TimeUnit.SECONDS).eventListenerFactory(RhVideoMediaTrace(context.applicationContext)).build()
  // A picker can outlive the server's keep-alive timeout. Do not borrow an
  // idle metadata/thumbnail socket, or silently replay a failed ZIP stream.
  private val zipHttp=mediaHttp.newBuilder().retryOnConnectionFailure(false).connectionPool(ConnectionPool(0,1,TimeUnit.SECONDS)).build()
  // Non-replayable writes must not reuse an idle socket that the server may
  // already have closed. Use a fresh connection, not a hidden retry after an
  // ambiguous response. Read/media traffic keeps its independent pooled path.
  private val writeHttp=http.newBuilder().retryOnConnectionFailure(false).connectionPool(ConnectionPool(0,1,TimeUnit.SECONDS)).build()
  private var session:Session?=null
  private var generation=0L
  private var assetRevision=0L
  private val assets=linkedMapOf<String,Asset>()
  private data class VideoCatalog(val checked:Long,val etag:String?,val rows:JSONArray)
  private val catalogLock=Any()
  private var videoCache:VideoCatalog?=null
  private data class Prepared(val ticket:String,val generation:Long,val entries:MutableList<JSONObject>,val options:JSONObject,var touched:Long=android.os.SystemClock.elapsedRealtime())
  private val prepared=linkedMapOf<String,Prepared>()
  private fun preparedDraft(ticket:String,s:Session)=prepared[ticket]?.takeIf{it.generation==s.generation&&android.os.SystemClock.elapsedRealtime()-it.touched<300000}
  private data class GridSession(val queue:Prepared,val plan:RhVideoGridPlan,val lease:String)
  private var gridSession:GridSession?=null
  private data class PlaybackSession(val ticket:String,val generation:Long,val plan:RhVideoPlaybackPlan,val lease:String)
  private var playbackSession:PlaybackSession?=null
  private var preview=RhVideoPreviewState()
  private val favoriteIds=HashSet<String>()
  private var favoriteLoaded=false
  private var favoriteRevision=0L
  private var singleLoop=false
  private var singleRate=1.0
  private val favoriteJobs=linkedMapOf<String,JSONObject>()
  private val listeners=java.util.concurrent.CopyOnWriteArraySet<(String,JSONObject)->Unit>()
  private val writes=java.util.concurrent.ThreadPoolExecutor(2,2,0,TimeUnit.MILLISECONDS,java.util.concurrent.ArrayBlockingQueue<Runnable>(32),{job->Thread(job,"RHVideo-write").apply{isDaemon=true}},java.util.concurrent.ThreadPoolExecutor.AbortPolicy())
  fun listen(listener:(String,JSONObject)->Unit):java.io.Closeable {listeners.add(listener);return java.io.Closeable{listeners.remove(listener)}}
  private fun emit(name:String,payload:JSONObject){listeners.forEach{listener->runCatching{listener(name,JSONObject(payload.toString()))}}}
  private fun resetMediaState(){configuration.clear();exports.clear();zipPicks.clear();preview=RhVideoPreviewState();favoriteIds.clear();favoriteLoaded=false;favoriteRevision++;favoriteJobs.clear();singleLoop=false;singleRate=1.0}
  fun checkGrid(ticket:String,lease:String){val s=current();synchronized(lock){check(gridSession?.let{it.queue.ticket==ticket&&it.lease==lease&&it.queue.generation==s.generation}==true){"同屏会话已改变，请重新打开"}}}
  fun closeGrid(ticket:String,lease:String,commit:Boolean=true):JSONObject {
    val owner=synchronized(lock){
      val s=session?:return JSONObject().put("closed",true)
      if(gridSession?.let{it.queue.ticket==ticket&&it.lease==lease&&it.queue.generation==s.generation}!=true)return JSONObject().put("closed",true)
      gridSession=null;s
    }
    return JSONObject().put("closed",true).also{if(commit)it.put("preview",commitPreview(owner))}
  }
  fun gridGroupOffset(ticket:String,lease:String,index:Int):Int {val s=current();return synchronized(lock){val grid=gridSession?.takeIf{it.queue.ticket==ticket&&it.lease==lease&&it.queue.generation==s.generation}?:error("同屏会话已改变");require(index in grid.plan.groups.indices){"同屏组号无效"};grid.plan.groups[index].first}}
  data class Window(val items:List<PlaybackQueue.Item>,val offset:Int,val index:Int,val total:Int,val options:JSONObject,val starts:List<Long>,val ends:List<Long>,val ids:List<String>,val beforeMs:List<Long>,val totalMs:Long,val lease:String,val generation:Long)
  fun openGrid(ticket:String,count:Int,lowBandwidth:Boolean):JSONObject {
    val s=current();return synchronized(lock){
      val source=preparedDraft(ticket,s)?:error("同屏队列已失效")
      val q=source.copy(entries=source.entries.map{JSONObject(it.toString())}.toMutableList(),options=JSONObject(source.options.toString()))
      val plan=RhVideoGridPlan(q.entries,count);val candidate=GridSession(q,plan,UUID.randomUUID().toString())
      val saved=runCatching{JSONArray(prefs.getString(accountKey(s)+"-grid-group","[]"))}.getOrNull()
      val offset=plan.restore(q.entries,saved)
      gridSession=candidate
      val window=gridWindow(ticket,offset,count,lowBandwidth);prepared.remove(ticket);window
    }
  }
  fun rememberGrid(ticket:String,lease:String,offset:Int){
    val s=current();synchronized(lock){
      val grid=gridSession?.takeIf{it.queue.ticket==ticket&&it.lease==lease&&it.queue.generation==s.generation}?:error("同屏会话已改变")
      val range=grid.plan.groups[grid.plan.groupAt(offset)]
      prefs.edit().putString(accountKey(s)+"-grid-group",JSONArray(range.map{grid.queue.entries[it].getString("id")}).toString()).apply()
    }
  }
  fun gridWindow(ticket:String,offset:Int,count:Int,lowBandwidth:Boolean):JSONObject {
    val s=current();require(count in 1..9)
    return synchronized(lock){
      val active=gridSession?.takeIf{it.queue.ticket==ticket&&it.queue.generation==s.generation}
      val q=active?.queue?:preparedDraft(ticket,s)?.takeIf{it.entries.isNotEmpty()}?:error("网格队列已失效")
      val plan=active?.plan?:RhVideoGridPlan(q.entries,count);val group=plan.groupAt(offset);val range=plan.groups[group]
      val items=JSONArray();for(n in range){val entry=q.entries[n];items.put(JSONObject().put("id",id(entry)).put("name",entry.optString("title","视频")).put("path",asset(s,"api/v1/videos/${id(entry)}/play"+(if(lowBandwidth)"?super=true"else""),false)).put("rect",JSONArray(plan.rects[n])))}
      JSONObject().put("items",items).put("offset",offset).put("total",q.entries.size).put("count",range.count()).put("groupIndex",group).put("groupTotal",plan.groups.size)
        .put("previousOffset",if(group>0)plan.groups[group-1].first else JSONObject.NULL).put("nextOffset",if(group+1<plan.groups.size)plan.groups[group+1].first else JSONObject.NULL)
        .put("generation",s.generation).put("lease",active?.lease?:"")
    }
  }
  private fun playbackPlan(s:Session,ticket:String,lease:String?=null,expectedIndex:Int?=null,selected:String?=null):PlaybackSession {
    val active=playbackSession?.takeIf{it.ticket==ticket&&it.generation==s.generation}
    if(lease!=null)check(active?.lease==lease){"播放会话已改变，请重新读取状态"}
    val candidate=active?:run{val q=preparedDraft(ticket,s)?:error("播放列表已结束");val options=JSONObject(q.options.toString());if(!options.optBoolean("reference")){if(!options.has("loop"))options.put("loop",singleLoop);if(!options.has("rate"))options.put("rate",singleRate)};PlaybackSession(ticket,s.generation,RhVideoPlaybackPlan(q.entries,options),UUID.randomUUID().toString())}
    require(expectedIndex==null||expectedIndex in candidate.plan.entries.indices){"播放序号无效"}
    require(selected==null||candidate.plan.entries.any{it.id==selected}){"视频不在准备好的队列中"}
    if(active==null){playbackSession=candidate;prepared.remove(ticket);if(!candidate.plan.reference){singleLoop=candidate.plan.options.optBoolean("loop");singleRate=candidate.plan.options.optDouble("rate",1.0)}}
    return candidate
  }
  fun playbackWindow(ticket:String,index:Int,lease:String?=null):Window {
    val s=current();return synchronized(lock){
      val active=playbackPlan(s,ticket,lease,expectedIndex=index);val plan=active.plan
      require(index in plan.entries.indices);val offset=(index-10).coerceAtLeast(0);val last=(offset+21).coerceAtMost(plan.entries.size);val options=plan.options
      val starts=mutableListOf<Long>();val ends=mutableListOf<Long>()
      val items=(offset until last).map{n->val entry=plan.entries[n];starts.add(entry.startMs);ends.add(if(!plan.reference&&options.optBoolean("fullLength",true))-1 else entry.startMs+entry.lengthMs)
        PlaybackQueue.Item(asset(s,"api/v1/videos/${entry.id}/play"+(if(options.optBoolean("super"))"?super=true"else""),false),entry.title)}
      Window(items,offset,index-offset,plan.entries.size,JSONObject(options.toString()),starts,ends,(offset until last).map{plan.entries[it].id},(offset until last).map{plan.beforeMs[it]},plan.totalMs,active.lease,s.generation)
    }
  }
  fun playbackTarget(ticket:String,lease:String,ratio:Double):RhVideoPlaybackPlan.Target {val s=current();return synchronized(lock){playbackPlan(s,ticket,lease).plan.seek(ratio)}}
  fun checkPlayback(ticket:String,lease:String){val s=current();synchronized(lock){playbackPlan(s,ticket,lease)}}
  fun playbackOptions(ticket:String,lease:String,index:Int,patch:JSONObject):Int {
    val s=current();return synchronized(lock){val active=playbackPlan(s,ticket,lease);val old=active.plan.entries[index].id;val next=active.plan.changed(patch);playbackSession=active.copy(plan=next);if(!next.reference){singleLoop=next.options.optBoolean("loop");singleRate=next.options.optDouble("rate",1.0)};next.entries.indexOfFirst{it.id==old}.coerceAtLeast(0)}
  }
  fun rememberPlaylist(ticket:String,lease:String,index:Int){
    val s=current();synchronized(lock){val active=playbackPlan(s,ticket,lease);val plan=active.plan;require(index in plan.entries.indices)
      val mode=plan.options.optString("mode","segments");require(mode in listOf("segments","sequential","sequential-super"))
      prefs.edit().putString(accountKey(s)+"-playlist-"+mode,JSONObject(plan.options.toString()).put("signature",plan.signature).put("index",index).toString()).apply()
    }
  }
  fun closePlayback(ticket:String,lease:String,direction:Int,whole:Boolean,targetIndex:Int?=null):JSONObject {
    require(direction in -1..1)
    val s=current();val options=synchronized(lock){val active=playbackPlan(s,ticket,lease);val options=JSONObject(active.plan.options.toString());if(targetIndex!=null)require(options.optString("origin")=="favorite"&&targetIndex in 0 until options.getInt("parentTotal")){"收藏浏览位置无效"};playbackSession=null;options}
    if(options.optString("origin") in listOf("frame","favorite"))emit("rhvideo-parent-preview",JSONObject().put("generation",s.generation).put("parentKey",options.getString("parentKey")).put("parentPreview",options.getString("parentPreview")).put("direction",direction).put("close",whole||(options.optString("origin")=="favorite"&&direction==0&&targetIndex==null)).also{if(options.has("parentPlayback"))it.put("parentPlayback",options.getString("parentPlayback"));if(targetIndex!=null)it.put("targetIndex",targetIndex)})
    if(whole||!options.optBoolean("deferPreviewCommit"))commitPreview(s)
    return JSONObject().put("closed",true)
  }
  fun retireParent(args:JSONObject):JSONObject{
    val s=current();val preview=args.getString("parentPreview");require(preview.matches(Regex("[A-Za-z0-9_-]{1,128}"))){"浏览上下文无效"}
    return synchronized(lock){val active=playbackSession?.takeIf{it.generation==s.generation&&it.plan.options.optString("origin") in listOf("frame","favorite")&&it.plan.options.optString("parentPreview")==preview&&(!args.has("parentPlayback")||it.plan.options.optString("parentPlayback")==args.getString("parentPlayback"))}?:return@synchronized JSONObject().put("closed",false).put("stale",true);playbackSession=null;JSONObject().put("closed",true).put("ticket",active.ticket).put("lease",active.lease)}
  }
  fun playbackActive(ticket:String,lease:String?):Boolean=synchronized(lock){playbackSession?.let{it.ticket==ticket&&it.lease==lease&&it.generation==session?.generation}==true}
  fun previewMarked(kind:String,id:String,generation:Long):Boolean=synchronized(lock){session?.generation==generation&&preview.marked(kind,id)}
  fun favoriteState(kind:String,id:String,generation:Long):JSONObject=synchronized(lock){
    val key="$kind:$id";val job=favoriteJobs[key]?.takeIf{session?.generation==generation}
    JSONObject().put("favorite",session?.generation==generation&&favoriteIds.contains(key)).put("favoriteBusy",job?.optBoolean("running")?:false).put("favoriteError",job?.optString("error")?.takeIf{it.isNotEmpty()}?:JSONObject.NULL).put("favoriteOperation",job?.optString("operation")?:JSONObject.NULL)
  }
  private fun readFavorites(s:Session):JSONObject {
    val revision=synchronized(lock){favoriteRevision};val value=json(s,"api/v1/favorites/ids") as JSONObject
    synchronized(lock){check(live(s)){"媒体账户已改变"};if(revision==favoriteRevision){favoriteIds.clear();for(kind in listOf("video","picture","novel")){val ids=value.optJSONArray("${kind}_ids")?:continue;for(i in 0 until ids.length()){val id=ids.getString(i);if(id.matches(Regex("[A-Za-z0-9_-]{1,128}")))favoriteIds.add("$kind:$id")}};favoriteLoaded=true}}
    return value
  }
  private fun updateFavorite(s:Session,kind:String,id:String,enabled:Boolean):Any {
    require(kind in listOf("video","picture","novel")&&id.matches(Regex("[A-Za-z0-9_-]{1,128}"))){"收藏目标无效"}
    val value=json(s,"api/v1/favorites/$kind/$id",if(enabled)"PUT"else"DELETE")
    synchronized(lock){check(live(s)){"媒体账户已改变"};if(enabled)favoriteIds.add("$kind:$id")else favoriteIds.remove("$kind:$id");favoriteRevision++}
    emit("rhvideo-favorite",JSONObject().put("generation",s.generation).put("kind",kind).put("id",id).put("enabled",enabled));return value
  }
  fun toggleFavorite(kind:String,id:String,generation:Long,guard:()->Boolean):JSONObject {
    require(kind in listOf("video","picture","novel")&&id.matches(Regex("[A-Za-z0-9_-]{1,128}"))){"收藏目标无效"}
    val s=current();check(s.generation==generation&&guard()){"播放目标已改变，收藏未执行"};val key="$kind:$id";val operation=UUID.randomUUID().toString()
    val job=JSONObject().put("operation",operation).put("running",true)
    val acceptedEnabled=synchronized(lock){check(live(s)&&guard()){"播放目标已改变，收藏未执行"};check(favoriteJobs[key]?.optBoolean("running")!=true){"收藏操作正在处理"};while(favoriteJobs.size>=128){val old=favoriteJobs.entries.firstOrNull{!it.value.optBoolean("running") }?.key?:error("收藏操作过多");favoriteJobs.remove(old)};favoriteJobs[key]=job;if(favoriteLoaded)!favoriteIds.contains(key)else null}
    val work=Runnable{
      var error:String?=null
      // Admission owns an immutable media ID, not the future visible decoder.
      // Reject stale UI before admission; after acceptance navigation must not
      // silently cancel that explicit favorite. Account revocation still wins.
      try{check(live(s)){"媒体账户已改变，收藏未执行"};if(acceptedEnabled==null&&!synchronized(lock){favoriteLoaded})readFavorites(s);check(live(s)){"媒体账户已改变，收藏未执行"};val enabled=acceptedEnabled?:synchronized(lock){check(favoriteLoaded){"收藏状态已改变，请重新读取后再操作"};!favoriteIds.contains(key)};updateFavorite(s,kind,id,enabled)}catch(e:Exception){error=e.message?:"收藏失败"}
      synchronized(lock){if(live(s)&&favoriteJobs[key]?.optString("operation")==operation){job.put("running",false);if(error!=null)job.put("error",error)}}
      emit("rhvideo-media-action",JSONObject().put("generation",s.generation).put("kind",kind).put("id",id).put("operation",operation).put("error",error?:JSONObject.NULL))
    }
    val initial=JSONObject(job.toString())
    try{writes.execute(work)}catch(e:java.util.concurrent.RejectedExecutionException){synchronized(lock){job.put("running",false).put("error","后台操作队列已满，收藏未执行")};throw IllegalStateException("后台操作队列已满，收藏未执行",e)}
    return initial
  }
  private fun commitPreview(s:Session):JSONObject {
    val marks=synchronized(lock){check(live(s)){"媒体账户已改变"};preview};val run=marks.take()?:return marks.result()
    val initial=marks.result();emit("rhvideo-preview-result",JSONObject().put("generation",s.generation).put("result",initial))
    var completed=0;var published=System.nanoTime()
    fun publish(target:JSONObject,error:String?){val item=JSONObject(target.toString()).put("success",error==null);if(error!=null)item.put("error",error);marks.publish(run,item);completed++;val now=System.nanoTime();if(completed==run.targets.size||now-published>=250000000){published=now;emit("rhvideo-preview-result",JSONObject().put("generation",s.generation).put("result",marks.result()))}}
    try{writes.execute{
      for(target in run.targets){var error:String?=null
        try{check(live(s)){"媒体账户已改变；此项未提交，不会自动恢复"};json(s,"api/v1/trash/${target.getString("kind")}/${target.getString("id")}","POST");synchronized(catalogLock){synchronized(lock){if(live(s))videoCache=null}}}catch(e:Exception){error=e.message?:"暂存失败，未自动重试"}
        publish(target,error)
      }
    }}catch(_:java.util.concurrent.RejectedExecutionException){for(target in run.targets)publish(target,"后台操作队列已满，暂存未执行")}
    return initial
  }
  private fun current()=synchronized(lock){session?:error("请先连接并登录 RHVideo")}
  fun sessionGeneration():Long=current().generation
  private fun accountKey(s:Session)="account-"+java.security.MessageDigest.getInstance("SHA-256").digest("${s.base}\n${s.username}".toByteArray()).joinToString(""){"%02x".format(it)}
  fun rotationPreference(generation:Long,enabled:Boolean?=null):Boolean {
    val s=current();val value=synchronized(lock){check(live(s)&&s.generation==generation){"媒体账户已改变，旋转未应用"};val key=accountKey(s);val value=JSONObject(prefs.getString(key,"{}")?:"{}");val choice=enabled?:RhVideoRotation.preference(value);if(enabled!=null){value.put("autoRotate",enabled);check(prefs.edit().putString(key,value.toString()).commit()){"无法保存旋转偏好"}};choice}
    if(enabled!=null)emit("rhvideo-rotation-preference",JSONObject().put("generation",s.generation).put("enabled",value))
    return value
  }
  fun rememberPlayback(ticket:String,index:Int,position:Long,duration:Long){
    try{val s=current();synchronized(lock){val active=playbackSession?.takeIf{it.ticket==ticket&&it.generation==s.generation};val entry=active?.plan?.entries?.getOrNull(index)?.let{JSONObject().put("id",it.id).put("title",it.title)}?:prepared[ticket]?.takeIf{it.generation==s.generation}?.entries?.getOrNull(index)?:return;val key=accountKey(s)+"-playback";val data=JSONObject(prefs.getString(key,"{}")?:"{}");data.put(id(entry),JSONObject().put("title",entry.optString("title")).put("seconds",if(duration>0&&position>=duration-1000)0 else position.coerceAtLeast(0)/1000.0).put("savedAt",System.currentTimeMillis()));while(data.length()>1000){val oldest=data.keys().asSequence().minByOrNull{data.optJSONObject(it)?.optLong("savedAt")?:0}?:break;data.remove(oldest)};prefs.edit().putString(key,data.toString()).apply()}}
    catch(_:Exception){}
  }
  private fun resume(s:Session,id:String)=JSONObject(prefs.getString(accountKey(s)+"-playback","{}")?:"{}").optJSONObject(id)?.optDouble("seconds",0.0)?.takeIf{it.isFinite()&&it in 0.0..604800.0}?:0.0
  private fun live(value:Session)=synchronized(lock){session?.generation==value.generation}
  private fun deadline(expires:Long)=loginClock()+(expires.coerceIn(1,31536000)-60).coerceAtLeast(1)*1000
  // Caller holds the account lock: an old refresh cannot re-save after logout.
  private fun persistLogin(s:Session){
    loginWarning=try{credentialStore.save(RhVideoCredentials.Record(s.base.toString(),s.username,s.token,s.refreshAt,s.password));""}catch(_:Exception){"本机登录未保存：系统无法保护或写入登录记录；本次仍可使用，重启后需重新登录"}
  }
  private fun passwordLogin(base:HttpUrl,username:String,password:String):Pair<String,Long>{
    val request=Request.Builder().url(base.resolve("api/v1/auth/login")!!).post(JSONObject().put("username",username).put("password",password).toString().toRequestBody("application/json".toMediaType())).build()
    return writeHttp.newCall(request).execute().use{r->
      if(r.code==401)throw LoginRestoreFailure("已保存的 RHVideo 用户名或密码已失效（HTTP 401），请重新登录")
      if(!r.isSuccessful)throw LoginRestoreFailure("验证已保存登录失败（HTTP ${r.code}）")
      val value=readJson(r) as JSONObject;val next=value.getString("access_token")
      require(next.isNotBlank()&&next.length<=32768&&next.none{it.code<32}){"登录令牌无效"}
      next to deadline(value.optLong("expires_in",1800))
    }
  }
  private fun token(s:Session):String=synchronized(refreshLock){
    check(live(s)){"登录已结束"}
    if(loginClock()<s.refreshAt)return@synchronized s.token
    val request=Request.Builder().url(s.base.resolve("api/v1/auth/refresh")!!).header("Authorization","Bearer ${s.token}").post("{}".toRequestBody("application/json".toMediaType())).build()
    writeHttp.newCall(request).execute().use{r->
      if(r.code==401&&s.password!=null){
        val (next,nextRefreshAt)=try{passwordLogin(s.base,s.username,s.password)}catch(e:LoginRestoreFailure){if(e.message?.contains("HTTP 401")==true)expire(s,401,clearPassword=true);throw IllegalStateException(e.message?:"登录已失效，请重新登录",e)}
        synchronized(lock){check(live(s)){"登录已结束"};s.token=next;s.refreshAt=nextRefreshAt;persistLogin(s)};return@synchronized next
      }
      expire(s,r.code,clearPassword=true);check(r.isSuccessful){"刷新登录失败（HTTP ${r.code}）"}
      val value=readJson(r) as JSONObject;val next=value.getString("access_token")
      require(next.isNotEmpty()&&next.length<=32768&&!next.any{it.code<32}){"登录令牌无效"}
      synchronized(lock){check(live(s)){"登录已结束"};s.token=next;s.refreshAt=deadline(value.optLong("expires_in",1800));persistLogin(s)};next
    }
  }
  private fun expire(s:Session,code:Int,clearPassword:Boolean=false){
    if(code==401)synchronized(lock){if(generation==s.generation&&(session?.generation==s.generation||session==null&&restoring)){++generation;session=null;assets.clear();videoCache=null;prepared.clear();gridSession=null;playbackSession=null;resetMediaState();restoreAttempted=true;restoring=false;val clearVault=clearPassword||s.password==null;loginWarning=if(clearVault){try{credentialStore.clear();"保存的登录已失效，请重新登录"}catch(_:Exception){"登录已失效，但无法移除本机记录；请检查应用存储权限"}}else{"登录已过期，正在重新验证"}}}
  }
  fun state():JSONObject=synchronized(lock){val shared=if(session==null)runCatching{ConfigSync.rhvideoPrefill(syncContext)}.getOrNull()else null;JSONObject().put("connected",session!=null).put("server",session?.base?.toString()?:shared?.optString("server")?:prefs.getString("server","")).put("username",session?.username?:shared?.optString("username")?:prefs.getString("username","")).put("nativePlayback",true).put("credentialsPersisted",credentialStore.exists()).put("restoring",restoring).put("loginWarning",loginWarning).put("generation",generation).put("assetRevision",assetRevision)}
  fun restore(fresh:Boolean=false):JSONObject{
    val(observed,joined)=synchronized(lock){generation to restoring}
    return synchronized(restoreLock) restoreAttempt@{
    val ticket=synchronized(lock){if(session!=null||restoreAttempted&&(!fresh||joined||observed!=generation))return@restoreAttempt state();restoreAttempted=true;restoring=true;loginWarning="";++generation}
    // No shared account lock is held across HTTP. An explicit connect/logout
    // remains usable and invalidates this attempt while the server is slow.
    var restored:Session?=null;var error:String?=null;var denied=false
    try{
      val saved=synchronized(lock){if(generation!=ticket)return@restoreAttempt state();try{credentialStore.read()}catch(_:Exception){throw LoginRestoreFailure("本机受保护登录无法读取：密钥不可用或记录受损；请重新登录")}}
      if(saved!=null){
        var token=saved.token;var refreshAt=saved.refreshAt;val base=base(saved.server);var tokenDenied=false
        if(loginClock()>=refreshAt){
          val request=Request.Builder().url(base.resolve("api/v1/auth/refresh")!!).header("Authorization","Bearer $token").post("{}".toRequestBody("application/json".toMediaType())).build()
          writeHttp.newCall(request).execute().use{r->
            if(r.code==401)tokenDenied=true
            else{
              if(!r.isSuccessful)throw LoginRestoreFailure("验证已保存登录失败（HTTP ${r.code}）")
              val value=readJson(r)as JSONObject;token=value.getString("access_token");require(token.isNotBlank()&&token.length<=32768&&token.none{it.code<32}){"登录令牌无效"};refreshAt=deadline(value.optLong("expires_in",1800))
            }
          }
        }
        fun verifyMe(activeToken:String):Boolean=http.newCall(Request.Builder().url(base.resolve("api/v1/auth/me")!!).header("Authorization","Bearer $activeToken").build()).execute().use{r->
          if(r.code==401)return@use false
          if(!r.isSuccessful)throw LoginRestoreFailure("验证已保存登录失败（HTTP ${r.code}）")
          val identity=readJson(r)as JSONObject
          if(identity.optString("username")!=saved.username||identity.opt("is_active")==false){denied=true;throw LoginRestoreFailure("已保存登录与服务器账户身份不一致，请重新登录")}
          true
        }
        if(!tokenDenied&&!verifyMe(token))tokenDenied=true
        if(tokenDenied){
          if(saved.password!=null){
            try{
              val (freshToken,freshRefreshAt)=passwordLogin(base,saved.username,saved.password)
              if(!verifyMe(freshToken)){denied=true;throw LoginRestoreFailure("保存的登录已失效（HTTP 401），请重新登录")}
              token=freshToken;refreshAt=freshRefreshAt
            }catch(e:LoginRestoreFailure){
              if(e.message?.contains("HTTP 401")==true)denied=true
              throw e
            }
          }else{
            denied=true;throw LoginRestoreFailure("保存的登录已失效（HTTP 401），请重新登录")
          }
        }
        restored=Session(base,saved.username,token,ticket,refreshAt,saved.password)
      }
    }catch(e:Exception){error=when(e){is LoginRestoreFailure->e.message;is java.io.InterruptedIOException->"恢复登录超时，请检查网络；没有清除已保存登录";is java.net.UnknownHostException->"无法解析 RHVideo 主机名；没有清除已保存登录";is java.net.ConnectException->"暂时无法连接服务器；没有清除已保存登录";is javax.net.ssl.SSLException->"服务器 TLS 安全连接验证失败；没有清除已保存登录";else->if(denied)"保存的登录已失效，请重新登录" else "服务器返回的登录信息无效或不完整；没有清除已保存登录"}}
    synchronized(lock){
      if(generation==ticket&&session==null){
        restoring=false
        if(denied)try{credentialStore.clear()}catch(_:Exception){error="登录已失效，但无法移除本机记录；请检查应用存储权限"}
        if(restored!=null&&error==null){session=restored;persistLogin(restored!!)}else loginWarning=error.orEmpty()
      }
    };state()
    }
  }
  private fun json(s:Session,path:String,method:String="GET",body:JSONObject?=null,exportErrors:Boolean=false):Any {
    val url=s.base.resolve(path)?:error("无效的 API 路径")
    val builder=Request.Builder().url(url).header("Authorization","Bearer ${token(s)}").header("Accept","application/json")
    if(method!="GET")builder.method(method,if(method=="DELETE")null else (body?:JSONObject()).toString().toRequestBody("application/json".toMediaType()))
    (if(method=="GET")http else writeHttp).newCall(builder.build()).execute().use{response->
      expire(s,response.code)
      if(!response.isSuccessful && exportErrors && response.code in listOf(400,404,409,410)){
        val detail=try{(readJson(response) as? JSONObject)?.opt("detail") as? String}catch(_:Exception){null}
        if(detail!=null && detail.length in 1..2048 && detail.none{it=='<'||it=='>'||it.code<32 && it!='\n' && it!='\t'})error("RHVideo 导出失败（HTTP ${response.code}）：$detail")
      }
      check(response.isSuccessful){if(response.code==401)"登录已过期，请重新登录"else "RHVideo 请求失败（HTTP ${response.code}）"}
      val result=readJson(response)
      check(live(s)){"连接已经更改，请重试"}
      return result
    }
  }
  private fun videoCatalog(s:Session,refresh:Boolean):JSONArray {
    val started=android.os.SystemClock.elapsedRealtime()
    return synchronized(catalogLock){
      check(live(s)){"媒体库连接已失效"}
      val now=android.os.SystemClock.elapsedRealtime()
      val cached=synchronized(lock){videoCache}
      if(cached!=null&&(!refresh&&now-cached.checked<30000||cached.checked>started))return@synchronized cached.rows
      val url=s.base.resolve("api/v1/videos")!!.newBuilder().addQueryParameter("summary","true").build()
      val request=Request.Builder().url(url).header("Authorization","Bearer ${token(s)}").header("Accept","application/json")
      cached?.etag?.let{request.header("If-None-Match",it)}
      http.newCall(request.build()).execute().use{response->
        expire(s,response.code)
        val unchanged=response.code==304
        check(response.isSuccessful||unchanged) {if(response.code==401)"登录已过期，请重新登录"else "RHVideo 请求失败（HTTP ${response.code}）"}
        val rows=if(unchanged)cached?.rows?:error("服务器返回 304，但本机没有可用清单") else readJson(response) as? JSONArray?:error("视频清单格式不兼容")
        val etag=response.header("ETag")?.takeIf{it.length<=1024}?:if(unchanged)cached?.etag else null
        synchronized(lock){check(live(s)){"连接已经更改，请重试"};videoCache=VideoCatalog(android.os.SystemClock.elapsedRealtime(),etag,rows)}
        rows
      }
    }
  }
  private fun readJson(response:Response):Any {
    val body=response.body?:error("服务器没有返回内容")
    require(body.contentLength()<=32*1024*1024){"服务器清单过大"}
    val bytes=body.byteStream().use{it.readBounded(32*1024*1024)}
    return JSONTokener(bytes.toString(Charsets.UTF_8)).nextValue().also{require(it is JSONObject||it is JSONArray){"服务器没有返回有效的 JSON 清单"}}
  }
  private fun InputStream.readBounded(limit:Int):ByteArray {
    val out=java.io.ByteArrayOutputStream();val buf=ByteArray(16384)
    while(true){val size=read(buf);if(size<0)break;require(out.size()+size<=limit){"服务器响应过大"};out.write(buf,0,size)};return out.toByteArray()
  }
  private fun register(args:JSONObject):JSONObject {
    val base=base(args.getString("server"));val user=args.getString("username").trim();val password=args.getString("password")
    require(user.length in 3..256&&password.length in 6..4096){"用户名至少3字符，密码至少6字符"}
    val email=if(args.has("email"))args.getString("email")else "$user@temp.com";require(email.length<=320){"邮箱地址过长"}
    val body=JSONObject().put("username",user).put("password",password).put("email",email)
    writeHttp.newCall(Request.Builder().url(base.resolve("api/v1/auth/register")!!).post(body.toString().toRequestBody("application/json".toMediaType())).build()).execute().use{r->
      check(r.isSuccessful){"注册失败（HTTP ${r.code}）"};val result=readJson(r) as JSONObject
      check(result.optString("user_id").isNotEmpty()){"服务器未确认注册结果；请在服务器核对，未自动重复注册"}
    }
    return JSONObject().put("registered",true)
  }
  fun connect(args:JSONObject):JSONObject {
    val base=base(args.getString("server"));val user=args.getString("username").trim();val password=args.getString("password")
    require(user.isNotEmpty()&&user.length<=256&&password.isNotEmpty()&&password.length<=4096){"请填写有效的用户名和密码"}
    require(!args.has("rememberPassword")||args.get("rememberPassword") is Boolean){"记住密码参数无效"}
    val rememberPassword=if(args.has("rememberPassword"))args.getBoolean("rememberPassword")else false
    val ticket=synchronized(lock){credentialStore.clear();restoreAttempted=true;restoring=false;loginWarning="";++generation;session=null;assets.clear();videoCache=null;prepared.clear();gridSession=null;playbackSession=null;resetMediaState();generation}
    val request=Request.Builder().url(base.resolve("api/v1/auth/login")!!).post(JSONObject().put("username",user).put("password",password).toString().toRequestBody("application/json".toMediaType())).build()
    var expires=1800L
    val token=writeHttp.newCall(request).execute().use{r->check(r.isSuccessful){if(r.code==401)"用户名或密码不正确"else "登录失败（HTTP ${r.code}）"};val value=readJson(r) as JSONObject;expires=value.optLong("expires_in",1800);value.getString("access_token")}
    require(token.isNotBlank()&&token.length<=32768&&!token.any{it.code<32}){"服务器返回了无效的登录令牌"}
    synchronized(lock){check(ticket==generation){"登录已取消"};session=Session(base,user,token,ticket,deadline(expires),if(rememberPassword)password else null);persistLogin(session!!);synchronized(ConfigSync.rhvideoLock){check(prefs.edit().putString("server",base.toString()).putString("username",user).commit()){"媒体连接信息保存失败"}}}
    return state()
  }
  fun contextMatches(args:JSONObject,allowDisconnected:Boolean=false):Boolean=synchronized(lock){
    if(!args.has("_sessionGeneration"))true else session?.generation==args.getLong("_sessionGeneration")||(allowDisconnected&&session==null)
  }
  fun validateContext(args:JSONObject,allowDisconnected:Boolean=false){check(contextMatches(args,allowDisconnected)){"媒体账户已改变，操作未执行，请刷新后重新操作"}}
  fun logout(expected:Long?=null,keepPassword:Boolean=false):JSONObject {synchronized(lock){
    if(expected!=null&&expected!=generation){check(session==null){"媒体账户已改变，退出操作未执行"};return state()}
    if(!(keepPassword&&session==null))credentialStore.clear()
    restoreAttempted=true;restoring=false;loginWarning="";++generation;session=null;assets.clear();videoCache=null;prepared.clear();gridSession=null;playbackSession=null;resetMediaState()};return state()}
  private fun asset(s:Session,path:String,image:Boolean):String=synchronized(lock){
    check(live(s)){"连接已结束"}
    val key=assets.entries.firstOrNull{it.value.session.generation==s.generation&&it.value.path==path&&it.value.image==image}?.key?:UUID.randomUUID().toString().also{key->
      if(assets.size>=4096){val oldest=assets.entries.firstOrNull{it.value.image}?:assets.entries.first();assets.remove(oldest.key);assetRevision++}
      assets[key]=Asset(s,path,image)
    }
    if(image)"https://appassets.androidplatform.net/rhvideo-media/$key"else "rhvideo://$key"
  }
  private fun normalized(s:Session,v:JSONObject,type:String):JSONObject {
    val id=id(v)
    val cover=if(type=="video")asset(s,"api/v1/videos/$id/thumbnail",true)else if(type=="picture"){
      val raw=v.optString("webp_path",v.optString("thumbnail_url"));if(raw.isBlank())""else asset(s,storagePath(raw),true)
    }else ""
    return JSONObject().put("id",id).put("kind",type).put("title",v.optString("title",v.optString("original_filename","未命名"))).put("folder",v.optString("folder_label",""))
      .put("cover",cover).put("duration",v.optDouble("duration_seconds",0.0)).put("resolution",v.optString("original_resolution","")).put("status",v.optString("status",""))
      .put("progress",v.optJSONObject("progress")?:JSONObject.NULL).put("wordCount",v.optInt("word_count")).put("chapters",v.optInt("chapter_count"))
  }
  private fun downloadOwner(s:Session)=java.security.MessageDigest.getInstance("SHA-256").digest("${s.base}\n${s.username}".toByteArray(Charsets.UTF_8)).joinToString(""){"%02x".format(it.toInt()and 255)}
  private fun zipMetadata(s:Session,args:JSONObject):JSONObject {
    require(args.keys().asSequence().all{it in setOf("id","path","_sessionGeneration")}){"下载参数无效"};validateContext(args)
    val id=args.getString("id");require(RhVideoExports.uuid(id)){"导出任务标识无效"}
    val job=RhVideoExports.job(json(s,"api/v1/favorite-exports/$id",exportErrors=true)as JSONObject);RhVideoExports.identity(job,"id",id)
    check(job.getBoolean("can_download")){"ZIP 尚未完成或已过期，不能下载"};check(job.getLong("archive_bytes")>=4){"导出文件大小无效"}
    val date=java.time.OffsetDateTime.parse(job.getString("created_at")).format(java.time.format.DateTimeFormatter.ofPattern("yyyyMMdd-HHmm",java.util.Locale.ROOT))
    return JSONObject().put("id",id).put("name","RHVideo-喜爱-$date.zip").put("total",job.getLong("archive_bytes")).put("generation",s.generation)
  }
  fun prepareZip(args:JSONObject):JSONObject {
    val s=current();val metadata=zipMetadata(s,args);val ticket=UUID.randomUUID().toString()
    return synchronized(lock){
      check(live(s)){"媒体账户已改变"};val now=android.os.SystemClock.elapsedRealtime();zipPicks.entries.removeAll{it.value.expires<=now}
      check(zipPicks.size<4){"已有过多 ZIP 保存选择，请先完成或取消"};zipPicks[ticket]=ZipPick(JSONObject(metadata.toString()),now+300000)
      JSONObject(metadata.toString()).put("ticket",ticket)
    }
  }
  fun discardZipPick(ticket:String){synchronized(lock){zipPicks.remove(ticket)}}
  fun processIdentity():String=processId
  /** Consume native preparation once. Never wait for a second metadata GET after
   * returning from the system picker, before foreground-service admission. */
  fun startPreparedZip(pending:JSONObject,destination:RhVideoZipDestination):JSONObject {
    try{
      val s=current();val metadata=synchronized(lock){
        val pick=zipPicks.remove(pending.getString("ticket"))?:error("ZIP 保存准备已失效，请重新选择")
        check(pending.optString("process")==processIdentity()&&live(s)&&pick.metadata.getLong("generation")==s.generation&&pending.getLong("_sessionGeneration")==s.generation){"媒体账户或进程已改变，未保存 ZIP"}
        check(pick.expires>android.os.SystemClock.elapsedRealtime()){ "ZIP 保存准备已过期，请重新选择" }
        check(pending.getString("id")==pick.metadata.getString("id")){"ZIP 保存目标已改变"};pick.metadata
      }
      return enqueueZip(s,metadata,destination)
    }catch(e:Exception){val cleanup=destination.failed();throw java.io.IOException((e.message?:"ZIP 下载未启动")+if(cleanup.isEmpty())"" else "；$cleanup",e)}
  }
  fun startZip(args:JSONObject,destination:RhVideoZipDestination):JSONObject {
    try{
      val s=current();return enqueueZip(s,zipMetadata(s,args),destination)
    }catch(e:Exception){val cleanup=destination.failed();throw java.io.IOException((e.message?:"ZIP 下载未启动")+if(cleanup.isEmpty())"" else "；$cleanup",e)}
  }
  private fun enqueueZip(s:Session,meta:JSONObject,destination:RhVideoZipDestination):JSONObject {
      check(live(s)){"媒体账户已改变，未启动下载"};val manager=RhVideoDownloads.get(appContext)
      return manager.start(downloadOwner(s),s.generation,meta.getString("id"),meta.getString("name"),meta.getLong("total"),destination,
        {task->emit("rhvideo-download-progress",JSONObject().put("generation",s.generation).put("task",task))},
        {job->try{streamZip(s,meta.getString("id"),meta.getLong("total"),destination,manager,job)}catch(e:Exception){val cleanup=destination.failed();throw java.io.IOException((e.message?:"ZIP 下载失败")+if(cleanup.isEmpty())"" else "；$cleanup",e)}})
  }
  private fun streamZip(s:Session,id:String,expected:Long,destination:RhVideoZipDestination,manager:RhVideoDownloads,job:RhVideoDownloads.Job){
    fun checkCurrent(){manager.checkpoint(job);check(live(s)){"媒体账户已改变，下载停止；不会自动恢复"}}
    checkCurrent();try{destination.displayName()?.takeIf{it.isNotBlank()}?.let{manager.name(job,it)}}catch(e:Exception){manager.reportWarning("无法读取保存位置的显示名：${e.message}")};checkCurrent()
    checkCurrent();val call=zipHttp.newCall(Request.Builder().url(s.base.resolve("api/v1/favorite-exports/$id/download")!!).header("Authorization","Bearer ${token(s)}").build())
    job.interrupt={call.cancel()};checkCurrent()
    call.execute().use{response->
      expire(s,response.code);check(response.code==200){"ZIP 下载失败（HTTP ${response.code}），未自动重试"}
      val body=response.body?:error("ZIP 下载响应为空");val mime=response.header("Content-Type").orEmpty().substringBefore(';').trim()
      require(mime in setOf("application/zip","application/x-zip-compressed","application/octet-stream")){"服务器未返回 ZIP 文件，未保存 HTML 或错误页面"}
      require(body.contentLength()<0||body.contentLength()==expected){"ZIP 大小与导出记录不一致，未保存"}
      val started=android.os.SystemClock.elapsedRealtime();var last=started;var bytes=0L
      body.byteStream().use{input->
        val prefix=ByteArray(4);var size=0
        while(size<4){checkCurrent();val n=input.read(prefix,size,4-size);check(n>0){"ZIP 下载不完整"};size+=n}
        require(prefix[0]==80.toByte()&&prefix[1]==75.toByte()&&((prefix[2]==3.toByte()&&prefix[3]==4.toByte())||(prefix[2]==5.toByte()&&prefix[3]==6.toByte())||(prefix[2]==7.toByte()&&prefix[3]==8.toByte()))){"下载内容不是 ZIP，未保存"}
        checkCurrent();destination.open().use{output->
          output.write(prefix);bytes=4;val buffer=ByteArray(64*1024)
          while(true){
            checkCurrent();val n=input.read(buffer);if(n<0)break;if(n==0)continue
            require(bytes+n<=expected){"ZIP 超过声明大小，下载停止"};output.write(buffer,0,n);bytes+=n
            val now=android.os.SystemClock.elapsedRealtime();if(now-last>=500||bytes==expected){manager.progress(job,bytes,bytes*1000.0/(now-started).coerceAtLeast(1));last=now}
          }
          checkCurrent();check(bytes==expected){"ZIP 下载不完整，未自动重试"};manager.progress(job,bytes,0.0);manager.committing(job);output.flush()
          if(!destination.path.startsWith("content:")&&output is java.io.FileOutputStream)output.fd.sync()
        }
      }
    }
  }
  fun request(action:String,args:JSONObject):Any {
    val expected=if(args.has("_sessionGeneration"))args.getLong("_sessionGeneration").also{args.remove("_sessionGeneration")}else null
    when(action){"state"->return state();"restore"->{require(args.keys().asSequence().all{it=="fresh"}&&(!args.has("fresh")||args.get("fresh")is Boolean)){"恢复登录仅接受 fresh 布尔参数，不接受账号、密码或令牌"};return restore(args.optBoolean("fresh"))};"connect"->return connect(args);"register"->return register(args);"logout"->return logout(expected,args.optBoolean("keepPassword"))}
    val s=current()
    check(expected==null||expected==s.generation){"媒体账户已改变，操作未执行，请刷新后重新操作"}
    return when(action){
      "shared.state"->state().put("hostProtocol",1).put("mediaBase","https://appassets.androidplatform.net/rhvideo-shared-media/${s.generation}/").put("preferences",request("preferences",JSONObject().put("_sessionGeneration",s.generation)))
      "shared.request"->{
        val method=args.getString("method");val path=sharedContract.path(method,args.getString("path"))
        val body=args.opt("body").takeUnless{it==null||it===JSONObject.NULL}
        require(body==null||body is JSONObject||body is JSONArray){"接口内容必须是 JSON"}
        require(body==null||body.toString().toByteArray(Charsets.UTF_8).size<=20*1024*1024){"接口内容过大"}
        val builder=Request.Builder().url(s.base.resolve(path)!!).header("Authorization","Bearer ${token(s)}").header("Accept","application/json")
        if(method!="GET")builder.method(method,if(body==null&&method=="DELETE")null else (body?.toString()?:"{}").toRequestBody("application/json".toMediaType()))
        (if(method=="GET")http else writeHttp).newCall(builder.build()).execute().use{response->
          expire(s,response.code);val result=if(response.code in listOf(204,205))JSONObject.NULL else readJson(response)
          check(response.code==401||live(s)){"媒体账户已改变，旧响应未交付"}
          if(method!="GET")synchronized(lock){videoCache=null}
          JSONObject().put("status",response.code).put("body",result)
        }
      }
      "shared.preferences"->{
        val entries=args.getJSONObject("value");require(entries.keys().asSequence().all{(it.startsWith("rhvideo_")||it.startsWith("rhvideo."))&&!it.contains("token",true)&&entries.get(it)is String}){"界面偏好包含受保护字段"}
        val value=request("preferences",JSONObject().put("_sessionGeneration",s.generation))as JSONObject
        value.put("sharedUI",entries);request("preferences",JSONObject().put("_sessionGeneration",s.generation).put("value",value))
      }
      "exports.downloads"->RhVideoDownloads.get(appContext).list(downloadOwner(s))
      "exports.download.cancel"->{require(args.keys().asSequence().all{it=="taskId"});val task=args.getString("taskId");require(RhVideoExports.uuid(task));RhVideoDownloads.get(appContext).cancel(downloadOwner(s),task)}
      "exports.prepare"->synchronized(lock){check(live(s)){"媒体账户已改变"};exports.prepare(s.generation,args)}
      "exports.discard"->synchronized(lock){check(live(s)){"媒体账户已改变"};exports.discard(s.generation,args)}
      "exports.create"->{
        val body=synchronized(lock){check(live(s)){"媒体账户已改变"};exports.consume(s.generation,args)}
        RhVideoExports.identity(RhVideoExports.job(json(s,"api/v1/favorite-exports","POST",body,exportErrors=true) as JSONObject),"request_id",body.getString("request_id"))
      }
      "configuration.export"->{val values=args.optJSONObject("preferences")?:JSONObject();RhVideoBackups.preferences(values);val result=json(s,"api/v1/config-backups/export","POST",JSONObject().put("ui_preferences",values)) as JSONObject;RhVideoBackups.document(result);require(result.toString().toByteArray(Charsets.UTF_8).size<=RhVideoBackups.LIMIT){"配置备份超过 20 MB"};result}
      "configuration.preview"->{val document=args.getJSONObject("document");RhVideoBackups.document(document);val result=json(s,"api/v1/config-backups/preview","POST",document) as JSONObject;synchronized(lock){check(live(s)){"媒体账户已改变"};configuration.stage(s.generation,document,result)}}
"configuration.restore"->{val document=configuration.consume(s.generation,args.getString("ticket"));val result=json(s,"api/v1/config-backups/restore","POST",document) as JSONObject;RhVideoBackups.summary(result,true);synchronized(lock){check(live(s)){"媒体账户已改变"};favoriteLoaded=false;favoriteIds.clear();favoriteRevision++};try{readFavorites(s)}catch(e:Exception){result.put("clientWarning","记录已恢复，但收藏状态刷新失败：${e.message}")};result}
      "catalog.resource"->{
        val type=kind(args);require(type!="favorite"){"收藏需要分页读取"}
        val path="@catalog:$type"+if(type=="video"&&args.optBoolean("refresh"))":refresh"else ""
        val key=asset(s,path,false).removePrefix("rhvideo://")
        JSONObject().put("url","https://appassets.androidplatform.net/rhvideo-catalog/$key").put("generation",s.generation)
      }
      "playlist.prepare"->{
        val ticket=id(JSONObject().put("id",args.getString("ticket")));val values=args.getJSONArray("items");require(values.length() in 1..200)
        val chunk=(0 until values.length()).map{val v=values.getJSONObject(it);id(v);require(v.optString("title").length<=1024);JSONObject(v.toString())}
        synchronized(lock){
          check(live(s)){"媒体账户已改变"}
          val now=android.os.SystemClock.elapsedRealtime();prepared.values.removeAll{now-it.touched>=300000}
          val reset=args.optBoolean("reset");val existing=prepared[ticket]?.takeIf{it.generation==s.generation}
          require(!reset||existing!=null||prepared.size<8){"准备中的播放队列过多，请先释放不用的票据"}
          require(prepared.values.sumOf{if(reset&&it.ticket==ticket)0 else it.entries.size}+chunk.size<=100000){"准备中的播放列表合计超出 10 万项"}
          val q=if(reset){val options=JSONObject(args.getJSONObject("options").toString());require(options.toString().toByteArray(Charsets.UTF_8).size<=256*1024){"播放设置过大"};Prepared(ticket,s.generation,mutableListOf(),options)}else existing?:error("播放列表准备已失效")
          q.entries.addAll(chunk);q.touched=now;if(reset)prepared[ticket]=q
          JSONObject().put("count",q.entries.size)
        }
      }
      "playlist.discard"->{val ticket=id(JSONObject().put("id",args.getString("ticket")));synchronized(lock){check(live(s)){"媒体账户已改变"};val removed=prepared[ticket]?.takeIf{it.generation==s.generation}?.let{prepared.remove(ticket);true}?:false;JSONObject().put("removed",removed)}}
      "playlist.state"->{val mode=args.optString("mode","segments");require(mode in listOf("segments","sequential","sequential-super"));JSONObject(prefs.getString(accountKey(s)+"-playlist-"+mode,"{}")?:"{}")}
      "preview.mark"->{val marked=synchronized(lock){check(live(s)){"媒体账户已改变"};if(args.has("enabled"))require(args.get("enabled") is Boolean);preview.mark(kind(args),id(args),args.getString("title"),if(args.has("enabled"))args.getBoolean("enabled")else null)};emit("rhvideo-preview-mark",JSONObject(marked.toString()).put("generation",s.generation));marked}
      "preview.pending"->synchronized(lock){check(live(s)){"媒体账户已改变"};preview.pending()}
      "preview.result"->synchronized(lock){check(live(s)){"媒体账户已改变"};preview.result()}
      "preview.commit"->commitPreview(s)
      "operation"->{
        val call=contract.request(args)
        if(args.getString("name")=="index.video")videoCatalog(s,args.optJSONObject("query")?.optBoolean("refresh")?:false) else {
          val url=s.base.resolve(call.path)!!.newBuilder();call.query.forEach{(key,value)->url.addQueryParameter(key,value)}
          val value=json(s,url.build().toString(),call.method,call.body,exportErrors=args.getString("name").startsWith("exports."))
          if(args.getString("name").startsWith("exports.")){
            RhVideoExports.response(args.getString("name"),value)
            if(args.getString("name")!="exports.list")RhVideoExports.identity(value as JSONObject,"id",args.getJSONObject("params").getString("id"))
          }
          if(call.invalidatesCatalog)synchronized(catalogLock){synchronized(lock){if(live(s))videoCache=null}}
          value
        }
      }
      "resolve"->{
        val rows=args.getJSONArray("items");require(rows.length()<=100){"每次最多解析 100 个媒体"};val items=JSONArray()
        for(i in 0 until rows.length()){val v=rows.getJSONObject(i);items.put(normalized(s,v,v.optString("kind","video")))}
        JSONObject().put("items",items).put("generation",s.generation)
      }
      "images"->{val paths=args.getJSONArray("paths");require(paths.length()<=100);JSONArray().also{out->for(i in 0 until paths.length())out.put(asset(s,imagePath(paths.getString(i)),true))}}
      "preferences"->{
        synchronized(lock){check(live(s)){"媒体账户已改变"};val key=accountKey(s);val previous=JSONObject(prefs.getString(key,"{}")?:"{}")
          if(args.has("value")){val value=JSONObject(args.getJSONObject("value").toString());require(value.toString().length<=256*1024);value.put("autoRotate",RhVideoRotation.preference(previous));check(prefs.edit().putString(key,value.toString()).commit()){"无法保存偏好"};JSONObject().put("saved",true)}else previous.put("autoRotate",RhVideoRotation.preference(previous))}
      }
      "rotation.preference"->{val enabled=if(args.has("enabled")){require(args.get("enabled") is Boolean){"旋转开关无效"};args.getBoolean("enabled")}else null;JSONObject().put("enabled",rotationPreference(s.generation,enabled))}
      "playback.history"->JSONObject(prefs.getString(accountKey(s)+"-playback","{}")?:"{}")
      "playback.clear"->{prefs.edit().remove(accountKey(s)+"-playback").apply();JSONObject()}
      "catalog"->{
        val type=kind(args);val offset=args.optInt("offset",0).coerceIn(0,10000000);val limit=args.optInt("limit",36).coerceIn(1,72)
        val search=args.optString("search","").take(256);val folder=args.optString("folder","").take(1024)
        val items=JSONArray();val total:Int
        if(type=="video"){
          val rows=videoCatalog(s,args.optBoolean("refresh"));var matches=0
          for(i in 0 until rows.length()){
            val v=rows.getJSONObject(i);val labels=v.optString("folder_label")
            if((search.isBlank()||v.optString("original_filename").contains(search,true)||labels.contains(search,true))&&(folder.isEmpty()||labels.split(',').any{it.trim()==folder})){
              if(matches>=offset&&items.length()<limit)items.put(normalized(s,v,"video"));matches++
            }
          }
          total=matches
        }else{
          val path=if(type=="favorite")"api/v1/favorites"else "api/v1/${type}s"
          val url=s.base.resolve(path)!!.newBuilder().addQueryParameter("skip",offset.toString()).addQueryParameter("limit",limit.toString()).addQueryParameter("search",search)
          if(type=="favorite")url.addQueryParameter("media_type","all")else if(folder.isNotEmpty())url.addQueryParameter("folder",folder)
          val data=json(s,url.build().toString()) as? JSONObject?:error("媒体清单格式不兼容")
          total=data.getInt("total");val rows=data.getJSONArray("items");require(rows.length()<=72&&total>=0){"媒体清单格式不兼容"}
          for(i in 0 until rows.length()){val v=rows.getJSONObject(i);val t=if(type=="favorite")v.getString("type")else type;require(t in listOf("video","picture","novel"));items.put(normalized(s,v,t))}
        }
        JSONObject().put("items",items).put("total",total).put("generation",s.generation)
      }
      "folders"->{val type=kind(args);require(type!="favorite");json(s,"api/v1/${type}s/folders")}
      "favorites"->readFavorites(s)
      "favorite"->{val type=kind(args);require(type!="favorite");updateFavorite(s,type,id(args),args.getBoolean("enabled"))}
      "novel"->json(s,"api/v1/novels/${id(args)}")
      "chapter"->{val chapter=args.getInt("chapter");require(chapter in 0..100000);json(s,"api/v1/novels/${id(args)}/chapters/$chapter")}
      "progress"->{val ratio=args.getDouble("ratio");val chapter=args.getInt("chapter");require(ratio.isFinite()&&ratio in 0.0..1.0&&chapter in 0..100000);json(s,"api/v1/novels/${id(args)}/progress","PUT",JSONObject().put("chapter_index",chapter).put("scroll_ratio",ratio))}
      "frames"->{
        val data=json(s,"api/v1/screenshots/video/${id(args)}?per_video=40") as JSONObject;val values=data.getJSONArray("screenshots");val frames=JSONArray()
        for(i in 0 until minOf(values.length(),40)){val f=values.getJSONObject(i);frames.put(JSONObject().put("url",asset(s,storagePath(f.getString("url")),true)).put("seconds",f.optDouble("time_seconds",0.0)))}
        JSONObject().put("frames",frames)
      }
      else->error("未知的 RHVideo 操作")
    }
  }
  data class Playlist(val items:List<PlaybackQueue.Item>,val path:String,val position:Long,val ticket:String?=null,val globalIndex:Int=0,val lease:String?=null)
  fun playback(args:JSONObject,track:Boolean=true):Playlist {
    val s=current();check(!args.has("_sessionGeneration")||args.getLong("_sessionGeneration")==s.generation){"媒体账户已改变，操作未执行"};val selected=id(args);val queue=args.optJSONArray("queue")?:JSONArray();require(queue.length()<=500){"播放列表过大"}
    if(args.has("seconds")){val seconds=args.getDouble("seconds");require(seconds.isFinite()&&seconds in 0.0..604800.0)}
    if(args.has("playlist")){
      require(track){"放映不能替换独立播放器的队列"}
      val ticket=args.getString("playlist");val index=synchronized(lock){playbackPlan(s,ticket,selected=selected).plan.entries.indexOfFirst{it.id==selected}}
      require(index>=0);val window=playbackWindow(ticket,index)
      val position=if(args.has("seconds")){val seconds=args.getDouble("seconds");require(seconds.isFinite()&&seconds in 0.0..604800.0);(seconds*1000).toLong()}else if(args.optBoolean("resume")&&window.options.optBoolean("fullLength",true))(resume(s,selected)*1000).toLong()else if(window.options.optBoolean("reference"))window.starts[window.index]else 0
      return Playlist(window.items,window.items[window.index].path,position,ticket,index,window.lease)
    }
    val entries=linkedMapOf<String,String>()
    for(i in 0 until queue.length()){val item=queue.getJSONObject(i);entries[id(item)]=item.optString("title","视频").take(512)}
    if(!entries.containsKey(selected))entries[selected]=args.optString("title","视频").take(512)
    val seconds=if(!args.has("seconds")&&args.optBoolean("resume"))resume(s,selected)else args.optDouble("seconds",0.0);require(seconds.isFinite()&&seconds in 0.0..604800.0)
    if(!track){val suffix=if(args.optBoolean("super"))"?super=true"else"";val ordered=entries.map{(id,title)->PlaybackQueue.Item(asset(s,"api/v1/videos/$id/play$suffix",false),title)};return Playlist(ordered,asset(s,"api/v1/videos/$selected/play$suffix",false),(seconds*1000).toLong())}
    val ticket=UUID.randomUUID().toString();val rows=entries.map{(id,title)->JSONObject().put("id",id).put("title",title)}
    val options=synchronized(lock){JSONObject().put("fullLength",true).put("super",args.optBoolean("super")).put("loop",singleLoop).put("rate",singleRate)}
    val plan=RhVideoPlaybackPlan(rows,options);val index=plan.entries.indexOfFirst{it.id==selected}
    synchronized(lock){check(live(s)){"媒体账户已改变"};playbackSession=PlaybackSession(ticket,s.generation,plan,UUID.randomUUID().toString())}
    val window=playbackWindow(ticket,index)
    return Playlist(window.items,window.items[window.index].path,(seconds*1000).toLong(),ticket,index,window.lease)
  }
  fun sharedPlayback(args:JSONObject):Playlist{
    val s=current();check(args.getLong("_sessionGeneration")==s.generation){"媒体账户已改变"}
    val(path,image)=RhVideoSharedContract.media(args.getString("sharedPath"));require(!image){"播放器只接受视频接口"}
    val seconds=args.optDouble("seconds",0.0);require(seconds.isFinite()&&seconds in 0.0..604800.0)
    val uri=asset(s,path,false);return Playlist(listOf(PlaybackQueue.Item(uri,"RHVideo")),uri,(seconds*1000).toLong())
  }
  fun sharedResource(raw:String,range:String?):Media {
    val s=current()
    require(raw.substringBefore('/').toLongOrNull()==s.generation){"媒体连接已失效"}
    val(path,image)=RhVideoSharedContract.media(raw.substringAfter('/'))
    val bytes=range?.takeUnless{image}?.also{require(it.matches(Regex("bytes=[0-9]{1,19}-[0-9]{0,19}")))}
    val offset=bytes?.removePrefix("bytes=")?.substringBefore('-')?.toLong()?:0L
    return media(asset(s,path,image).substringAfterLast('/'),offset,image,bytes)
  }
  class Media(val stream:InputStream,val length:Long,val type:String,private val response:Response):java.io.Closeable {
    val status get()=response.code
    val contentRange get()=response.header("Content-Range")
    override fun close(){response.close()}
  }
  private fun executeNativeMedia(call:okhttp3.Call):Response {
    // Media3 cancels loaders by interrupting their thread. A synchronous
    // socket execute can ignore that interrupt until its read timeout. Keep
    // images/metadata on their existing path; only native media uses this
    // interruptible header wait, as in Media3's OkHttpDataSource.
    if(Thread.currentThread().isInterrupted){call.cancel();throw java.io.InterruptedIOException("视频读取已取消")}
    val result=java.util.concurrent.CompletableFuture<Response>()
    call.enqueue(object:okhttp3.Callback {
      override fun onFailure(call:okhttp3.Call,error:IOException){result.completeExceptionally(error)}
      override fun onResponse(call:okhttp3.Call,response:Response){if(!result.complete(response))response.close()}
    })
    try{return result.get()}
    catch(error:InterruptedException){
      call.cancel()
      // Cover both races: an already-delivered response which get() did not
      // consume, and a response arriving after cancellation. Neither may leak.
      result.whenComplete{response,_->response?.close()};result.cancel(false)
      Thread.currentThread().interrupt()
      throw java.io.InterruptedIOException("视频读取已取消").also{it.initCause(error)}
    }catch(error:java.util.concurrent.ExecutionException){throw (error.cause as? IOException?:IOException("视频读取失败",error.cause?:error))}
  }
  fun catalogResource(key:String):InputStream {
    require(key.matches(Regex("[a-f0-9-]{36}")))
    val entry=synchronized(lock){assets[key]}?:error("清单连接已失效")
    check(!entry.image&&live(entry.session)){"清单连接已失效"}
    val path=when(entry.path){
      "@catalog:video","@catalog:video:refresh"->"api/v1/videos?summary=true"
      "@catalog:picture"->"api/v1/pictures/catalog"
      "@catalog:novel"->"api/v1/novels?summary=true"
      else->error("未知清单")
    }
    val request=Request.Builder().url(entry.session.base.resolve(path)!!).header("Authorization","Bearer ${token(entry.session)}").header("Accept","application/json").build()
    val response=http.newCall(request).execute()
    try{
      expire(entry.session,response.code);check(response.isSuccessful&&live(entry.session)){"清单读取失败（HTTP ${response.code}）"}
      val body=response.body?:error("清单为空")
      require(body.contentType()?.subtype?.endsWith("json")==true&&body.contentLength()<=32*1024*1024){"清单无效或超过 32 MiB"}
      // Parse once, in the worker: no JSONArray/toString/bridge copy on the UI
      // path, and no second whole catalog retained in the Java heap.
      return object:FilterInputStream(body.byteStream()){
        var count=0L
        private fun checkSession(){if(!live(entry.session))throw IOException("RHVideo 登录已结束")}
        private fun counted(n:Int):Int{if(n>0)count+=n;if(count>32*1024*1024)throw IOException("清单超过 32 MiB");return n}
        override fun read():Int{checkSession();val n=`in`.read();checkSession();if(n>=0)counted(1);return n}
        override fun read(b:ByteArray,off:Int,len:Int):Int{checkSession();val n=`in`.read(b,off,len);checkSession();return counted(n)}
        override fun close(){response.close()}
      }
    }catch(error:Exception){response.close();throw error}
  }
  fun media(key:String,position:Long=0,image:Boolean,range:String?=null):Media {
    require(position>=0)
    val value=synchronized(lock){assets[key]}?:error("媒体连接已失效，请重新打开")
    require(value.image==image&&live(value.session)){"媒体连接已失效"}
    val request=Request.Builder().url(value.session.base.resolve(value.path)!!).header("Authorization","Bearer ${token(value.session)}")
    if(range!=null)request.header("Range",range) else if(position>0)request.header("Range","bytes=$position-")
    val call=mediaHttp.newCall(request.build())
    val response=if(image)call.execute()else executeNativeMedia(call)
    try{
      expire(value.session,response.code)
      if(!image&&response.code==416&&live(value.session)){
        val field=response.header("Content-Range")
        val size=field?.takeIf{it.length<=40}?.trim()?.let{Regex("(?i)^bytes \\*/([0-9]{1,20})$").matchEntire(it)?.groupValues?.get(1)?.toLongOrNull()}
        if(size!=null&&size==position)return Media(java.io.ByteArrayInputStream(ByteArray(0)),0,"application/octet-stream",response)
      }
      check(response.isSuccessful&&live(value.session)){"媒体读取失败（HTTP ${response.code}）"}
      if(position>0)require(response.code==206&&response.header("Content-Range")?.startsWith("bytes $position-")==true){"服务器未正确支持视频跳转"}
      val body=response.body?:error("媒体为空");val claimed=body.contentType()?.toString()?:"application/octet-stream"
      if(image)require(body.contentLength()<=32*1024*1024){"图片超过 32 MiB"}
      val type=if(image)RhVideoImageMime.sniff(body.source(),claimed)else claimed
      // Sniffing can wait on the network after the response-header check.
      // Never publish an old account's MIME/length when that wait outlives it.
      check(live(value.session)){"RHVideo 登录已结束"}
      val stream=object:FilterInputStream(body.byteStream()){
        var read=0L
        private fun checkSession(){if(!live(value.session))throw IOException("RHVideo 登录已结束")}
        // Check on both sides of a blocking read: a request already waiting
        // for bytes must not return those bytes to a later/logged-out account.
        override fun read():Int{checkSession();val n=super.read();checkSession();if(n>=0)read++;if(image&&read>32*1024*1024)throw IOException("图片过大");return n}
        override fun read(b:ByteArray,off:Int,len:Int):Int{checkSession();val n=`in`.read(b,off,len);checkSession();if(n>0)read+=n;if(image&&read>32*1024*1024)throw IOException("图片过大");return n}
        override fun close(){response.close()}
      }
      return Media(stream,body.contentLength(),type,response)
    }catch(e:Exception){response.close();throw e}
  }
}
