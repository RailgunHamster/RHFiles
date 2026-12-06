package com.railgunhamster.rhfiles

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.os.Bundle
import android.os.IBinder
import android.view.KeyEvent
import androidx.annotation.Keep
import androidx.appcompat.app.AppCompatActivity
import org.json.JSONObject

@Keep
internal interface ActivityDelegate {
    fun onCreate(host: AppCompatActivity, savedInstanceState: Bundle?) {}
    fun onNewIntent(intent: Intent) {}
    fun onStart() {}
    fun onResume() {}
    fun onPause() {}
    fun onStop() {}
    fun onDestroy() {}
    fun onWindowFocusChanged(hasFocus: Boolean) {}
    fun onConfigurationChanged(newConfig: Configuration) {}
    fun onSaveInstanceState(outState: Bundle) {}
    fun dispatchKeyEvent(event: KeyEvent): Boolean? = null
    fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean? = null
    fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {}
}

@Keep
internal interface PlaybackActivityContract : ActivityDelegate {
    fun automationState(): JSONObject
    fun automationControl(args: JSONObject): JSONObject
}

@Keep
internal interface ServiceDelegate {
    fun onCreate(host: Service) {}
    fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int = Service.START_NOT_STICKY
    fun onBind(intent: Intent?): IBinder? = null
    fun onTimeout(startId: Int, fgsType: Int) {}
    fun onDestroy() {}
}

@Keep
internal interface FileTaskServiceContract : ServiceDelegate {
    fun update(text: String)
    fun finishIfIdle()
}

@Keep
internal interface UsageAnalysisServiceContract : ServiceDelegate {
    fun progress(status: JSONObject)
    fun finishIfIdle()
}

@Keep
internal interface RhVideoDownloadServiceContract : ServiceDelegate {
    fun update(task: JSONObject)
    fun finishIfIdle()
}

@Keep
internal interface AppUpdateServiceContract : ServiceDelegate {
    fun progress(text: String)
    fun done()
}

@Keep
internal object CordisProxyLoader {
    private fun <T : Any> resolveClass(
        context: Context,
        group: String,
        seedClass: Class<out T>,
        contract: Class<T>,
        crossProcess: Boolean,
    ): Class<out T> {
        val raw = try {
            if (crossProcess) {
                SurfaceNative.readManaged(context.filesDir.absolutePath, group)
            } else {
                ManagedNative.change(group, "")
            }
        } catch (error: Throwable) {
            if (!crossProcess) {
                runCatching { ManagedNative.status(group, "", error.toString()) }
            }
            return seedClass
        } ?: return seedClass

        if (raw.isEmpty()) {
            CordisDexRuntime.clearGroup(group)
            return seedClass
        }
        return try {
            val digest = raw.copyOfRange(0, 64).toString(Charsets.US_ASCII)
            val code = raw.copyOfRange(64, raw.size)
            val loaded = CordisDexRuntime.loadClass(context, group, seedClass.name, contract, digest, code)
            if (!crossProcess) {
                runCatching { ManagedNative.status(group, digest, null) }
            }
            loaded
        } catch (error: Throwable) {
            if (!crossProcess) {
                runCatching { ManagedNative.status(group, "", error.toString()) }
            }
            seedClass
        }
    }

    fun <T : ActivityDelegate> createActivityDelegate(
        context: Context,
        group: String,
        seedClass: Class<T>,
        crossProcess: Boolean = false,
    ): ActivityDelegate =
        resolveClass(context, group, seedClass, ActivityDelegate::class.java, crossProcess)
            .getDeclaredConstructor()
            .newInstance()

    fun <T : ActivityDelegate> createActivityDelegate(
        context: Context,
        group: String,
        seedClass: Class<out T>,
        contract: Class<T>,
        crossProcess: Boolean = false,
    ): T =
        resolveClass(context, group, seedClass, contract, crossProcess)
            .getDeclaredConstructor()
            .newInstance()

    fun <T : ServiceDelegate> createServiceDelegate(
        context: Context,
        group: String,
        seedClass: Class<T>,
    ): ServiceDelegate =
        resolveClass(context, group, seedClass, ServiceDelegate::class.java, crossProcess = false)
            .getDeclaredConstructor()
            .newInstance()

    fun <T : ServiceDelegate> createServiceDelegate(
        context: Context,
        group: String,
        seedClass: Class<out T>,
        contract: Class<T>,
    ): T =
        resolveClass(context, group, seedClass, contract, crossProcess = false)
            .getDeclaredConstructor()
            .newInstance()
}
