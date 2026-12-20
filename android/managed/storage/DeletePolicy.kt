package com.railgunhamster.rhfiles

import org.json.JSONObject

/** One deletion policy shared by the file list and both media viewers. */
internal object DeletePolicy {
  fun describe(storage:NativeStorage,paths:List<String>):JSONObject {
    require(paths.isNotEmpty()&&paths.size<=1000){"请选择 1–1000 个文件"}
    val local=paths.all{!storage.isRemote(it)&&!storage.isDocument(it)}
    val hasRhFiles=paths.any{storage.isRemote(it)&&storage.remote.isRhFiles(it)}
    if(hasRhFiles){
      require(paths.all{storage.isRemote(it)&&storage.remote.isRhFiles(it)}&&storage.remote.canRecycle(paths)){"目标 RHFiles 设备不支持回收站或未授予删除权限，文件已保留"}
      return JSONObject().put("recycle",true).put("kind","remote")
        .put("message","移入目标设备的回收站，可在对方回收站恢复或永久删除。")
    }
    return JSONObject().put("recycle",local).put("kind",if(local)"local"else"permanent")
      .put("message",if(local)"移入 RHFiles 回收站，可在首页恢复。"else"本次为永久删除，无法撤销。")
  }
}
