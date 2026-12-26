package com.railgunhamster.rhfiles

import android.graphics.SurfaceTexture
import android.view.MotionEvent
import android.view.Surface
import android.view.TextureView
import android.view.ViewGroup
import android.webkit.WebView

/** Native swapchain sibling. Never claims touch events or the input method.
 *  It is initially transparent and is revealed only after a frame was presented.
 */
internal class WorkspaceTexture : TextureView.SurfaceTextureListener {
    private var view: TextureView? = null
    private var web: WebView? = null
    private var surface: Surface? = null

    fun attach(source: WebView): Surface? {
        if (source !== web || view?.parent == null) {
            close()
            val parent = source.parent as? ViewGroup ?: return null
            if (!source.isHardwareAccelerated || !source.isAttachedToWindow) return null
            web = source
            val target = object : TextureView(source.context) {
                override fun dispatchTouchEvent(event: MotionEvent) = false
                override fun dispatchGenericMotionEvent(event: MotionEvent) = false
            }
            target.alpha = 0f
            target.isClickable = false
            target.isFocusable = false
            target.importantForAccessibility = android.view.View.IMPORTANT_FOR_ACCESSIBILITY_NO
            target.surfaceTextureListener = this
            view = target
            // Both are full-size siblings in the Activity's content frame. Mutating
            // LayoutParams from WebView.onLayout can lose a resize during rotation
            // or unfolding, leaving the texture one orientation behind its input.
            parent.addView(target, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        }
        return surface?.takeIf { it.isValid }
    }

    fun show(visible: Boolean): Boolean {
        val active = surface?.isValid == true && view?.isAvailable == true
        view?.alpha = if (visible && active) 1f else 0f
        return active
    }

    fun close() {
        web = null
        view?.let { target ->
            target.surfaceTextureListener = null
            (target.parent as? ViewGroup)?.removeView(target)
        }
        view = null
        surface?.release()
        surface = null
    }

    override fun onSurfaceTextureAvailable(texture: SurfaceTexture, width: Int, height: Int) {
        surface?.release()
        surface = Surface(texture)
    }
    override fun onSurfaceTextureSizeChanged(texture: SurfaceTexture, width: Int, height: Int) = Unit
    override fun onSurfaceTextureUpdated(texture: SurfaceTexture) = Unit
    override fun onSurfaceTextureDestroyed(texture: SurfaceTexture): Boolean {
        view?.alpha = 0f
        surface?.release()
        surface = null
        web?.evaluateJavascript("window.dispatchEvent(new Event('rhfiles-workspace-lost'))", null)
        return true
    }
}
