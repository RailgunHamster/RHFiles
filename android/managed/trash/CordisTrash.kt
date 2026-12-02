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
  }
}
