package com.railgunhamster.rhfiles

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity

/** Thin Activity shell; UI/bridge logic loads from `ui-rhvideo` Cordis DEX. */
class RhVideoActivity : AppCompatActivity() {
    internal var onExportResult: ((Uri?) -> Unit)? = null
    internal var onConfigPickResult: ((Uri?) -> Unit)? = null
    internal var onZipPickResult: ((Uri?) -> Unit)? = null

    internal val exportDocument =
        registerForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { uri ->
            onExportResult?.invoke(uri)
        }
    internal val configurationDocument =
        registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
            onConfigPickResult?.invoke(uri)
        }
    internal val zipDocument =
        registerForActivityResult(ActivityResultContracts.CreateDocument("application/zip")) { uri ->
            onZipPickResult?.invoke(uri)
        }

    private val delegate by lazy {
        CordisProxyLoader.createActivityDelegate(this, "ui-rhvideo", RhVideoActivityDelegate::class.java)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        delegate.onCreate(this, savedInstanceState)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        delegate.onSaveInstanceState(outState)
        super.onSaveInstanceState(outState)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        delegate.onNewIntent(intent)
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
