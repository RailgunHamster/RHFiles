package com.railgunhamster.rhfiles

import android.app.Service
import android.content.Intent
import android.os.IBinder

/** Thin foreground Service shell; execution logic loads from `device-groups` DEX. */
class DeviceFileService : Service() {
    private val delegate by lazy {
        CordisProxyLoader.createServiceDelegate(
            this,
            "device-groups",
            DeviceFileServiceDelegate::class.java,
        )
    }

    override fun onBind(intent: Intent?): IBinder? = delegate.onBind(intent)

    override fun onCreate() {
        super.onCreate()
        delegate.onCreate(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int =
        delegate.onStartCommand(intent, flags, startId)

    override fun onDestroy() {
        delegate.onDestroy()
        super.onDestroy()
    }
}
