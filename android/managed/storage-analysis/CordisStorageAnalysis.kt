package com.railgunhamster.rhfiles

import android.os.*

internal class CordisStorageAnalysis : ManagedFeature {
  override fun MainActivity.register(m: FeatureModules.Module) {
    m.action("analysis.start") { _, args ->
      synchronized(settingsLock){require(!sharedConfig.isApplying()){"正在应用同步配置，请稍后再分析"};UsageAnalysis.get(this).start(args.getString("root"),args.optString("owner","first"))}
    }
    m.action("analysis.latest") { _, args ->
      UsageAnalysis.get(this).latest(args.optString("owner","first"),args.getString("root"))
    }
    m.action("analysis.status") { _, args ->
      UsageAnalysis.get(this).status(args.getString("id"))
    }
    m.action("analysis.page") { _, args ->
      UsageAnalysis.get(this).page(args)
    }
    m.action("analysis.cancel") { _, args ->
      UsageAnalysis.get(this).cancel(args.getString("id"))
    }
  }
}
