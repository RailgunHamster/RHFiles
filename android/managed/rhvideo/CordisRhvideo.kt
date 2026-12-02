package com.railgunhamster.rhfiles

import android.content.Intent
import android.os.*
import org.json.JSONObject

internal class CordisRhvideo : ManagedFeature {
  override fun MainActivity.register(m: FeatureModules.Module) {
    m.action("rhvideo.open") { _, args ->
      onUi{startActivity(Intent(this,RhVideoActivity::class.java).putExtra("rhvideoSharedFrontend",args.optBoolean("shared",false)));JSONObject().put("opened",true)}
    }
  }
}
