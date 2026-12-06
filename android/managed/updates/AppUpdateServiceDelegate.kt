package com.railgunhamster.rhfiles

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.os.Build
import androidx.annotation.Keep
import androidx.core.app.NotificationCompat

@Keep
internal class AppUpdateServiceDelegate : AppUpdateServiceContract {
    private lateinit var host: AppUpdateService

    override fun onCreate(host: Service) {
        val service = host as AppUpdateService
        this.host = service
        if (Build.VERSION.SDK_INT >= 26) {
            service.getSystemService(NotificationManager::class.java)
                .createNotificationChannel(NotificationChannel("app-updates", "应用更新", NotificationManager.IMPORTANCE_LOW))
        }
        service.startForeground(43, notification("正在下载 RHFiles 更新…"))
        AppUpdates.get(service).service = service
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == "cancel") AppUpdates.get(host).cancel() else AppUpdates.get(host).runDownload()
        return Service.START_NOT_STICKY
    }

    private fun notification(text: String): Notification {
        val open = PendingIntent.getActivity(host, 2, Intent(host, MainActivity::class.java), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val cancel = PendingIntent.getService(host, 3, Intent(host, AppUpdateService::class.java).setAction("cancel"), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        return NotificationCompat.Builder(host, "app-updates")
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle("RHFiles 应用更新")
            .setContentText(text)
            .setContentIntent(open)
            .setOnlyAlertOnce(true)
            .setOngoing(true)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "取消下载", cancel)
            .build()
    }

    override fun progress(text: String) {
        host.getSystemService(NotificationManager::class.java).notify(43, notification(text))
    }

    override fun done() {
        host.stopForeground(Service.STOP_FOREGROUND_REMOVE)
        host.stopSelf()
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        AppUpdates.get(host).cancel()
        done()
    }

    override fun onDestroy() {
        if (AppUpdates.get(host).service === host) AppUpdates.get(host).service = null
    }
}
