package com.railgunhamster.rhfiles

import android.net.Uri
import android.util.Base64
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.*
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.TimeUnit
import javax.net.ssl.*
import com.railgunhamster.rhfiles.SafeFiles.readBytesBounded

/** Native HTTPS API. The pinned SHA-256 certificate is the device identity;
 * credentials stay in RemoteStorage's Android Keystore encrypted profiles. */
internal class RhFilesConnection(private var config:JSONObject) {
  companion object {
    private val clients=linkedMapOf<String,OkHttpClient>()
    private val JSON="application/json; charset=utf-8".toMediaType()
    internal fun valid(c:JSONObject) {
      val u=c.getString("url").toHttpUrl()
      require(u.isHttps&&u.username.isEmpty()&&u.password.isEmpty()&&u.query==null&&u.fragment==null&&u.encodedPath=="/"){"RHFiles 地址必须是 HTTPS 主机和端口，不含路径或账号"}
      require(GroupAddresses.localAddress(u.host)){"仅允许本机、局域网或 Tailscale IPv4 地址 / Local, LAN or Tailscale IPv4 address required"}
      require(c.optString("fingerprint").matches(Regex("[0-9a-f]{64}"))){"需要电脑端证书 SHA-256 指纹"}
    }
    @Synchronized internal fun client(c:JSONObject):OkHttpClient {
      valid(c);val host=c.getString("url").toHttpUrl().host;val pin=c.getString("fingerprint");val key="$host:$pin"
      clients[key]?.let{return it}
      val trust=object:X509TrustManager {
        override fun getAcceptedIssuers()=emptyArray<X509Certificate>()
        override fun checkClientTrusted(chain:Array<X509Certificate>,auth:String){throw CertificateException("Unsupported client certificate")}
        override fun checkServerTrusted(chain:Array<X509Certificate>,auth:String) {
          if(chain.isEmpty())throw CertificateException("Missing server certificate")
          chain[0].checkValidity()
          val actual=MessageDigest.getInstance("SHA-256").digest(chain[0].encoded)
          val expected=pin.chunked(2).map{it.toInt(16).toByte()}.toByteArray()
          if(!MessageDigest.isEqual(actual,expected))throw CertificateException("电脑证书已改变，请核对设备组身份；已阻止发送登录凭据")
        }
      }
      val tls=SSLContext.getInstance("TLS").apply{init(null,arrayOf<TrustManager>(trust),SecureRandom())}
      val client=OkHttpClient.Builder().sslSocketFactory(tls.socketFactory,trust)
        // Explicit certificate pairing replaces CA/hostname identity, but this
        // verifier is never usable for a host other than this paired endpoint.
        .hostnameVerifier{hostname,_->hostname==host}.connectTimeout(8,TimeUnit.SECONDS).readTimeout(180,TimeUnit.SECONDS).writeTimeout(120,TimeUnit.SECONDS)
        .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false).proxy(java.net.Proxy.NO_PROXY).build()
      if(clients.size>=32){val first=clients.keys.first();clients.remove(first)?.connectionPool?.evictAll()};clients[key]=client;return client
    }
  }
  internal class HttpFailure(val status:Int,message:String):IOException(message)
  private fun request(method:String,endpoint:String,path:String?=null,body:RequestBody?=null,headers:Map<String,String> = emptyMap(),authenticate:Boolean=true,extra:Map<String,String> = emptyMap(),retryGroup:Boolean=true,recoverRoute:Boolean=true,observe:Boolean=true):Response {
    valid(config);require(config.optString("groupId").matches(Regex("[0-9a-f]{64}"))&&config.optString("groupPeerId").matches(Regex("[0-9a-f]{64}"))){"独立连接已移除，请通过设备组连接"};require(endpoint.startsWith("/api/v1/")&&!endpoint.contains("?")&&!endpoint.contains("#")){"非法接口路径"}
    if(authenticate&&config.optString("groupId").isNotEmpty()&&recoverRoute)config=GroupConnections.resolve(config)
    val url=config.getString("url").toHttpUrl().newBuilder().encodedPath(endpoint).apply{if(path!=null)addQueryParameter("path",path);extra.forEach{(k,v)->addQueryParameter(k,v)}}.build()
    val builder=Request.Builder().url(url).method(method,body)
    if(authenticate)builder.header("Authorization",DeviceGroups.authorization(config))
    headers.forEach{(k,v)->builder.header(k,v)}
    val requestStart=android.os.SystemClock.elapsedRealtime()
    val response=try{ReadHttp.execute(client(config).newCall(builder.build()))}catch(e:IOException){
      if(observe)GroupConnections.requestFailed(config,ConnectionBudget.classify(e),android.os.SystemClock.elapsedRealtime()-requestStart,method !in listOf("GET","HEAD"))
      if(authenticate&&recoverRoute&&config.optString("groupId").isNotEmpty()){
        GroupConnections.failed(config)
        // An ambiguous write may already have committed: never replay it. tus
        // recovery explicitly checks HEAD/offset before resending staged bytes.
        if(method in listOf("GET","HEAD")){config=GroupConnections.resolve(config,"read_recovery",true);return request(method,endpoint,path,body,headers,authenticate,extra,retryGroup,false,observe)}
      };if(authenticate&&method !in listOf("GET","HEAD"))throw IOException("操作结果未确认，为避免重复执行未自动重试；请刷新目标核对并查看连接诊断",e);throw e
    }
    if(authenticate&&observe)GroupConnections.observed(config,if(response.isSuccessful)"response_received"else"http_${response.code}",android.os.SystemClock.elapsedRealtime()-requestStart)
    // A service restart discards RAM sessions, not group trust. HTTP 401 is an
    // authentication rejection before file dispatch. Retry only replayable
    // bodies once; tus offsets still guard any partially staged PATCH.
    if(response.code==401&&authenticate&&retryGroup&&config.optString("groupId").isNotEmpty()&&body?.isOneShot()!=true&&body?.isDuplex()!=true){response.close();DeviceGroups.invalidate(config);return request(method,endpoint,path,body,headers,authenticate,extra,false,false)}
    if(!response.isSuccessful){val detail=try{JSONObject(String(response.body!!.byteStream().readBytesBounded(16384),Charsets.UTF_8)).optJSONObject("error")?.optString("message")}catch(_:Exception){null};response.close();throw HttpFailure(response.code,"RHFiles：HTTP ${response.code} · "+(detail?:when(response.code){401->"授权已失效，请重新配对";403->"电脑端未授予此权限";409,412->"目标已存在或目录已变化，未覆盖";423->"文件被其他客户端锁定";else->"请求失败"}))};return response
  }
  private fun objectReply(r:Response)=r.use{JSONObject(String(it.body!!.byteStream().readBytesBounded(8*1024*1024),Charsets.UTF_8))}
  private fun optionalBytes(v:JSONObject,key:String):Long?=if(v.has(key)&&!v.isNull(key))v.optLong(key,-1L).takeIf{it>=0L}else null
  private fun entry(v:JSONObject,path:String)=NativeEntry(path,v.getString("name"),v.getBoolean("isDir"),v.getLong("size"),v.getLong("modifiedMs"),revision=v.optString("revision").takeIf{it.isNotEmpty()&&it!="null"},linkRevision=v.optString("linkRevision").takeIf{it.isNotEmpty()&&it!="null"},totalBytes=optionalBytes(v,"totalBytes")?.takeIf{it>0L},freeBytes=optionalBytes(v,"freeBytes"))
    .apply {
      val mount = isDir && !v.optString("path").removePrefix("/").contains('/')
      isVolumeRoot = if (mount) v.opt("isVolumeRoot") as? Boolean else false
      if (isVolumeRoot == true) volumeName = (v.opt("volumeName") as? String)?.take(300)
    }
  fun list(relative:String,parent:String):List<NativeEntry> {
    val result=mutableListOf<NativeEntry>();var revision:String?=null
    do {
      val page=objectReply(request("GET","/api/v1/list","/$relative",extra=buildMap{put("offset",result.size.toString());put("limit","2000");revision?.let{put("revision",it)}}));revision=page.getString("revision")
      val entries=page.getJSONArray("entries");require(page.getInt("total")<=50000){"目录超过五万项，请缩小范围"}
      for(i in 0 until entries.length()){val v=entries.getJSONObject(i);val name=SafeFiles.name(v.getString("name"));require(v.getString("path")=="/${relative.trimEnd('/')}/$name".replace("//","/")){"目录项超出请求范围"};result.add(entry(v,parent.trimEnd('/')+"/"+Uri.encode(name)))}
      require(entries.length()>0||result.size==page.getInt("total")){"目录分页不完整"}
    }while(result.size<page.getInt("total"));return result
  }
  fun stat(relative:String,path:String)=entry(objectReply(request("GET","/api/v1/stat","/$relative")),path)
  fun transferInput(relative:String,options:JSONObject=JSONObject().put("parallelism",2).put("rateMiB",0)):InputStream {
    val policy=DeviceTransferSettings.validate(options)
    val lease=DeviceGroups.fileLease(config)
    val info=objectReply(request("GET","/api/v1/stat","/$relative"))
    val size=info.getLong("size")
    val features=objectReply(request("GET","/api/v1/capabilities")).getJSONArray("features")
    if(size==0L||!info.has("readRevision")||(0 until features.length()).none{features.optString(it)=="versioned-ranges-sha256"}){
      val response=content(relative)
      return object:FilterInputStream(response.body!!.byteStream()){
        override fun read(buffer:ByteArray,offset:Int,length:Int):Int{lease();val n=super.read(buffer,offset,length);lease();return n}
        override fun close(){try{super.close()}finally{response.close()}}
      }
    }
    val revision=info.getString("readRevision")
    val pinned=JSONObject(config.toString())
    return RhFilesRangeInput(size,revision,policy.getInt("parallelism"),(policy.getDouble("rateMiB")*1048576).toLong(),createCall={start,end->
      lease()
      val resolved=GroupConnections.resolve(JSONObject(pinned.toString()))
      val url=resolved.getString("url").toHttpUrl().newBuilder().encodedPath("/api/v1/content").addQueryParameter("path","/$relative").addQueryParameter("revision",revision).build()
      client(resolved).newCall(Request.Builder().url(url).header("Authorization",DeviceGroups.authorization(resolved)).header("Accept-Encoding","identity").header("If-Match","\"$revision\"").header("Range","bytes=$start-$end").build())
    },checkLease=lease,verifyFinal={
      lease();val current=objectReply(request("GET","/api/v1/stat","/$relative"))
      require(current.getString("readRevision")==revision&&current.getLong("size")==size){"源文件版本已变化，未接受混合内容"}
    },diagnostic={code,attempts->
      if(code=="response_interrupted"||code=="read_timeout")GroupConnections.failed(pinned)
      GroupConnections.transferDiagnostic(pinned,code,attempts)
    })
  }
  fun content(relative:String,position:Long=0):Response {
    require(position>=0){"文件偏移无效"}
    // bytes=0- is unsatisfiable for an empty representation. Whole-file reads
    // must work for zero-byte files too; reserve Range for actual seeks.
    return request("GET","/api/v1/content","/$relative",headers=buildMap{
      put("Accept-Encoding","identity");if(position>0)put("Range","bytes=$position-")
    })
  }
  fun thumbnail(relative:String):JSONObject=request("GET","/api/v1/thumbnail","/$relative").use{JSONObject().put("dataUrl","data:image/png;base64,"+Base64.encodeToString(it.body!!.byteStream().readBytesBounded(1024*1024),Base64.NO_WRAP))}
  fun capabilities():JSONObject=objectReply(request("GET","/api/v1/capabilities"))
  private fun mutation(endpoint:String,value:JSONObject,maxRequestBytes:Int=65536,maxResponseBytes:Int=65536):JSONObject {
    val bytes=value.toString().toByteArray();require(bytes.size<=maxRequestBytes){"操作参数过大，请分批处理"}
    val lease=DeviceGroups.fileLease(config)
    val nonce=ByteArray(32).also{SecureRandom().nextBytes(it)}
    val id="${System.currentTimeMillis()}."+Base64.encodeToString(nonce,Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
    val header="X-RHFiles-Operation-Id"
    val initial=try{request("POST",endpoint,body=bytes.toRequestBody(JSON),headers=mapOf(header to id,"X-RHFiles-Link-Operations" to "1"))}catch(e:HttpFailure){throw e}catch(_:IOException){null}
    fun result(response:Response):JSONObject?=response.use{
      lease()
      if(it.code==202){require(it.header(header)==id){"远端任务标识不匹配，未重复操作"};null}
      else {require(it.header(header)==null||it.header(header)==id){"远端任务标识不匹配"};val text=String(it.body!!.byteStream().readBytesBounded(maxResponseBytes),Charsets.UTF_8);if(text.isBlank())JSONObject()else JSONObject(text)}
    }
    if(initial!=null)result(initial)?.let{return it}
    val deadline=System.nanoTime()+TimeUnit.MINUTES.toNanos(15);var failures=0
    repeat(200){
      lease();check(System.nanoTime()<deadline){"远端操作结果未确认；没有重复发送操作，请核对目标及回收站"}
      val start=System.nanoTime()
      val response=try{request("GET","/api/v1/operations/$id",recoverRoute=false,observe=false)}catch(e:HttpFailure){throw IOException("远端操作结果未确认（回执不可用 HTTP ${e.status}）；没有重复发送操作，请核对目标及回收站",e)}catch(e:IOException){if(++failures>=3)throw IOException("远端操作结果未确认；没有重复发送操作，请核对目标及回收站",e);null}
      if(response!=null){require(response.header(header)==id){response.close();"远端任务标识不匹配，未重复操作"};result(response)?.let{return it};failures=0}
      // New hosts wait on completion. Bound polling against older hosts too.
      val elapsed=TimeUnit.NANOSECONDS.toMillis(System.nanoTime()-start)
      if(elapsed<250)Thread.sleep(250-elapsed)
    }
    error("远端操作结果未确认；没有重复发送操作，请核对目标及回收站")
  }
  fun recycleMany(entries:List<Pair<String,String?>>):JSONObject {
    require(entries.isNotEmpty()&&entries.size<=32){"每批最多 32 项"}
    val cap=capabilities();require(cap.optBoolean("recycleBin")&&cap.getJSONObject("permissions").optBoolean("delete")){"目标电脑不支持回收站或未授予删除权限，文件已保留"}
    val features=cap.optJSONArray("features")?:org.json.JSONArray()
    if((0 until features.length()).any{features.optString(it)=="batch-recycle"})return mutation("/api/v1/recycle-batch-checked",JSONObject().put("entries",org.json.JSONArray(entries.map{(path,revision)->JSONObject().put("path","/$path").put("revision",revision?:JSONObject.NULL)})))
    val recycled=org.json.JSONArray();val errors=org.json.JSONArray()
    for((path,selected)in entries){
      try{val info=if(selected==null)objectReply(request("GET","/api/v1/stat","/$path"))else null;val revision=selected?:info!!.optString("linkRevision").takeIf{it.isNotEmpty()&&it!="null"}?:info!!.getString("revision");val reply=mutation("/api/v1/recycle-checked",JSONObject().put("path","/$path").put("revision",revision));recycled.put(JSONObject().put("path","/$path").put("receipt",reply.getString("receipt")))}
      catch(e:Exception){errors.put(JSONObject().put("path","/$path").put("message",e.message?:"移入回收站失败"));break}
    }
    return JSONObject().put("recycled",recycled).put("errors",errors)
  }
  fun recycleBinList():JSONObject=request("GET","/api/v1/recycle-bin/list").use{
    JSONObject(String(it.body!!.byteStream().readBytesBounded(16*1024*1024),Charsets.UTF_8))
  }
  fun recycleBinRestore(ids:List<String>,policy:String):JSONObject {
    require(ids.isNotEmpty()&&ids.size<=50000){"请选择 1–50000 个回收站项目"}
    require(policy in listOf("skip","keepBoth")){"回收站恢复策略无效"}
    return mutation("/api/v1/recycle-bin/restore",JSONObject().put("ids",org.json.JSONArray(ids)).put("policy",policy),2*1024*1024,8*1024*1024)
  }
  fun recycleBinPrepareDelete(ids:List<String>):JSONObject {
    require(ids.isNotEmpty()&&ids.size<=50000){"请选择 1–50000 个回收站项目"}
    val bytes=JSONObject().put("ids",org.json.JSONArray(ids)).toString().toByteArray()
    require(bytes.size<=2*1024*1024){"选择项目过多，请分批清理"}
    return objectReply(request("POST","/api/v1/recycle-bin/prepare-delete",body=bytes.toRequestBody(JSON),headers=mapOf("X-RHFiles-Link-Operations" to "1")))
  }
  fun recycleBinDelete(planId:String,confirmed:Boolean):JSONObject {
    require(confirmed){"永久删除回收站项目需要明确确认"}
    require(planId.isNotBlank()&&planId.length<=128){"清理计划标识无效"}
    return mutation("/api/v1/recycle-bin/delete",JSONObject().put("planId",planId).put("confirmed",true),65536,8*1024*1024)
  }
  fun recycleBinDiscardPlan(planId:String) {
    if(planId.isBlank()||planId.length>128)return
    request("POST","/api/v1/recycle-bin/discard-plan",body=JSONObject().put("planId",planId).toString().toByteArray().toRequestBody(JSON),headers=mapOf("X-RHFiles-Link-Operations" to "1")).close()
  }
  fun mutate(action:String,relative:String,destination:String?=null){require(action in listOf("mkdir","rename","delete"));val v=JSONObject().put("path","/$relative");if(destination!=null)v.put("destination","/$destination");mutation("/api/v1/$action",v)}
  fun renameChecked(relative:String,destination:String,revision:String) {
    mutation("/api/v1/rename-checked",JSONObject().put("path","/$relative").put("destination","/$destination").put("revision",revision))
  }
  /** Retain one bounded chunk until HEAD confirms its offset. Never replay a
   * non-idempotent whole-file PUT after a transport failure. */
  fun upload(relative:String,input:InputStream,length:Long,progress:(Int)->Unit) {
    require(length>=0){"来源长度未知，请先另存到本机后上传"}
    val lease=DeviceGroups.fileLease(config);lease()
    val creation=request("POST","/api/v1/uploads",body=byteArrayOf().toRequestBody(),headers=mapOf("Tus-Resumable" to "1.0.0","X-RHFiles-Link-Operations" to "1","Upload-Length" to length.toString(),"Upload-Metadata" to "path "+Base64.encodeToString("/$relative".toByteArray(Charsets.UTF_8),Base64.NO_WRAP)))
    val location=creation.use{it.header("Location")?:error("缺少上传任务地址")};require(location.matches(Regex("/api/v1/uploads/[A-Za-z0-9_-]{43}"))){"上传地址无效"}
    var offset=0L
    try {
      val buffer=ByteArray(minOf(length,8L*1024*1024).toInt().coerceAtLeast(1))
      while(offset<length) {
        lease()
        val count=minOf(buffer.size.toLong(),length-offset).toInt();var read=0
        while(read<count){val n=input.read(buffer,read,count-read);if(n<0)throw EOFException("来源提前结束，未发布到电脑");check(n>0){"来源读取没有进展"};read+=n}
        val base=offset;var confirmed=offset;var retries=0
        while(confirmed<base+count){
          lease()
          try {
            val from=(confirmed-base).toInt();val response=request("PATCH",location,body=buffer.copyOfRange(from,count).toRequestBody("application/offset+octet-stream".toMediaType()),headers=mapOf("Tus-Resumable" to "1.0.0","Upload-Offset" to confirmed.toString()))
            confirmed=response.use{it.header("Upload-Offset")?.toLongOrNull()?:error("缺少上传进度")};require(confirmed==base+count){"上传进度异常"}
          }catch(e:IOException){
            if(Thread.currentThread().isInterrupted||e is HttpFailure&&e.status!=409||++retries>2)throw e
            val response=request("HEAD",location,headers=mapOf("Tus-Resumable" to "1.0.0"));confirmed=response.use{it.header("Upload-Offset")?.toLongOrNull()?:throw IOException("无法恢复上传偏移")};require(confirmed in base..base+count){"上传偏移超出本次数据范围"}
          }
        }
        lease();offset=confirmed;progress(count)
      }
      require(input.read()==-1){"来源长度发生变化，请检查目标副本"}
      try{lease();request("DELETE",location,headers=mapOf("Tus-Resumable" to "1.0.0")).close()}catch(_:Exception){}
    }catch(e:Exception){try{lease();request("DELETE",location,headers=mapOf("Tus-Resumable" to "1.0.0")).close()}catch(_:Exception){};throw e}
  }
}
