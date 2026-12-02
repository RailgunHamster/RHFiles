package com.railgunhamster.rhfiles

import android.Manifest
import android.content.pm.PackageManager
import android.os.*

internal class CordisTasks : ManagedFeature {
  override fun MainActivity.register(m: FeatureModules.Module) {
    m.action("job.start") { _, args ->
      if(Build.VERSION.SDK_INT>=33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED)
        onUi{requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS),11)}
      synchronized(settingsLock){require(!sharedConfig.isApplying()){"正在应用同步配置，请稍后再启动文件任务"};FileTasks.start(this,args.getString("op"),args.getJSONObject("args"))}
    }
    m.action("jobs") { _, _ ->
      FileTasks.list(this)
    }
    m.action("job.status") { _, args ->
      FileTasks.status(this,args.getString("id"))
    }
    m.action("job.control") { _, args ->
      FileTasks.control(this,args.getString("id"),args.getString("action"));true
    }
  }
}
