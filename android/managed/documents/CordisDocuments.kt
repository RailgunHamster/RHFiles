package com.railgunhamster.rhfiles

import android.content.Intent
import android.os.*
import org.json.JSONObject

internal class CordisDocuments : ManagedFeature {
  override fun MainActivity.register(m: FeatureModules.Module) {
    m.action("ebook.open") { _, args ->
      val path=args.getString("path");val requestedName=args.getString("name")
      require(EbookSource.supported(requestedName)){"不支持的电子书格式"}
      val (openPath,openName,openKey)=if(storage.isRemote(path)){
        val (cached,displayName,bookKey)=EbookSource.prepareRemote(this,storage,path,requestedName)
        Triple(cached.path,displayName,bookKey)
      }else{
        if(storage.isDocument(path))storage.docUri(path)else require(storage.local(path).let{it.isFile&&it.canRead()}){"电子书不存在或无法读取"}
        Triple(path,requestedName,null)
      }
      onUi{startActivity(Intent(this,EbookActivity::class.java).putExtra("path",openPath).putExtra("name",openName).apply{if(openKey!=null)putExtra("key",openKey)}.putExtra("theme",args.optString("theme","light")));true}
    }
    m.action("text.read") { _, args ->
      val result=SafeFiles.readText(storage.local(args.getString("path")))
      JSONObject().put("text",result.first).put("revision",result.second)
    }
    m.action("text.preview") { _, args ->
      TextPreview.preview(storage,args.getString("path"),args.getString("requestId"),args.optInt("maxBytes",256*1024))
    }
    m.action("text.preview.cancel") { _, args ->
      TextPreview.cancel(args.getString("requestId"))
    }
    m.action("text.save") { _, args ->
      SafeFiles.saveText(storage.local(args.getString("path")),args.getString("text"),args.getString("revision"));true
    }
  }
}
