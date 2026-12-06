package com.railgunhamster.rhfiles

import android.os.Build
import android.os.Bundle
import android.webkit.WebView
import androidx.appcompat.app.AppCompatActivity

/** Thin APK shell for isolated `:ebook` reader; implementation loads from `ui-ebook` DEX. */
class EbookActivity : AppCompatActivity() {
    companion object {
        private var dataDirectoryReady = false
        const val CSP = "default-src 'none'; script-src 'self'; style-src 'self' blob: 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self' blob: data:; connect-src 'self' blob:; frame-src blob:; object-src 'none'; media-src 'none'; base-uri 'none'; form-action 'none'"
    }

    private val delegate by lazy {
        CordisProxyLoader.createActivityDelegate(
            this,
            "ui-ebook",
            EbookActivityDelegate::class.java,
            crossProcess = true,
        )
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        if (Build.VERSION.SDK_INT >= 28 && !dataDirectoryReady) {
            WebView.setDataDirectorySuffix("ebook")
            dataDirectoryReady = true
        }
        super.onCreate(savedInstanceState)
        delegate.onCreate(this, savedInstanceState)
    }

    override fun onPause() {
        delegate.onPause()
        super.onPause()
    }

    override fun onResume() {
        super.onResume()
        delegate.onResume()
    }

    override fun onDestroy() {
        delegate.onDestroy()
        super.onDestroy()
    }
}
