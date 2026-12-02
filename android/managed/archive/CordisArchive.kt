package com.railgunhamster.rhfiles

import android.os.*
import org.json.JSONArray
import org.json.JSONObject

internal class CordisArchive : ManagedFeature {
  override fun MainActivity.register(m: FeatureModules.Module) {
    m.action("archive.list") { _, args ->
      JSONArray(Archives.list(storage.local(args.getString("path"))).map{JSONObject().put("name",it.name).put("size",it.size).put("isDir",it.directory)})
    }
  }
}
