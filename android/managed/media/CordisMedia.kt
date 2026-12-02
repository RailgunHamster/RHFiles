package com.railgunhamster.rhfiles

import android.content.Intent
import android.os.*
import android.provider.MediaStore
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

internal class CordisMedia : ManagedFeature {
  override fun MainActivity.register(m: FeatureModules.Module) {
    m.action("media.thumbnail") { _, args ->
      thumbnails.read(args.getString("path"),args.optInt("maxEdge",160))
    }
    m.action("media.image") { _, args ->
      remoteImages.read(args.getString("path"),args.optInt("maxEdge",1920))
    }
    m.action("image.wallpaper") { _, args ->
      val uri=ImageWallpaper.prepare(this,storage,args.getString("path"))
      onUi{try{startActivity(ImageWallpaper.intent(this,uri))}catch(_:android.content.ActivityNotFoundException){error("当前系统没有可用的壁纸设置界面，请用系统图库设置")};true}
    }
    m.action("media.play") { _, args ->
      val path=args.getString("path")
      if(storage.isRemote(path))require(!storage.remote.stat(path).isDir){"不是媒体文件"}
      else if(storage.isDocument(path))storage.docUri(path)else require(storage.local(path).let{it.isFile && it.canRead()}){"媒体文件不存在或无法读取"}
      val queue=PlaybackQueue.parse(args).filter{item->try{if(storage.isDocument(item.path))storage.docUri(item.path)else if(!storage.isRemote(item.path))storage.local(item.path);true}catch(_:Exception){false}}
      onUi{startActivity(Intent(this,PlaybackActivity::class.java).putExtra("path",path).putExtra("name",args.optString("name")).putExtra("kind",args.optString("kind","video")).putExtra("queue",PlaybackQueue.json(queue)))};true
    }
    m.action("media.library") { _, args ->
      media(args)
    }
  }

  private fun MainActivity.media(args:JSONObject):JSONObject {
    val category=args.getString("category");val folder=args.optString("folder");val albums=args.optBoolean("albums");val groups=linkedMapOf<String,JSONObject>()
    require(category in listOf("image","video","audio"))
    val type=when(category){"image"->MediaStore.Files.FileColumns.MEDIA_TYPE_IMAGE;"audio"->MediaStore.Files.FileColumns.MEDIA_TYPE_AUDIO;else->MediaStore.Files.FileColumns.MEDIA_TYPE_VIDEO}
    val entries=JSONArray();var total=0;var bytes=0L
    contentResolver.query(MediaStore.Files.getContentUri("external"),arrayOf(MediaStore.MediaColumns.DATA,MediaStore.MediaColumns.DISPLAY_NAME,MediaStore.MediaColumns.SIZE,MediaStore.MediaColumns.DATE_MODIFIED),
      "${MediaStore.Files.FileColumns.MEDIA_TYPE}=?",arrayOf(type.toString()),"${MediaStore.MediaColumns.DATE_MODIFIED} DESC")?.use{cursor->
      while(cursor.moveToNext()){
        val path=cursor.getString(0) ?: continue;if(!args.optBoolean("showHidden")&&path.split('/').any{it.startsWith('.')})continue
        val parent=File(path).parent?:continue;if(folder.isNotBlank()&&parent!=folder)continue
        val size=cursor.getLong(2);total++;bytes+=size
        val entry=NativeEntry(path,cursor.getString(1),false,size,cursor.getLong(3)*1000).json()
        if(albums){val group=groups[parent];if(group!=null){group.put("count",group.getInt("count")+1);group.put("size",group.getLong("size")+size)}else groups[parent]=NativeEntry(parent,File(parent).name,true,size,cursor.getLong(3)*1000).json().put("libraryAlbum",true).put("count",1).put("cover",entry)}
        else if(entries.length()<2000)entries.put(entry)
      }
    };val result=if(albums)JSONArray(groups.values.take(2000))else entries
    return JSONObject().put("entries",result).put("total",if(albums)groups.size else total).put("totalBytes",bytes).put("truncated",if(albums)groups.size>2000 else total>2000)
  }
}
