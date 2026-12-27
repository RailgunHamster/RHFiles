package com.railgunhamster.rhfiles

import android.content.Intent
import android.content.pm.PackageManager
import android.os.CancellationSignal
import android.os.Process
import android.provider.OpenableColumns
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.InputStream

/** Activity-scoped read access only. Never import or persist a provider URI. */
internal class IncomingImage(val id:Long, intent:Intent) {
  private val uri=intent.data
  private val type=intent.type
  private val signal=CancellationSignal()
  @Volatile private var stream:InputStream?=null

  fun cancel(){
    signal.cancel()
    try{stream?.close()}catch(_:Exception){}
  }

  fun read(activity:MainActivity):JSONObject {
    val address=uri?:error("未收到图片地址")
    require(type==null||type.startsWith("image/",ignoreCase=true)){"仅支持打开图片"}
    require(address.scheme=="content" && !address.authority.isNullOrBlank() &&
      address.userInfo==null && !address.authority.equals(activity.packageName+".fileprovider",ignoreCase=true)
      && address.toString().length<=16384){"图片地址无效"}
    // A forged explicit intent must not turn the app's broader storage
    // permissions into a read service for arbitrary paths.
    val flags=Intent.FLAG_GRANT_READ_URI_PERMISSION
    require(activity.checkUriPermission(address,Process.myPid(),Process.myUid(),flags)==PackageManager.PERMISSION_GRANTED){
      "来源应用未授权读取这张图片，请从来源应用重新打开"
    }
    val resolver=activity.contentResolver
    val fallback="外部图片"
    signal.throwIfCanceled()
    val name=try{
      resolver.query(address,arrayOf(OpenableColumns.DISPLAY_NAME),null,null,null,signal)?.use { c->
        val column=c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
        if(column>=0&&c.moveToFirst())c.getString(column) else null
      }?.take(160)?.filterNot{it.isISOControl()}?.takeIf{it.isNotBlank()}?:fallback
    }catch(_:Exception){fallback}
    val limit=24*1024*1024
    val tooLarge="图片超过 24 MB，无法直接预览"
    signal.throwIfCanceled()
    val bytes=try {
      val fd=resolver.openAssetFileDescriptor(address,"r",signal)?:error("来源应用未提供图片")
      fd.use {
        require(it.length<=limit){tooLarge}
        it.createInputStream().use { input->
          stream=input
          val output=ByteArrayOutputStream()
          val buffer=ByteArray(65536)
          while(true){
            signal.throwIfCanceled()
            val n=input.read(buffer)
            if(n<0)break
            require(n>0){"图片读取中断"}
            require(output.size()+n<=limit){tooLarge}
            output.write(buffer,0,n)
          }
          output.toByteArray()
        }
      }
    }catch(_:java.io.IOException){error("图片读取失败，请从来源应用重新打开")}
    catch(_:SecurityException){error("图片授权已失效，请从来源应用重新打开")}
    finally{stream=null}
    signal.throwIfCanceled()
    return activity.remoteImages.decode(bytes,1920,keepOriginal=true).put("name",name)
  }
}
