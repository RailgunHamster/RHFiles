package com.railgunhamster.rhfiles

import android.app.Service
import android.content.Intent
import android.os.IBinder

/** A separate, bounded download notification; implementation loads from `updates` DEX. */
class AppUpdateService : Service() {
    private val delegate: AppUpdateServiceContract by lazy {
        CordisProxyLoader.createServiceDelegate(
            this,
            "updates",
            AppUpdateServiceDelegate::class.java,
            AppUpdateServiceContract::class.java,
        )
    }

    override fun onBind(intent: Intent?): IBinder? = delegate.onBind(intent)

    override fun onCreate() {
        super.onCreate()
        delegate.onCreate(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int =
        delegate.onStartCommand(intent, flags, startId)

    fun progress(text: String) = delegate.progress(text)

    fun done() = delegate.done()

    override fun onTimeout(startId: Int, fgsType: Int) = delegate.onTimeout(startId, fgsType)

    override fun onDestroy() {
        delegate.onDestroy()
        super.onDestroy()
    }
}
