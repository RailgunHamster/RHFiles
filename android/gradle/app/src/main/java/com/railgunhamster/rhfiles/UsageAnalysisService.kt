package com.railgunhamster.rhfiles

import android.app.Service
import android.content.Intent
import android.os.IBinder
import org.json.JSONObject

/** Thin foreground Service shell; execution logic loads from `storage-analysis` DEX. */
class UsageAnalysisService : Service() {
    private val delegate: UsageAnalysisServiceContract by lazy {
        CordisProxyLoader.createServiceDelegate(
            this,
            "storage-analysis",
            UsageAnalysisServiceDelegate::class.java,
            UsageAnalysisServiceContract::class.java,
        )
    }

    override fun onBind(intent: Intent?): IBinder? = delegate.onBind(intent)

    override fun onCreate() {
        super.onCreate()
        delegate.onCreate(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int =
        delegate.onStartCommand(intent, flags, startId)

    internal fun progress(status: JSONObject) = delegate.progress(status)

    internal fun finishIfIdle() = delegate.finishIfIdle()

    override fun onTimeout(startId: Int, fgsType: Int) = delegate.onTimeout(startId, fgsType)

    override fun onDestroy() {
        delegate.onDestroy()
        super.onDestroy()
    }
}
