package com.railgunhamster.rhfiles

import android.os.*

internal class CordisDeviceGroups : ManagedFeature {
  override fun MainActivity.register(m: FeatureModules.Module) {
    m.action("groups.connect","groups.diagnostics","groups.cancel","groups.refresh") { command, args ->
      DeviceGroups.run(command.removePrefix("groups."),args,storage.remote)
    }
    m.action("groups.state","groups.create","groups.request","groups.approve","groups.join","groups.export","groups.remove","groups.restore","groups.forget","groups.configure","groups.setAlias") { command, args ->
      synchronized(settingsLock){require(!sharedConfig.busy){"请等待配置同步完成"};DeviceGroups.run(command.removePrefix("groups."),args,storage.remote).also{if(command in listOf("groups.create","groups.join","groups.restore","groups.configure"))DeviceFileServer.membershipChanged();locationsChanged()}}
    }
  }
}
