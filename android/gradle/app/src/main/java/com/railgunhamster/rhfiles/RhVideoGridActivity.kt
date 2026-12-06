package com.railgunhamster.rhfiles

import android.content.res.Configuration
import android.os.Bundle
import androidx.appcompat.app.AppCompatActivity
import androidx.media3.common.util.UnstableApi
import org.json.JSONObject

/** Thin Activity shell for multi-video grid; implementation loads from `ui-rhvideo-grid` DEX. */
@UnstableApi
class RhVideoGridActivity : AppCompatActivity() {
    companion object {
        fun state(): JSONObject = RhVideoGridActivityDelegate.state()
        fun control(args: JSONObject): JSONObject = RhVideoGridActivityDelegate.control(args)
        fun close(): JSONObject = RhVideoGridActivityDelegate.close()
        fun dismiss(generation: Long) = RhVideoGridActivityDelegate.dismiss(generation)
    }

    private val delegate by lazy {
        CordisProxyLoader.createActivityDelegate(
            this,
            "ui-rhvideo-grid",
            RhVideoGridActivityDelegate::class.java,
        )
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        delegate.onCreate(this, savedInstanceState)
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        delegate.onConfigurationChanged(newConfig)
    }

    override fun onStart() {
        super.onStart()
        delegate.onStart()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        delegate.onSaveInstanceState(outState)
        super.onSaveInstanceState(outState)
    }

    override fun onStop() {
        delegate.onStop()
        super.onStop()
    }

    override fun onDestroy() {
        delegate.onDestroy()
        super.onDestroy()
    }
}
