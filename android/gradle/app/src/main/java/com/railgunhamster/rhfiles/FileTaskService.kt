package com.railgunhamster.rhfiles

import android.app.Service
import android.content.Intent
import android.os.IBinder

/** Thin foreground Service shell; execution logic loads from `tasks` DEX. */
class FileTaskService : Service() {
    private val delegate: FileTaskServiceContract by lazy {
        CordisProxyLoader.createServiceDelegate(
            this,
            "tasks",
            FileTaskServiceDelegate::class.java,
            FileTaskServiceContract::class.java,
        )
    }

    override fun onBind(intent: Intent?): IBinder? = delegate.onBind(intent)

    override fun onCreate() {
        super.onCreate()
        delegate.onCreate(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int =
        delegate.onStartCommand(intent, flags, startId)

    fun update(text: String) = delegate.update(text)

    fun finishIfIdle() = delegate.finishIfIdle()

    override fun onTimeout(startId: Int, fgsType: Int) = delegate.onTimeout(startId, fgsType)

    override fun onDestroy() {
        delegate.onDestroy()
        super.onDestroy()
    }
}
