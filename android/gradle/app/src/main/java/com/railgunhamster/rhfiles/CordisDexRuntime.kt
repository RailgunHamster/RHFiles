package com.railgunhamster.rhfiles

import android.content.Context
import android.os.Build
import androidx.annotation.Keep
import dalvik.system.DexClassLoader
import dalvik.system.InMemoryDexClassLoader
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest

@Keep
internal object CordisDexRuntime {
    private data class CachedGroup(
        val digest: String,
        val loader: ClassLoader?,
        val definedClasses: Set<String>,
    )

    private val lock = Any()
    private val cache = HashMap<String, CachedGroup>()
    private val activeLookups = ThreadLocal.withInitial { HashSet<String>() }

    fun readDexClassNames(dex: ByteArray): Set<String> {
        require(dex.size >= 112) { "DEX too small" }
        require(
            dex[0] == 'd'.code.toByte() &&
                dex[1] == 'e'.code.toByte() &&
                dex[2] == 'x'.code.toByte() &&
                dex[3] == '\n'.code.toByte() &&
                dex[7] == 0.toByte()
        ) { "Invalid DEX magic" }
        val buf = ByteBuffer.wrap(dex).order(ByteOrder.LITTLE_ENDIAN)
        val fileSize = buf.getInt(32).toLong() and 0xFFFF_FFFFL
        require(fileSize == dex.size.toLong()) { "DEX length mismatch" }
        val endianTag = buf.getInt(40)
        require(endianTag == 0x12345678) { "Unsupported DEX endianness" }

        val stringIdsSize = buf.getInt(56)
        val stringIdsOff = buf.getInt(60)
        val typeIdsSize = buf.getInt(64)
        val typeIdsOff = buf.getInt(68)
        val classDefsSize = buf.getInt(96)
        val classDefsOff = buf.getInt(100)

        require(stringIdsSize >= 0 && typeIdsSize >= 0 && classDefsSize >= 0) { "Negative DEX table size" }
        require(stringIdsOff >= 112 && stringIdsOff.toLong() + stringIdsSize.toLong() * 4L <= dex.size) { "Invalid string_ids" }
        require(typeIdsOff >= 112 && typeIdsOff.toLong() + typeIdsSize.toLong() * 4L <= dex.size) { "Invalid type_ids" }
        require(classDefsOff >= 112 && classDefsOff.toLong() + classDefsSize.toLong() * 32L <= dex.size) { "Invalid class_defs" }

        fun readString(stringIndex: Int): String {
            require(stringIndex in 0 until stringIdsSize) { "Bad string index $stringIndex" }
            val dataOff = buf.getInt(stringIdsOff + stringIndex * 4)
            require(dataOff in 112 until dex.size) { "Bad string offset $dataOff" }
            var pos = dataOff
            // Skip ULEB128 utf16_size
            while (pos < dex.size && (dex[pos].toInt() and 0x80) != 0) {
                pos++
            }
            pos++
            require(pos <= dex.size) { "Truncated string data" }
            val start = pos
            while (pos < dex.size && dex[pos] != 0.toByte()) {
                pos++
            }
            return String(dex, start, pos - start, Charsets.UTF_8)
        }

        val names = HashSet<String>(classDefsSize * 2 + 1)
        for (i in 0 until classDefsSize) {
            val typeIdx = buf.getInt(classDefsOff + i * 32)
            require(typeIdx in 0 until typeIdsSize) { "Bad type index $typeIdx" }
            val stringIdx = buf.getInt(typeIdsOff + typeIdx * 4)
            val descriptor = readString(stringIdx)
            if (descriptor.length > 2 && descriptor[0] == 'L' && descriptor[descriptor.length - 1] == ';') {
                names.add(descriptor.substring(1, descriptor.length - 1).replace('/', '.'))
            }
        }
        return names
    }

    private fun buildLoader(
        context: Context,
        group: String,
        code: ByteArray,
        hash: String,
        baseLoader: ClassLoader?,
        definedClasses: Set<String>,
    ): ClassLoader {
        val parent = object : ClassLoader(baseLoader) {
            override fun loadClass(candidate: String, resolve: Boolean): Class<*> {
                if (candidate in definedClasses) throw ClassNotFoundException(candidate)
                val peers = synchronized(lock) {
                    cache.entries
                        .filter { it.key != group && it.value.loader != null && candidate in it.value.definedClasses }
                        .map { it.value.loader!! }
                }
                val visiting = activeLookups.get() ?: HashSet<String>().also { activeLookups.set(it) }
                if (peers.isNotEmpty() && visiting.add(candidate)) {
                    try {
                        for (peerLoader in peers) {
                            try {
                                return peerLoader.loadClass(candidate)
                            } catch (_: ClassNotFoundException) {
                            }
                        }
                    } finally {
                        visiting.remove(candidate)
                    }
                }
                return super.loadClass(candidate, resolve)
            }
        }
        return if (Build.VERSION.SDK_INT >= 26) {
            InMemoryDexClassLoader(ByteBuffer.wrap(code), parent)
        } else {
            val cacheDir = File(context.codeCacheDir, "cordis-managed")
            check(cacheDir.isDirectory || cacheDir.mkdirs())
            val dest = File(cacheDir, "$hash.dex")
            synchronized(lock) {
                val sha = MessageDigest.getInstance("SHA-256")
                val expected = sha.digest(code)
                if (!dest.isFile || !MessageDigest.isEqual(MessageDigest.getInstance("SHA-256").digest(dest.readBytes()), expected)) {
                    val temp = File.createTempFile("plugin-", ".dex", cacheDir)
                    try {
                        temp.outputStream().use { out ->
                            check(temp.setReadOnly())
                            out.write(code)
                            out.fd.sync()
                        }
                        check(temp.renameTo(dest))
                    } finally {
                        temp.delete()
                    }
                }
            }
            DexClassLoader(dest.absolutePath, cacheDir.absolutePath, null, parent)
        }
    }

    fun <T : Any> loadClass(
        context: Context,
        group: String,
        className: String,
        contract: Class<T>,
        digest: String,
        code: ByteArray,
    ): Class<out T> {
        require(digest.matches(Regex("[a-f0-9]{64}"))) { "Invalid DEX digest" }
        val entry = synchronized(lock) {
            val existing = cache[group]
            if (existing != null && existing.digest == digest && existing.loader != null) {
                existing
            } else {
                val defined = readDexClassNames(code).ifEmpty { setOf(className) }
                val loader = buildLoader(context, group, code, digest, contract.classLoader, defined)
                CachedGroup(digest, loader, defined).also { cache[group] = it }
            }
        }
        val loader = entry.loader!!
        val loaded = loader.loadClass(className).asSubclass(contract)
        check(loaded.classLoader === loader)
        return loaded
    }

    fun clearGroup(group: String) {
        synchronized(lock) {
            cache.remove(group)
        }
    }
}
