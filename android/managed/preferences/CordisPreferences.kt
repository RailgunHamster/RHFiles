package com.railgunhamster.rhfiles

import android.os.*
import org.json.JSONObject

internal class CordisPreferences : ManagedFeature {
  override fun MainActivity.register(m: FeatureModules.Module) {
    m.action("config.pending") { _, _ ->
      backup.pending() ?: JSONObject.NULL
    }
    m.action("config.ack") { _, args ->
      backup.acknowledge(args.getString("id"));true
    }
    m.action("config.rollback") { _, _ ->
      synchronized(settingsLock){updates.restoreSettings{backup.recover()};true}
    }
    m.deferred("config.export.pick","config.import.pick") { command, args, reply ->
      require(picker==null){"已有系统选择器打开"}
      backupUi.begin(command=="config.export.pick",args.optJSONObject("web")?:JSONObject(),reply)
    }
  }
}
