package com.railgunhamster.rhfiles

import android.os.*

internal class CordisUpdates : ManagedFeature {
  override fun MainActivity.register(m: FeatureModules.Module) {
    m.action("update.status") { _, _ ->
      updates.status()
    }
    m.action("update.save") { _, args ->
      synchronized(settingsLock){updates.save(args)}
    }
    m.action("update.check") { _, args ->
      updates.check(args.optBoolean("manual"),args.optString("reason","manual"))
    }
    m.action("update.download") { _, _ ->
      onUi{updates.download()}
    }
    m.action("update.cancel") { _, _ ->
      updates.cancel()
    }
    m.action("update.install") { _, _ ->
      installUpdate()
    }
  }
}
