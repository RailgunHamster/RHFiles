package com.railgunhamster.rhfiles

import android.os.*
import org.json.JSONArray

internal class CordisIntents : ManagedFeature {
  override fun MainActivity.register(m: FeatureModules.Module) {
    m.action("open","share") { command, args ->
      openOrShare(command,args)
    }
    m.action("shares") { _, _ ->
      JSONArray(shared.toString())
    }
    m.action("shares.clear") { _, _ ->
      shared=JSONArray();true
    }
  }
}
