package com.railgunhamster.rhfiles

import android.os.*

internal class CordisTrash : ManagedFeature {
  override fun MainActivity.register(m: FeatureModules.Module) {
    m.action("delete.policy") { _, args ->
      val paths=args.getJSONArray("paths");DeletePolicy.describe(storage,(0 until paths.length()).map{paths.getString(it)})
    }
    m.action("trash.list") { _, _ ->
      Trash.list(this)
    }
    m.action("remote.recycle.list") { _, args ->
      storage.remote.rhFilesRecycleBinList(args.getString("id"))
    }
    m.action("remote.recycle.restore") { _, args ->
      val ids=args.getJSONArray("ids")
      storage.remote.rhFilesRecycleBinRestore(args.getString("id"),(0 until ids.length()).map{ids.getString(it)},args.optString("policy","skip"))
    }
    m.action("remote.recycle.prepareDelete") { _, args ->
      val ids=args.getJSONArray("ids")
      storage.remote.rhFilesRecycleBinPrepareDelete(args.getString("id"),(0 until ids.length()).map{ids.getString(it)})
    }
    m.action("remote.recycle.delete") { _, args ->
      storage.remote.rhFilesRecycleBinDelete(args.getString("id"),args.getString("planId"),args.optBoolean("confirmed",false))
    }
    m.action("remote.recycle.discardPlan") { _, args ->
      storage.remote.rhFilesRecycleBinDiscardPlan(args.getString("id"),args.getString("planId"))
      org.json.JSONObject().put("ok",true)
    }
  }
}
