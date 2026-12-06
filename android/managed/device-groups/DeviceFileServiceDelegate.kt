package com.railgunhamster.rhfiles

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import androidx.annotation.Keep
import androidx.core.app.NotificationCompat
import java.util.concurrent.Executors

/** connectedDevice foreground lifetime is user-visible and independent of panes.
 * Multicast is held only while explicitly serving; idle service holds no CPU lock. */
@Keep
internal class DeviceFileServiceDelegate : ServiceDelegate {
    private lateinit var host: DeviceFileService
    private var multicast: WifiManager.MulticastLock? = null
    private val worker = Executors.newSingleThreadExecutor()
    private var session = 0L

    override fun onCreate(host: Service) {
        val service = host as DeviceFileService
        this.host = service
        val manager = service.getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= 26) {
            manager.createNotificationChannel(NotificationChannel("group-file-service", "设备组文件服务", NotificationManager.IMPORTANCE_LOW))
        }
        val open = PendingIntent.getActivity(service, 47, Intent(service, MainActivity::class.java).setAction("com.railgunhamster.rhfiles.FILE_SERVER"), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val stop = PendingIntent.getService(service, 47, Intent(service, DeviceFileService::class.java).setAction("stop"), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val notification = NotificationCompat.Builder(service, "group-file-service")
            .setSmallIcon(android.R.drawable.stat_sys_upload)
            .setContentTitle("RHFiles · 设备组文件服务")
            .setContentText("仅设备组成员可访问，点击管理共享目录")
            .setContentIntent(open)
            .setOnlyAlertOnce(true)
            .setOngoing(true)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "停止服务", stop)
            .build()
        if (Build.VERSION.SDK_INT >= 29) {
            service.startForeground(47, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
        } else {
            service.startForeground(47, notification)
        }
        multicast = (service.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager)
            ?.createMulticastLock("RHFiles:device-file-service")
            ?.apply { setReferenceCounted(false); acquire() }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == "stop") {
            val expected = session
            worker.execute { DeviceFileServer.stop(host, expected) }
        } else {
            session = intent?.getLongExtra("session", 0L) ?: 0L
        }
        return Service.START_NOT_STICKY
    }

    override fun onDestroy() {
        worker.shutdown()
        DeviceFileServer.release(session)
        if (multicast?.isHeld == true) multicast?.release()
    }
}
