package com.railgunhamster.rhfiles

import android.os.*
import org.json.JSONArray
import org.json.JSONObject

internal class CordisIntents : ManagedFeature {
  override fun MainActivity.register(m: FeatureModules.Module) {
    m.action("open","share") { command, args ->
      openOrShare(command,args)
    }
    m.action("shares") { _, args ->
      val paths=JSONArray(shared.toString())
      // Preserve the existing API for automation clients which expect a list.
      if(!args.optBoolean("includeView"))paths else JSONObject().put("id",deliveryId)
        .put("view",incomingImage!=null).put("paths",paths)
    }
    m.action("shares.clear") { _, args ->
      clearDelivery(args.optLong("id",deliveryId))
    }
    m.action("view.image") { _, args ->
      // No caller-provided path. Only the current ACTION_VIEW grant can be read.
      val image=incomingImage?.takeIf{it.id==args.getLong("id")}?:error("图片已关闭")
      val result=image.read(this)
      check(image===incomingImage){"已切换图片"}
      result
    }
  }
}
