package com.railgunhamster.rhfiles

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.*

internal class CordisNearby : ManagedFeature {
  override fun MainActivity.register(m: FeatureModules.Module) {
    m.action("nearby.keepAlive") { _, args ->
      onUi{
      val intent=Intent(this,NearbyService::class.java)
      if(args.optBoolean("enabled")){
        if(Build.VERSION.SDK_INT>=33&&checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED)requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS),11)
        androidx.core.content.ContextCompat.startForegroundService(this,intent)
      }else stopService(intent)
      true
    }
    }
  }
}
