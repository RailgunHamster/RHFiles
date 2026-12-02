package com.railgunhamster.rhfiles

import android.os.*
import org.json.JSONArray
import org.json.JSONObject

internal class CordisFiles : ManagedFeature {
  override fun MainActivity.register(m: FeatureModules.Module) {
    m.action("list") { _, args ->
      val path=args.getString("path");val entries=storage.list(path)
      JSONObject().put("path",path).put("entries",JSONArray(entries.map{it.json()})).put("truncated",entries.size>=50000)
    }
    m.action("create") { _, args ->
      storage.create(args.getString("parent"),args.getString("name"),args.optBoolean("directory"))
    }
    m.action("rename") { _, args ->
      storage.rename(args.getString("path"),args.getString("name"))
    }
    m.action("cache.install") { _, args ->
      openOrShare("open",JSONObject().put("path",OpenCache.output(this,FileTasks.status(this,args.getString("jobId")))))
    }
  }
}
