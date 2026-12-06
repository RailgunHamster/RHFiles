package com.railgunhamster.rhfiles

import android.app.Service
import android.content.Intent
import android.os.IBinder
import org.json.JSONObject

/** Thin foreground Service shell; download execution loads from `rhvideo` DEX. */
class RhVideoDownloadService : Service() {
    private val delegate: RhVideoDownloadServiceContract by lazy {
        CordisProxyLoader.createServiceDelegate(
            this,
            "rhvideo",
            RhVideoDownloadServiceDelegate::class.java,
            RhVideoDownloadServiceContract::class.java,
        )
    }

    override fun onBind(intent: Intent?): IBinder? = delegate.onBind(intent)

    override fun onCreate() {
        super.onCreate()
        delegate.onCreate(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int =
        delegate.onStartCommand(intent, flags, startId)

    fun update(task: JSONObject) = delegate.update(task)

    fun finishIfIdle() = delegate.finishIfIdle()

    override fun onTimeout(startId: Int, fgsType: Int) = delegate.onTimeout(startId, fgsType)

    override fun onDestroy() {
        delegate.onDestroy()
        super.onDestroy()
    }
}
