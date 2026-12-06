package com.railgunhamster.rhfiles

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.os.PowerManager
import androidx.annotation.Keep
import androidx.core.app.NotificationCompat
import org.json.JSONObject
import java.util.UUID

@Keep
internal class RhVideoDownloadServiceDelegate : RhVideoDownloadServiceContract {
    private lateinit var host: RhVideoDownloadService
    private val downloads by lazy { RhVideoDownloads.get(host) }
    private val serviceId = UUID.randomUUID().toString()
    private var wake: PowerManager.WakeLock? = null

    override fun onCreate(host: Service) {
        val service = host as RhVideoDownloadService
        this.host = service
        service.getSystemService(NotificationManager::class.java)
            .createNotificationChannel(NotificationChannel("rhvideo-downloads", "媒体库 ZIP 下载", NotificationManager.IMPORTANCE_LOW))
        service.startForeground(604, notification(null))
        downloads.service = service
        wake = (service.getSystemService(Service.POWER_SERVICE) as PowerManager)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "RHFiles:rhvideo-downloads")
            .apply { acquire(6 * 60 * 60 * 1000L) }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        downloads.runQueued(serviceId)
        finishIfIdle()
        return Service.START_NOT_STICKY
    }

    private fun notification(task: JSONObject?): Notification {
        val open = PendingIntent.getActivity(
            host,
            604,
            Intent(host, RhVideoActivity::class.java).putExtra("rhvideoExportPanel", true).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val total = task?.optLong("total") ?: 0
        val bytes = task?.optLong("bytes") ?: 0
        val percent = if (total > 0) (bytes * 100 / total).toInt().coerceIn(0, 99) else 0
        return NotificationCompat.Builder(host, "rhvideo-downloads")
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle("RHFiles · 喜爱文件下载")
            .setContentText(task?.optString("name") ?: "正在准备 ZIP 下载…")
            .setSubText(if (task == null) "点击查看下载进度" else "$percent% · $bytes / $total B")
            .setProgress(100, percent, total <= 0)
            .setContentIntent(open)
            .setOnlyAlertOnce(true)
            .setOngoing(true)
            .build()
    }

    override fun update(task: JSONObject) {
        host.getSystemService(NotificationManager::class.java).notify(604, notification(task))
    }

    override fun finishIfIdle() {
        if (!downloads.hasActive()) {
            host.stopForeground(Service.STOP_FOREGROUND_REMOVE)
            host.stopSelf()
        }
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        downloads.abortAll("系统限制后台下载时间，任务停止；未自动重试", serviceId)
        host.stopForeground(Service.STOP_FOREGROUND_REMOVE)
        host.stopSelf()
    }

    override fun onDestroy() {
        downloads.abortAll("下载服务已停止，任务未自动重试", serviceId)
        if (downloads.service === host) downloads.service = null
        if (wake?.isHeld == true) wake?.release()
    }
}
