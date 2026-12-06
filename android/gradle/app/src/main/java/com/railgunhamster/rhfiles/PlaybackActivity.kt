package com.railgunhamster.rhfiles

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.view.KeyEvent
import androidx.appcompat.app.AppCompatActivity
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import org.json.JSONObject

/** Thin Activity shell for native Media3 playback; logic loads from `ui-playback` DEX. */
@UnstableApi
class PlaybackActivity : AppCompatActivity() {
    companion object {
        fun rhState(): JSONObject = PlaybackActivityDelegate.rhState()
        fun rhControl(args: JSONObject): JSONObject = PlaybackActivityDelegate.rhControl(args)
        fun closeRhVideo() = PlaybackActivityDelegate.closeRhVideo()
        fun retireRhParent(context: Context, args: JSONObject): JSONObject =
            PlaybackActivityDelegate.retireRhParent(context, args)
        fun launchRhVideo(owner: android.app.Activity, intent: Intent) =
            PlaybackActivityDelegate.launchRhVideo(owner, intent)
    }

    // Retained on the host proxy so unit tests inspecting the playback timeline
    // can supply a mock ExoPlayer directly.
    private var player: ExoPlayer? = null

    private val delegate: PlaybackActivityContract by lazy {
        if (baseContext == null) {
            PlaybackActivityDelegate()
        } else {
            CordisProxyLoader.createActivityDelegate(
                this,
                "ui-playback",
                PlaybackActivityDelegate::class.java,
                PlaybackActivityContract::class.java,
            )
        }
    }

    internal fun automationState(): JSONObject = delegate.automationState()

    internal fun automationControl(args: JSONObject): JSONObject = delegate.automationControl(args)

    private fun rhQueuePosition(w: RhVideoClient.Window, local: Int, positionMs: Long): Long =
        (delegate as? PlaybackActivityDelegate)?.rhQueuePosition(w, local, positionMs, player)
            ?: PlaybackActivityDelegate().rhQueuePosition(w, local, positionMs, player)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        delegate.onCreate(this, savedInstanceState)
    }

    override fun onStart() {
        super.onStart()
        delegate.onStart()
    }

    override fun onPause() {
        delegate.onPause()
        super.onPause()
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

    override fun dispatchKeyEvent(event: KeyEvent): Boolean =
        delegate.dispatchKeyEvent(event) ?: super.dispatchKeyEvent(event)
}
