package com.railgunhamster.rhfiles

import android.os.*
import org.json.JSONObject

internal class CordisConfigSync : ManagedFeature {
  override fun MainActivity.register(m: FeatureModules.Module) {
    m.action("sync.status") { _, _ ->
      sharedConfig.status()
    }
    m.action("sync.save") { _, args ->
      sharedConfig.save(args).also{mainHandler.post{appWebView?.evaluateJavascript("window.dispatchEvent(new Event('rhfiles-sync-changed'))",null)}}
    }
    m.action("sync.run") { _, args ->
      require(backup.pending()==null){"请先完成配置导入"};sharedConfig.run(args.getJSONObject("web"),args.optBoolean("manual"),args.optString("token"),args.optString("choice"))
    }
    m.action("sync.apply") { _, args ->
      synchronized(settingsLock){
      UsageAnalysis.requireConnectionsIdle()
      val jobs=FileTasks.list(this);require((0 until jobs.length()).none{jobs.getJSONObject(it).optString("state") in listOf("queued","scanning","running","paused")}){"请先结束文件任务，再应用同步配置"}
      sharedConfig.apply(args.getString("id"),args.getJSONObject("web")).also{locationsChanged()}
    }
    }
    m.action("sync.ack") { _, args ->
      sharedConfig.acknowledge(args.getString("id"))
    }
    m.action("sync.rollback") { _, _ ->
      sharedConfig.recover()?:JSONObject.NULL
    }
    m.action("sync.rollbackWeb") { _, _ ->
      sharedConfig.rollbackWeb()?:JSONObject.NULL
    }
    m.action("sync.rollbackAck") { _, _ ->
      sharedConfig.clearRollback();true
    }
  }
}
