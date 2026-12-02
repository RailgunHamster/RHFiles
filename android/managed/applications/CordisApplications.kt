package com.railgunhamster.rhfiles

import android.app.usage.StorageStatsManager
import android.app.AppOpsManager
import android.content.Intent
import android.content.Context
import android.content.pm.ApplicationInfo
import android.net.Uri
import android.os.*
import android.os.storage.StorageManager
import android.provider.Settings
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

internal class CordisApplications : ManagedFeature {
  override fun MainActivity.register(m: FeatureModules.Module) {
    m.action("app.icon") { _, args ->
      appIcons.read(args.getString("package"),args.optInt("maxEdge",64))
    }
    m.action("apps") { _, _ ->
      apps()
    }
    m.action("app.action") { _, args ->
      val pkg=args.getString("package");packageManager.getApplicationInfo(pkg,0)
      onUi {when(args.getString("action")) {
        "launch" -> startActivity(packageManager.getLaunchIntentForPackage(pkg) ?: error("此应用没有可启动界面"))
        "uninstall" -> startActivity(Intent(Intent.ACTION_DELETE,Uri.parse("package:$pkg")))
        "settings" -> startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,Uri.parse("package:$pkg")))
        else -> error("未知应用操作")
      }};true
    }
  }

  @Suppress("DEPRECATION") private fun MainActivity.apps():JSONArray {
    val array=JSONArray();val ops=getSystemService(Context.APP_OPS_SERVICE) as AppOpsManager
    val usage=ops.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS,android.os.Process.myUid(),packageName)==AppOpsManager.MODE_ALLOWED
    packageManager.getInstalledApplications(0).forEach{app->
      val info=packageManager.getPackageInfo(app.packageName,0)
      val apkBytes=(listOf(app.sourceDir)+ (app.splitSourceDirs?.toList() ?: emptyList())).sumOf{File(it).length()}
      val item=JSONObject().put("package",app.packageName).put("name",app.loadLabel(packageManager).toString())
        .put("version",info.versionName ?: "").put("system",app.flags and ApplicationInfo.FLAG_SYSTEM != 0).put("apkBytes",apkBytes)
        .put("split",app.splitSourceDirs?.isNotEmpty()==true).put("updatedMs",info.lastUpdateTime)
      if(usage && Build.VERSION.SDK_INT>=26)try{
        val stats=getSystemService(StorageStatsManager::class.java).queryStatsForPackage(StorageManager.UUID_DEFAULT,app.packageName,android.os.Process.myUserHandle())
        item.put("appBytes",stats.appBytes).put("dataBytes",stats.dataBytes).put("cacheBytes",stats.cacheBytes)
      }catch(_:Exception){}
      array.put(item)
    };return array
  }
}
