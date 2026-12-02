package com.railgunhamster.rhfiles

import android.app.Activity
import android.app.Instrumentation
import android.content.Intent
import android.os.Bundle
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest

/** Exercise ART class resolution, real package queries and rollback inside
 * one live activity. This runner is present only in the instrumentation APK. */
class CordisInstrumentation: Instrumentation() {
    override fun onCreate(arguments: Bundle?) { super.onCreate(arguments); start() }

    override fun onStart() {
        try {
            val activity = startActivitySync(Intent(targetContext, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
            val bytes = File(activity.cacheDir,"cordis-qa-applications.dex").readBytes()
            val hash = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
            var update = false
            val group = ManagedFeatures(activity,"applications",CordisApplications::class.java) { _, previous ->
                when {
                    update && previous != hash -> hash.toByteArray(Charsets.US_ASCII) + bytes
                    !update && previous.isNotEmpty() -> byteArrayOf()
                    else -> null
                }
            }
            fun query() {
                var apps: JSONArray? = null
                group.resolve("apps")("apps",JSONObject()) { values, error ->
                    check(error == null); apps = values as JSONArray
                }
                check((0 until apps!!.length()).any { apps!!.getJSONObject(it).getString("package") == targetContext.packageName })
            }
            query()
            update = true
            query()
            check(group.digest == hash) { "Updated Activity implementation was not mounted" }
            update = false
            query()
            check(group.digest.isEmpty()) { "Bundled Activity implementation was not restored" }
            finish(Activity.RESULT_OK,Bundle().apply { putString("result","seed, DEX and restored seed all listed RHFiles") })
        } catch (failure: Throwable) {
            finish(Activity.RESULT_CANCELED,Bundle().apply { putString("failure",failure.stackTraceToString()) })
        }
    }
}
