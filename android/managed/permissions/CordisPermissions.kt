package com.railgunhamster.rhfiles

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.*
import android.provider.Settings

internal class CordisPermissions : ManagedFeature {
  override fun MainActivity.register(m: FeatureModules.Module) {
    m.action("permission") { _, _ ->
      if(Build.VERSION.SDK_INT>=30) Environment.isExternalStorageManager() else checkSelfPermission(Manifest.permission.READ_EXTERNAL_STORAGE)==PackageManager.PERMISSION_GRANTED
    }
    m.action("settings") { _, _ ->
      if(Build.VERSION.SDK_INT<30)requestPermissions(arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE,Manifest.permission.WRITE_EXTERNAL_STORAGE),10)
      else try{startActivity(Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,Uri.parse("package:$packageName")))}catch(_:android.content.ActivityNotFoundException){startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,Uri.parse("package:$packageName")))}
      true
    }
    m.action("usage.settings") { _, _ ->
      startActivity(Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS));true
    }
  }
}
