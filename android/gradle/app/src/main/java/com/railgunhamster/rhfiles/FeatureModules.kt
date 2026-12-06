package com.railgunhamster.rhfiles

import androidx.annotation.Keep
import org.json.JSONArray
import org.json.JSONObject

internal typealias ModuleReply = (Any?, String?) -> Unit
internal typealias ModuleOperation = (String, JSONObject, ModuleReply) -> Unit

@Keep
internal class FeatureInvocation(
    private val args: JSONObject,
    private val reply: ModuleReply,
    private val handler: (Int) -> Unit,
) {
    fun execute(slot: Int) = handler(slot)
    fun input(): ByteArray = args.toString().toByteArray(Charsets.UTF_8)
    fun complete(status: Int, bytes: ByteArray) {
        when (status) {
            1 -> reply(org.json.JSONTokener(bytes.toString(Charsets.UTF_8)).nextValue(), null)
            2 -> reply(JSONObject().put("encoding", "base64")
                .put("data", android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP)), null)
            else -> reply(null, bytes.toString(Charsets.UTF_8))
        }
    }
}

@Keep
internal object FeatureBridge {
    init { System.loadLibrary("rhfiles_android_lib") }
    external fun bind(scope: Int, catalog: String, filesDir: String)
    external fun invoke(scope: Int, name: String, target: FeatureInvocation): Boolean
}

/** Dedicated activities accept only their original surface and origin. They can
 * start without MainActivity and never receive its file/permission operations. */
internal class FeatureSurface(private val scope: Int, filesDir: java.io.File, name: String, vararg actions: String) {
    init {
        val table = JSONArray().put(JSONArray().put(name).put(JSONArray(actions.toList())))
        FeatureBridge.bind(scope, table.toString(), filesDir.absolutePath)
    }
    fun handle(action: String, args: JSONObject, reply: ModuleReply, run: () -> Unit) =
        FeatureBridge.invoke(scope, action, FeatureInvocation(args, reply) { run() })
}

/** Android objects stay on their owning thread. Only the operation name and
 * a call-scoped callback cross JNI, including for SAF pickers and stream handles. */
internal class FeatureModules {
    private val groups = linkedMapOf<String, MutableList<String>>()
    private val handlers = mutableListOf<ModuleOperation>()
    private val managedServices = mutableListOf<Pair<String, ManagedFeatures>>()
    private var sealed = false

    inner class Module internal constructor(private val names: MutableList<String>) {
        fun action(vararg operations: String, handler: (String, JSONObject) -> Any?) =
            deferred(*operations) { command, args, reply -> reply(handler(command, args), null) }

        fun deferred(vararg operations: String, handler: ModuleOperation) {
            check(!sealed && groups.values.last() === names)
            operations.forEach { names.add(it); handlers.add(handler) }
        }
    }

    internal fun operations(group: String): Map<String, ModuleOperation> {
        check(groups.size == 1)
        return groups.getValue(group).zip(handlers).toMap()
    }

    fun managed(activity: MainActivity, group: String, seed: Class<out ManagedFeature>) {
        val service = ManagedFeatures(activity, group, seed)
        managedServices.add(group to service)
        module(group).deferred(*service.names.toTypedArray()) { name, args, reply ->
            service.resolve(name)(name, args, reply)
        }
    }

    fun module(name: String): Module {
        check(!sealed && !groups.containsKey(name))
        val names = mutableListOf<String>()
        groups[name] = names
        return Module(names)
    }

    fun catalog(): JSONObject = JSONObject().apply {
        val dynamicByGroup = managedServices.toMap()
        groups.forEach { (name, operations) ->
            val merged = LinkedHashSet(operations)
            dynamicByGroup[name]?.currentNames()?.let { merged.addAll(it) }
            put(name, JSONArray(merged.toList()))
        }
    }

    fun bind(filesDir: java.io.File) {
        val ordered = JSONArray()
        groups.forEach { (name, ops) -> ordered.put(JSONArray().put(name).put(JSONArray(ops))) }
        FeatureBridge.bind(0, ordered.toString(), filesDir.absolutePath)
        sealed = true
    }

    fun invoke(command: String, args: JSONObject, reply: ModuleReply) {
        check(sealed)
        val call = FeatureInvocation(args, reply) { slot -> handlers[slot](command, args, reply) }
        if (FeatureBridge.invoke(0, command, call)) {
            return
        }
        for ((_, service) in managedServices) {
            val op = service.tryResolve(command)
            if (op != null) {
                op(command, args, reply)
                return
            }
        }
        throw IllegalArgumentException("未知系统操作：$command")
    }
}
