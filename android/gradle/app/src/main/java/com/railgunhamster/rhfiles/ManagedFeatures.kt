package com.railgunhamster.rhfiles

import android.content.Context
import androidx.annotation.Keep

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
    private val changeSince: (String, String) -> ByteArray? = ManagedNative::change,
    private val context: Context = activity,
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

    private fun syncIfChanged() {
        val change = changeSince(group, observed)
        if (change != null) {
            val nextDigest = if (change.isEmpty()) "" else
                change.copyOfRange(0, 64).toString(Charsets.US_ASCII)
            observed = nextDigest
            try {
                val next = if (change.isEmpty()) {
                    CordisDexRuntime.clearGroup(group)
                    actions(seed)
                } else {
                    val loaded = CordisDexRuntime.loadClass(
                        context,
                        group,
                        seed.name,
                        ManagedFeature::class.java,
                        nextDigest,
                        change.copyOfRange(64, change.size),
                    )
                    actions(loaded)
                }
                require(next.keys.containsAll(names)) { "插件缺少现有操作：$group" }
                current = next
                digest = nextDigest
                ManagedNative.status(group, digest, null)
            } catch (error: LinkageError) {
                ManagedNative.status(group, digest, error.toString())
            } catch (error: Exception) {
                ManagedNative.status(group, digest, error.toString())
            }
        }
    }

    @Synchronized
    fun resolve(command: String): ModuleOperation {
        syncIfChanged()
        return current.getValue(command)
    }

    @Synchronized
    fun tryResolve(command: String): ModuleOperation? {
        syncIfChanged()
        return current[command]
    }

    @Synchronized
    fun currentNames(): List<String> {
        syncIfChanged()
        return current.keys.toList()
    }
}
