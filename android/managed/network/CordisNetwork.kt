package com.railgunhamster.rhfiles

import android.Manifest
import android.content.pm.PackageManager
import android.os.*

internal class CordisNetwork : ManagedFeature {
  override fun MainActivity.register(m: FeatureModules.Module) {
    m.action("connections") { _, _ ->
      storage.remote.connections()
    }
    m.action("connection.retired") { _, _ ->
      storage.remote.retiredConnections()
    }
    m.action("connection.get") { _, args ->
      storage.remote.editable(args.getString("id"))
    }
    m.action("lan.start") { _, args ->
      lanDiscovery.start(args.optString("protocol","smb"))
    }
    m.action("lan.state") { _, args ->
      lanDiscovery.state(args.getString("id"))
    }
    m.action("lan.stop") { _, args ->
      lanDiscovery.stop(args.getString("id"));true
    }
    m.action("ftp.status") { _, _ ->
      FtpAccess.status()
    }
    m.action("ftp.start") { _, args ->
      if(Build.VERSION.SDK_INT>=33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED)onUi{requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS),11)}
      FtpAccess.start(applicationContext,args)
    }
    m.action("ftp.stop") { _, _ ->
      FtpAccess.stop()
    }
    m.action("connection.save") { _, args ->
      synchronized(settingsLock){require(args.optString("type")!="rhfiles"){"RHFiles 只支持设备组，请在设备组中添加"};require(!sharedConfig.busy){"请等待配置同步完成"};if(args.optString("id").isNotBlank()){UsageAnalysis.requireConnectionsIdle(args.getString("id"));RemoteStorage.requireIdle(FileTasks.list(this),args.getString("id"))};storage.remote.save(args).also{locationsChanged()}}
    }
    m.action("connection.delete") { _, args ->
      synchronized(settingsLock){require(!sharedConfig.busy){"请等待配置同步完成"};UsageAnalysis.requireConnectionsIdle(args.getString("id"));RemoteStorage.requireIdle(FileTasks.list(this),args.getString("id"));storage.remote.remove(args.getString("id"));locationsChanged();true}
    }
  }
}
