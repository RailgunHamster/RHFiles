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
import org.json.JSONObject

@Keep
internal class UsageAnalysisServiceDelegate : UsageAnalysisServiceContract {
    private lateinit var host: UsageAnalysisService
    private var wake: PowerManager.WakeLock? = null
    private val analysis by lazy { UsageAnalysis.get(host) }
    private var lastNotification = 0L

    override fun onCreate(host: Service) {
        val service = host as UsageAnalysisService
        this.host = service
        if (Build.VERSION.SDK_INT >= 26) {
            service.getSystemService(NotificationManager::class.java)
                .createNotificationChannel(NotificationChannel("storage-analysis", "空间分析", NotificationManager.IMPORTANCE_LOW))
        }
        service.startForeground(44, notification(JSONObject()))
        analysis.service = service
        wake = (service.getSystemService(Service.POWER_SERVICE) as PowerManager)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "RHFiles:storage-analysis")
            .apply { acquire(6 * 60 * 60 * 1000L) }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        try {
            if (intent?.action == "cancel") analysis.cancel(intent.getStringExtra("id") ?: "")
            else intent?.getStringExtra("id")?.let { analysis.begin(it) }
        } catch (_: Exception) {
        }
        finishIfIdle()
        return Service.START_NOT_STICKY
    }

    private fun notification(status: JSONObject): Notification {
        val open = PendingIntent.getActivity(host, 44, Intent(host, MainActivity::class.java), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val percent = status.optInt("percent", -1)
        val phase = status.optString("state")
        val text = when (phase) {
            "indexing" -> "预扫描：发现 ${status.optLong("discovered")} 项，总量尚未确定"
            "analyzing" -> "正在汇总 ${percent.coerceAtLeast(0)}% · ${status.optLong("processed")}/${status.optLong("total")} 项"
            "canceling" -> "正在停止并整理已读取项目…"
            else -> "准备文件夹空间分析…"
        }
        val builder = NotificationCompat.Builder(host, "storage-analysis")
            .setSmallIcon(android.R.drawable.ic_menu_sort_by_size)
            .setContentTitle("RHFiles 空间分析").setContentText(text).setContentIntent(open)
            .setOnlyAlertOnce(true).setOngoing(true)
            .setProgress(100, percent.coerceIn(0, 100), percent < 0)
        if (status.has("id")) {
            val cancel = PendingIntent.getService(host, 44, Intent(host, UsageAnalysisService::class.java).setAction("cancel").putExtra("id", status.getString("id")), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
            builder.addAction(android.R.drawable.ic_menu_close_clear_cancel, "取消分析", cancel)
        }
        return builder.build()
    }

    @Synchronized
    override fun progress(status: JSONObject) {
        if (System.currentTimeMillis() - lastNotification < 900) return
        lastNotification = System.currentTimeMillis()
        host.getSystemService(NotificationManager::class.java).notify(44, notification(status))
    }

    override fun finishIfIdle() {
        if (!analysis.active()) {
            host.stopForeground(Service.STOP_FOREGROUND_REMOVE)
            host.stopSelf()
        }
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        analysis.cancelAll()
        host.stopForeground(Service.STOP_FOREGROUND_REMOVE)
        host.stopSelf()
    }

    override fun onDestroy() {
        if (wake?.isHeld == true) wake?.release()
        if (analysis.service === host) analysis.service = null
    }
}
