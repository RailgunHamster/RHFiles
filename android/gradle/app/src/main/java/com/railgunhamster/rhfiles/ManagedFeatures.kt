package com.railgunhamster.rhfiles

import android.os.Build
import androidx.annotation.Keep
import dalvik.system.DexClassLoader
import dalvik.system.InMemoryDexClassLoader
import java.io.File
import java.nio.ByteBuffer
import java.security.MessageDigest

@Keep
internal interface ManagedFeature {
    fun MainActivity.register(m: FeatureModules.Module)
}

@Keep
internal object ManagedNative {
    init { System.loadLibrary("rhfiles_android_lib") }
    external fun change(group: String, digest: String): ByteArray?
    external fun status(group: String, digest: String, error: String?)
}

/** One activity owns its feature instances. A callback that is already running
 * retains its original implementation. User data stays in the activity or in
 * the feature's existing durable store. */
internal class ManagedFeatures(
    private val activity: MainActivity,
    private val group: String,
    private val seed: Class<out ManagedFeature>,
    private val changeSince: (String,String) -> ByteArray? = ManagedNative::change
) {
    var digest = ""
        private set
    private var observed = ""
    private var current = actions(seed)
    val names: List<String> = current.keys.toList()

    private fun actions(type: Class<out ManagedFeature>): Map<String, ModuleOperation> {
        val registry = FeatureModules()
        val module = registry.module(group)
        with(type.getDeclaredConstructor().newInstance()) { activity.register(module) }
        return registry.operations(group)
    }

    @Synchronized
    fun resolve(command: String): ModuleOperation {
        val change = changeSince(group, observed)
        if (change != null) {
            val nextDigest = if (change.isEmpty()) "" else
                change.copyOfRange(0,64).toString(Charsets.US_ASCII)
            observed = nextDigest
            try {
                val next = if (change.isEmpty()) actions(seed) else
                    actions(load(change.copyOfRange(64, change.size), nextDigest))
                require(next.keys.containsAll(names)) { "插件缺少现有操作：$group" }
                current = next
                digest = nextDigest
                ManagedNative.status(group,digest,null)
            } catch (error: LinkageError) {
                ManagedNative.status(group,digest,error.toString())
            } catch (error: Exception) {
                ManagedNative.status(group,digest,error.toString())
            }
        }
        return current.getValue(command)
    }

    private fun load(code: ByteArray, hash: String): Class<out ManagedFeature> {
        require(hash.matches(Regex("[a-f0-9]{64}")))
        val name = seed.name
        // The identical seed class is present for first launch and offline
        // use. Its namespace belongs to this loader for this generation.
        val parent = object: ClassLoader(seed.classLoader) {
            override fun loadClass(candidate: String, resolve: Boolean): Class<*> {
                if (candidate == name || candidate.startsWith(name + '$')) throw ClassNotFoundException(candidate)
                return super.loadClass(candidate,resolve)
            }
        }
        val loader = if (Build.VERSION.SDK_INT >= 26) {
            InMemoryDexClassLoader(ByteBuffer.wrap(code), parent)
        } else {
            val cache = File(activity.codeCacheDir,"cordis-managed")
            check(cache.isDirectory || cache.mkdirs())
            val dest = File(cache,"$hash.dex")
            synchronized(diskLock) {
                if (!dest.isFile || !MessageDigest.isEqual(MessageDigest.getInstance("SHA-256").digest(dest.readBytes()),
                            MessageDigest.getInstance("SHA-256").digest(code))) {
                    val temp = File.createTempFile("plugin-", ".dex", cache)
                    try {
                        temp.outputStream().use { out ->
                            check(temp.setReadOnly())
                            out.write(code)
                            out.fd.sync()
                        }
                        check(temp.renameTo(dest))
                    } finally { temp.delete() }
                }
            }
            DexClassLoader(dest.absolutePath,cache.absolutePath,null,parent)
        }
        val result = loader.loadClass(name).asSubclass(ManagedFeature::class.java)
        check(result.classLoader === loader)
        return result
    }
    private companion object { val diskLock = Any() }
}
