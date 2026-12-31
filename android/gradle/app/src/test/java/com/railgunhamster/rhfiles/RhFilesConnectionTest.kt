package com.railgunhamster.rhfiles

import org.junit.Test
import org.junit.Assert.*
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.json.JSONObject
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.MockResponse
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

@RunWith(RobolectricTestRunner::class)@Config(manifest=Config.NONE,sdk=[28])
class RhFilesConnectionTest {
  @Test fun batchRecycleUsesOneWriteAndOwnerBoundReceiptWithoutWalkingChildren(){GroupConnectionsTest().fixture{f->
    val writes=java.util.concurrent.atomic.AtomicInteger();val reads=java.util.concurrent.atomic.AtomicInteger();var operation=""
    f.onRequest={request->when(request.requestUrl!!.encodedPath){
      "/api/v1/capabilities"->MockResponse().setBody("{\"recycleBin\":true,\"permissions\":{\"delete\":true},\"features\":[\"batch-recycle\"]}")
      "/api/v1/recycle-batch-checked"->{writes.incrementAndGet();operation=request.getHeader("X-RHFiles-Operation-Id")!!;val body=JSONObject(request.body.readUtf8());assertEquals(2,body.getJSONArray("entries").length());assertEquals("selected-revision",body.getJSONArray("entries").getJSONObject(0).getString("revision"));MockResponse().setResponseCode(202).addHeader("X-RHFiles-Operation-Id",operation).setBody("{}")}
      "/api/v1/operations/$operation"->{reads.incrementAndGet();MockResponse().addHeader("X-RHFiles-Operation-Id",operation).setBody("{\"recycled\":[{\"path\":\"/Files/folder\",\"receipt\":\"${"r".repeat(43)}\"},{\"path\":\"/Files/video.mp4\",\"receipt\":\"${"s".repeat(43)}\"}],\"errors\":[]}")}
      "/api/v1/list","/api/v1/stat","/api/v1/delete"->throw AssertionError("Recursive/permanent deletion must not be used")
      else->null
    }}
    val result=RhFilesConnection(f.config()).recycleMany(listOf("Files/folder" to "selected-revision","Files/video.mp4" to null))
    assertEquals(2,result.getJSONArray("recycled").length());assertEquals(1,writes.get());assertEquals(1,reads.get())
  }}
  @Test fun ambiguousBatchFailureQueriesOnlyTheReceiptAndNeverResubmits(){GroupConnectionsTest().fixture{f->
    val writes=java.util.concurrent.atomic.AtomicInteger()
    f.onRequest={request->when{
      request.requestUrl!!.encodedPath=="/api/v1/capabilities"->MockResponse().setBody("{\"recycleBin\":true,\"permissions\":{\"delete\":true},\"features\":[\"batch-recycle\"]}")
      request.requestUrl!!.encodedPath=="/api/v1/recycle-batch-checked"->{writes.incrementAndGet();MockResponse().setSocketPolicy(okhttp3.mockwebserver.SocketPolicy.DISCONNECT_AFTER_REQUEST)}
      request.requestUrl!!.encodedPath.startsWith("/api/v1/operations/")->MockResponse().setResponseCode(404)
      else->null
    }}
    try{RhFilesConnection(f.config()).recycleMany(listOf("Files/one" to null));fail("Unknown result accepted")}catch(e:java.io.IOException){assertTrue(e.message!!.contains("没有重复发送"))}
    assertEquals(1,writes.get())
  }}
  @Test fun ordinaryRemoteRecycleTaskSkipsBothRecursiveMeasurementAndErase(){GroupConnectionsTest().fixture{f->
    val writes=java.util.concurrent.atomic.AtomicInteger()
    f.onRequest={request->when(request.requestUrl!!.encodedPath){
      "/api/v1/capabilities"->MockResponse().setBody("{\"recycleBin\":true,\"permissions\":{\"delete\":true},\"features\":[\"batch-recycle\"]}")
      "/api/v1/recycle-batch-checked"->{writes.incrementAndGet();MockResponse().setBody("{\"recycled\":[{\"path\":\"/Files/large-folder\",\"receipt\":\"${"r".repeat(43)}\"}],\"errors\":[]}")}
      "/api/v1/list","/api/v1/stat","/api/v1/delete"->throw AssertionError("Task must not enumerate descendants")
      else->null
    }}
    val context=org.robolectric.RuntimeEnvironment.getApplication();val remote=RemoteStorage(context,profileLookup={f.config()});val storage=NativeStorage(context){remote}
    val path="remote://qa/Files/large-folder";val args=JSONObject().put("sources",org.json.JSONArray(listOf(path))).put("permanent",false)
    val job=FileTasks.Job(java.util.UUID.randomUUID().toString(),"delete",args)
    FileTasks.execute(context,job,storage)
    assertTrue(job.failures.toString(),job.failures.isEmpty());assertEquals(listOf(path),job.completed);assertEquals(1L,job.files);assertEquals(1L,job.done);assertEquals(1,writes.get())
  }}
  @Test fun permanentDeleteIsRejectedOnRhFilesWithoutWalkingChildren(){GroupConnectionsTest().fixture{f->
    f.onRequest={request->when(request.requestUrl!!.encodedPath){
      "/api/v1/list","/api/v1/stat","/api/v1/delete","/api/v1/recycle-batch-checked"->throw AssertionError("Direct permanent delete must be rejected locally without network traversal")
      else->null
    }}
    val context=org.robolectric.RuntimeEnvironment.getApplication();val remote=RemoteStorage(context,profileLookup={f.config()});val storage=NativeStorage(context){remote}
    val path="remote://qa/Files/large-folder";val args=JSONObject().put("sources",org.json.JSONArray(listOf(path))).put("permanent",true)
    val job=FileTasks.Job(java.util.UUID.randomUUID().toString(),"delete",args)
    try{FileTasks.execute(context,job,storage);fail("Permanent delete must be rejected for RHFiles")}catch(e:IllegalArgumentException){assertTrue(e.message!!.contains("回收站"))}
  }}
  @Test fun remoteRecycleBinListsRestoresAndDeletesWithTwoStepPlan(){GroupConnectionsTest().fixture{f->
    val id="0123456789abcdef"
    f.onRequest={request->when(request.requestUrl!!.encodedPath){
      "/api/v1/recycle-bin/list"->MockResponse().setBody("""{"items":[{"id":"$id","name":"demo.txt","originalPath":"/Files/demo.txt","originalFolder":"/Files","isDirectory":false,"size":4,"deletedAt":100,"itemType":"TXT"}],"total":1,"truncated":false}""")
      "/api/v1/recycle-bin/restore"->MockResponse().setBody("""{"completed":[{"id":"$id","name":"demo.txt","destination":"/Files/demo.txt"}],"skipped":[],"failed":[],"cancelled":false}""")
      "/api/v1/recycle-bin/prepare-delete"->MockResponse().setBody("""{"planId":"plan-token-123","count":1,"names":["demo.txt"]}""")
      "/api/v1/recycle-bin/delete"->MockResponse().setBody("""{"completed":[{"id":"$id","name":"demo.txt","destination":null}],"skipped":[],"failed":[],"cancelled":false}""")
      else->null
    }}
    val conn=RhFilesConnection(f.config())
    assertEquals(1,conn.recycleBinList().getInt("total"))
    assertEquals(1,conn.recycleBinRestore(listOf(id),"skip").getJSONArray("completed").length())
    val plan=conn.recycleBinPrepareDelete(listOf(id))
    assertEquals("plan-token-123",plan.getString("planId"))
    assertEquals(1,conn.recycleBinDelete("plan-token-123",true).getJSONArray("completed").length())
  }}
  private var baseline=0
  private fun https(block:(MockWebServer,JSONObject)->Unit){
    GroupConnectionsTest().fixture{f->
      val c=f.config();RhFilesConnection(c).stat("Files/file.txt","remote://test/Files/file.txt")
      baseline=f.server.requestCount;repeat(baseline){f.server.takeRequest(5,TimeUnit.SECONDS)}
      f.server.dispatcher=okhttp3.mockwebserver.QueueDispatcher()
      block(f.server,c)
    }
  }
  @Test fun groupPinnedSelfSignedCertificateAndUnicodeListingUseNativeApi(){https{server,c->
    val item=JSONObject().put("name","中文 a.txt").put("path","/Files/中文 a.txt").put("isDir",false).put("size",3).put("modifiedMs",1)
    server.enqueue(MockResponse().setBody(JSONObject().put("revision","r1").put("total",1).put("entries",org.json.JSONArray().put(item)).toString()))
    val entries=RhFilesConnection(c).list("Files","remote://test/Files");assertEquals("中文 a.txt",entries.single().name);assertTrue(entries.single().path.contains("%E4%B8%AD"))
    assertNull(entries.single().totalBytes);assertNull(entries.single().freeBytes)
    val request=server.takeRequest(5,TimeUnit.SECONDS)!!;assertTrue(request.path!!.startsWith("/api/v1/list?"));assertTrue(request.getHeader("Authorization")!!.startsWith("Basic "));assertFalse(request.path!!.contains("private-secret"))
  }}
  @Test fun volumeShareListingAndStatPreserveTotalAndFreeBytes(){https{server,c->
    val cDrive=JSONObject().put("name","C").put("path","/C").put("isDir",true).put("size",0).put("modifiedMs",1).put("totalBytes",512000000000L).put("freeBytes",128000000000L)
    cDrive.put("isVolumeRoot",true).put("volumeName","System (C:)")
    val folder=JSONObject().put("name","Docs").put("path","/Docs").put("isDir",true).put("size",0).put("modifiedMs",1).put("isVolumeRoot",false)
    server.enqueue(MockResponse().setBody(JSONObject().put("revision","r2").put("total",2).put("entries",org.json.JSONArray().put(cDrive).put(folder)).toString()))
    val listed=RhFilesConnection(c).list("","remote://test/")
    assertEquals(2,listed.size)
    assertEquals(512000000000L,listed[0].totalBytes);assertEquals(128000000000L,listed[0].freeBytes)
    val json=listed[0].json();assertEquals(512000000000L,json.getLong("totalBytes"));assertEquals(128000000000L,json.getLong("freeBytes"))
    assertEquals("System (C:)",json.getString("volumeName"));assertTrue(json.getBoolean("isVolumeRoot"))
    assertFalse(listed[1].json().getBoolean("isVolumeRoot"))
    assertNull(listed[1].totalBytes);assertNull(listed[1].freeBytes)
    assertFalse(listed[1].json().has("totalBytes"));assertFalse(listed[1].json().has("freeBytes"))
    server.enqueue(MockResponse().setBody(cDrive.toString()))
    val st=RhFilesConnection(c).stat("C","remote://test/C")
    assertEquals(512000000000L,st.totalBytes);assertEquals(128000000000L,st.freeBytes)
  }}
  @Test fun wrongCertificateIsRejectedBeforeHttpCredentialsAreSent(){https{server,c->
    c.put("fingerprint","0".repeat(64));server.enqueue(MockResponse().setBody("should not read"))
    try{RhFilesConnection(c).stat("Files","remote://test/Files");fail("Wrong certificate accepted")}catch(e:GroupIdentityFailure){assertEquals(baseline,server.requestCount)}
  }}
  @Test fun independentProfilesCannotSendStoredPasswords(){
    MockWebServer().use{server->server.start();val c=JSONObject().put("url","https://127.0.0.1:"+server.port).put("fingerprint","0".repeat(64)).put("username","old-phone").put("password","old-private-secret")
      try{RhFilesConnection(c).stat("Files/file.txt","remote://old/Files/file.txt");fail("Independent profile accepted")}catch(e:IllegalArgumentException){assertTrue(e.message!!.contains("设备组"))}
      assertEquals(0,server.requestCount)
    }
  }
  @Test fun uploadUsesTusAndRecoversAnOffsetConflictWithoutWholeFilePut(){https{server,c->
    val target="/api/v1/uploads/"+"x".repeat(43)
    server.enqueue(MockResponse().setResponseCode(201).addHeader("Location",target))
    server.enqueue(MockResponse().setResponseCode(409))
    server.enqueue(MockResponse().setResponseCode(200).addHeader("Upload-Offset","2"))
    server.enqueue(MockResponse().setResponseCode(204).addHeader("Upload-Offset","5"))
    server.enqueue(MockResponse().setResponseCode(204))
    var progress=0;RhFilesConnection(c).upload("Files/new.txt","hello".byteInputStream(),5){progress+=it};assertEquals(5,progress)
    val requests=(0..4).map{server.takeRequest(5,TimeUnit.SECONDS)!!};assertEquals(listOf("POST","PATCH","HEAD","PATCH","DELETE"),requests.map{it.method});assertEquals("2",requests[3].getHeader("Upload-Offset"));assertEquals("llo",requests[3].body.readUtf8())
  }}
  @Test fun redirectsNeverLeakDeviceAuthorization(){https{server,c->
    server.enqueue(MockResponse().setResponseCode(302).addHeader("Location","https://example.com/steal"))
    try{RhFilesConnection(c).stat("Files","remote://test/Files");fail("Redirect followed")}catch(e:RhFilesConnection.HttpFailure){assertEquals(302,e.status);assertEquals(baseline+1,server.requestCount)}
  }}
  @Test fun emptyFilesAreReadWithoutAnUnsatisfiableRange(){https{server,c->
    server.dispatcher=object:okhttp3.mockwebserver.Dispatcher(){
      override fun dispatch(request:okhttp3.mockwebserver.RecordedRequest)=
        if(request.getHeader("Range")!=null)MockResponse().setResponseCode(416)
        else MockResponse().setBody("")
    }
    RhFilesConnection(c).content("Files/empty.txt").use{response->
      assertEquals(200,response.code);assertEquals(0L,response.body!!.contentLength());assertEquals(-1,response.body!!.byteStream().read())
    }
    assertNull(server.takeRequest(5,TimeUnit.SECONDS)!!.getHeader("Range"))
  }}
  @Test fun wholeFileReadsDoNotRequireRangeSupport(){https{server,c->
    server.enqueue(MockResponse().setBody("whole file"))
    RhFilesConnection(c).content("Files/full.txt").use{assertEquals("whole file",it.body!!.string())}
    val request=server.takeRequest(5,TimeUnit.SECONDS)!!
    assertNull(request.getHeader("Range"));assertEquals("identity",request.getHeader("Accept-Encoding"))
  }}
  @Test fun positiveOffsetsStillRequestPartialContentAndNegativeOffsetsNeverReachTheNetwork(){https{server,c->
    server.enqueue(MockResponse().setResponseCode(206).addHeader("Content-Range","bytes 2-4/5").setBody("llo"))
    RhFilesConnection(c).content("Files/full.txt",2).use{assertEquals(206,it.code);assertEquals("llo",it.body!!.string())}
    assertEquals("bytes=2-",server.takeRequest(5,TimeUnit.SECONDS)!!.getHeader("Range"))
    server.enqueue(MockResponse().setBody("must not be requested"))
    try{RhFilesConnection(c).content("Files/full.txt",-1);fail("Negative offset accepted")}catch(_:IllegalArgumentException){}
    assertEquals(baseline+1,server.requestCount)
  }}
  @Test fun invalidEndpointsAreRejected(){
    for(url in listOf("http://localhost:39128/","https://user:pass@localhost/","https://localhost/dav/","https://localhost/?secret=1","https://8.8.8.8/","https://example.com/","https://100.128.0.1/")){
      try{RhFilesConnection.valid(JSONObject().put("url",url).put("fingerprint","0".repeat(64)));fail(url)}catch(_:IllegalArgumentException){}
    }
  }
  @Test fun sharedRootsRejectDestructiveOperationsWithoutNetworkAccess(){
    val store=RemoteStorage(org.robolectric.RuntimeEnvironment.getApplication(),profileLookup={JSONObject().put("type","rhfiles").put("name","QA").put("url","https://127.0.0.1:1/").put("fingerprint","0".repeat(64)).put("groupId","a".repeat(64)).put("groupPeerId","b".repeat(64))})
    assertTrue(store.isRhFilesRoot("remote://qa/Files/"));assertFalse(store.isRhFilesRoot("remote://qa/Files/child"))
    for(path in listOf("remote://qa/","remote://qa/Files")){
      try{store.delete(path);fail("Shared root deleted")}catch(e:IllegalArgumentException){assertTrue(e.message!!.contains("共享入口"))}
      try{store.rename(path,"new");fail("Shared root renamed")}catch(e:IllegalArgumentException){assertTrue(e.message!!.contains("共享入口"))}
    }
  }
}
