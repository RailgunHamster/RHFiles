package com.railgunhamster.rhfiles

import android.content.Intent
import android.os.*

internal class CordisFileServer : ManagedFeature {
  override fun MainActivity.register(m: FeatureModules.Module) {
    m.action("fileServer.state") { _, _ ->
      fileServerState()
    }
    m.action("fileServer.validateShare") { _, args ->
      DeviceFileServer.validateShare(storage,args)
    }
    m.action("fileServer.startOnLaunch") { _, args ->
      startFileServerOnLaunch(args)
    }
    m.action("fileServer.start","fileServer.stop") { command, args ->
      synchronized(fileServerLaunchLock){
      fileServerLaunchHandled=true
      fileServerLaunchError=null
      if(command=="fileServer.start")DeviceFileServer.start(this,args)else DeviceFileServer.stop(this)
    }
    }
    m.action("fileServer.setRecycleBinAccess") { _, args ->
      DeviceFileServer.setRecycleBinAccess(this,args.optBoolean("enabled",true)).put("autoStartError",fileServerLaunchError?:org.json.JSONObject.NULL)
    }
    m.action("fileServer.requested") { _, _ ->
      onUi{val requested=intent?.action=="com.railgunhamster.rhfiles.FILE_SERVER";if(requested)intent.action=Intent.ACTION_MAIN;requested}
    }
  }
}
