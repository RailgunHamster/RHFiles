package com.railgunhamster.rhfiles

import android.content.Intent
import android.os.*

internal class CordisScanner : ManagedFeature {
  override fun MainActivity.register(m: FeatureModules.Module) {
    m.action("qr.inspect") { _, args ->
      QrContents.describe(args.getString("uri"))
    }
    m.deferred("groups.scan","qr.scan") { _, _, reply ->
      require(scanResult==null){"扫码窗口已打开"}
      scanResult=reply
      try { startActivityForResult(Intent(this,QrScanActivity::class.java),103) } catch(e:Exception) { scanResult=null; throw e }
    }
  }
}
