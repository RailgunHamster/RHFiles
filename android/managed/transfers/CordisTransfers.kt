package com.railgunhamster.rhfiles

import android.os.*

internal class CordisTransfers : ManagedFeature {
  override fun MainActivity.register(m: FeatureModules.Module) {
    m.action("transfer.settings") { _, _ ->
      DeviceTransferSettings.read(this)
    }
    m.action("transfer.configure") { _, args ->
      synchronized(settingsLock){DeviceTransferSettings.save(this,args)}
    }
  }
}
