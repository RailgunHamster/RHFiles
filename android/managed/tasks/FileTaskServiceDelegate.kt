package com.railgunhamster.rhfiles

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.os.Build
import android.os.PowerManager
import androidx.annotation.Keep
import androidx.core.app.NotificationCompat

@Keep
internal class FileTaskServiceDelegate : FileTaskServiceContract {
    private lateinit var host: FileTaskService
    private var wake: PowerManager.WakeLock? = null
    private var ownedFtp: org.apache.ftpserver.FtpServer? = null

    override fun onCreate(host: Service) {
        val service = host as FileTaskService
        this.host = service
        if (Build.VERSION.SDK_INT >= 26) {
            service.getSystemService(NotificationManager::class.java)
                .createNotificationChannel(NotificationChannel("file-tasks", "文件任务", NotificationManager.IMPORTANCE_LOW))
        }
        service.startForeground(42, notification("准备文件任务…"))
        wake = (service.getSystemService(Service.POWER_SERVICE) as PowerManager)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "RHFiles:file-tasks")
            .apply { acquire(6 * 60 * 60 * 1000L) }
        FileTasks.service = service
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        ownedFtp = FtpAccess.instanceToken
        if (intent?.action == "cancel") FileTasks.cancelAll()
        if (intent?.action == "stop-ftp") FtpAccess.stopAsync(ownedFtp)
        FileTasks.runQueued(host)
        finishIfIdle()
        return Service.START_NOT_STICKY
    }

    private fun notification(text: String): Notification {
        val open = PendingIntent.getActivity(host, 0, Intent(host, MainActivity::class.java), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val ftpOnly = FtpAccess.running && !FileTasks.hasActive()
        val cancel = PendingIntent.getService(host, 1, Intent(host, FileTaskService::class.java).setAction(if (ftpOnly) "stop-ftp" else "cancel"), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        return NotificationCompat.Builder(host, "file-tasks").setSmallIcon(android.R.drawable.stat_sys_upload)
            .setContentTitle("RHFiles 文件任务").setContentText(text).setContentIntent(open).setOnlyAlertOnce(true)
            .setOngoing(true).addAction(android.R.drawable.ic_menu_close_clear_cancel, if (ftpOnly) "停止 FTP" else "取消任务", cancel).build()
    }

    override fun update(text: String) {
        host.getSystemService(NotificationManager::class.java).notify(42, notification(text))
    }

    override fun finishIfIdle() {
        if (!FileTasks.hasActive() && !FtpAccess.running) {
            host.stopForeground(Service.STOP_FOREGROUND_REMOVE)
            host.stopSelf()
        } else if (!FileTasks.hasActive()) {
            update("FTP 文件服务运行中；点击打开 RHFiles 管理")
        }
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        FileTasks.cancelAll("系统限制后台任务运行时间，请在任务中心核对结果；需要继续时重新选择当前文件")
        host.stopForeground(Service.STOP_FOREGROUND_REMOVE)
        host.stopSelf()
        FtpAccess.stopAsync(ownedFtp)
    }

    override fun onDestroy() {
        if (wake?.isHeld == true) wake?.release()
        if (FileTasks.service === host) FileTasks.service = null
        FtpAccess.stopAsync(ownedFtp)
    }
}
