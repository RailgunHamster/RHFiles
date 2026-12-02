package com.railgunhamster.rhfiles

import android.os.*
import org.json.JSONObject

internal class CordisApplication : ManagedFeature {
  override fun MainActivity.register(m: FeatureModules.Module) {
    m.action("capabilities") { _, _ ->
      JSONObject().put("version",3).put("automation",true).put("nativeBack",true).put("appUpdates",true).put("nativePlayback",true).put("nativeThumbnails",true).put("adaptiveLayout",true).put("restoreNavigation",restoreNavigation).put("nativeEbooks",true).put("dualPane",true).put("nearby",true).put("paneTouch",true).put("configBackup",true).put("configSync",true).put("storageAnalysis",true).put("deviceTransfers",true).put("windowFullscreen",true)
    }
    m.action("runtime.modules") { _, _ -> nativeModules.catalog() }
  }
}
