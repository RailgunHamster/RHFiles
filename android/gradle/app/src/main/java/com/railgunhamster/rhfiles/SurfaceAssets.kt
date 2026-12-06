package com.railgunhamster.rhfiles

import android.content.Context
import androidx.annotation.Keep
import java.io.Closeable
import java.io.IOException
import java.io.InputStream

@Keep
internal object SurfaceNative {
    init { System.loadLibrary("rhfiles_android_lib") }
    external fun pin(data: String, scope: String): Long
    external fun read(session: Long, name: String): ByteArray?
    external fun close(session: Long)
    external fun readManaged(data: String, group: String): ByteArray?
}

internal class SurfaceAssets(context: Context, private val scope: String) : Closeable {
    private val app = context.applicationContext
    private var closed = false
    private var session = 0L

    @Synchronized fun open(relative: String): InputStream {
        if (closed) throw IOException("Cordis surface closed")
        if (session == 0L) session = SurfaceNative.pin(app.filesDir.absolutePath, scope)
        val bytes = SurfaceNative.read(session, relative)
        return bytes?.inputStream() ?: app.assets.open(if (scope == "rhvideo") "rhvideo/$relative" else relative)
    }
    @Synchronized override fun close() {
        closed = true
        if (session != 0L) SurfaceNative.close(session)
        session = 0
    }
}
