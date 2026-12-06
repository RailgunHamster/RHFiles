package com.railgunhamster.rhfiles

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.view.Gravity
import android.webkit.ConsoleMessage
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.PopupMenu
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.annotation.Keep
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.FileNotFoundException
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

@Keep
internal class EbookActivityDelegate : ActivityDelegate {
    companion object {
        private const val DOMAIN = "ebook.rhfiles.local"
        const val CSP = EbookActivity.CSP
    }

    private lateinit var host: AppCompatActivity
    private val componentAssets by lazy { SurfaceAssets(host, "ebook") }
    private val moduleSurface by lazy {
        FeatureSurface(1, host.filesDir, "reader", "close", "other", "theme", "title", "automation", "settings", "settingsFailed")
    }
    private val worker = Executors.newSingleThreadExecutor()
    private val closing = AtomicBoolean(false)
    private var web: WebView? = null
    @Volatile private var source: EbookSource? = null
    private lateinit var future: Future<EbookSource>
    private lateinit var root: LinearLayout
    private lateinit var content: FrameLayout
    private lateinit var title: TextView
    private lateinit var header: LinearLayout
    private var path = ""
    private var theme = "light"
    private var settingsOnly = false

    private fun dp(value: Int) = (value * host.resources.displayMetrics.density + .5f).toInt()

    private fun closeReader() {
        host.setResult(if (settingsOnly) AppCompatActivity.RESULT_CANCELED else AppCompatActivity.RESULT_OK)
        host.finish()
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(host: AppCompatActivity, savedInstanceState: Bundle?) {
        this.host = host
        settingsOnly = host.intent.getBooleanExtra("settingsOnly", false)
        path = host.intent.getStringExtra("path") ?: if (settingsOnly) "" else run { host.finish(); return }
        theme = host.intent.getStringExtra("theme") ?: "light"
        root = LinearLayout(host).apply { orientation = LinearLayout.VERTICAL }
        header = LinearLayout(host).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(4), 0, dp(4), 0)
        }
        val close = ImageButton(host).apply {
            setImageResource(android.R.drawable.ic_menu_close_clear_cancel)
            contentDescription = "关闭电子书"
            setBackgroundColor(Color.TRANSPARENT)
            setOnClickListener { closeReader() }
        }
        title = TextView(host).apply {
            text = host.intent.getStringExtra("name") ?: "电子书"
            textSize = 17f
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
            setPadding(dp(8), 0, dp(8), 0)
        }
        val more = ImageButton(host).apply {
            setImageResource(android.R.drawable.ic_menu_more)
            contentDescription = "电子书更多选项"
            setBackgroundColor(Color.TRANSPARENT)
            setOnClickListener { anchor ->
                PopupMenu(host, anchor).apply {
                    menu.add("使用其他应用打开").setOnMenuItemClickListener { openOther(); true }
                    menu.add("关闭阅读器").setOnMenuItemClickListener { closeReader(); true }
                    show()
                }
            }
        }
        header.addView(close, LinearLayout.LayoutParams(dp(48), dp(48)))
        header.addView(title, LinearLayout.LayoutParams(0, dp(48), 1f))
        header.addView(more, LinearLayout.LayoutParams(dp(48), dp(48)))
        content = FrameLayout(host)
        root.addView(header, LinearLayout.LayoutParams(-1, dp(56)))
        root.addView(content, LinearLayout.LayoutParams(-1, 0, 1f))
        host.setContentView(root)
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
        setThemeColors(theme)
        val bookName = host.intent.getStringExtra("name")
        val bookKey = host.intent.getStringExtra("key")
        if (!settingsOnly) {
            future = worker.submit<EbookSource> {
                val book = EbookSource(host.applicationContext, path, bookName, bookKey) { closing.get() }
                synchronized(closing) {
                    if (closing.get()) {
                        book.close()
                        error("阅读已关闭")
                    }
                    source = book
                }
                book
            }
        }
        val view = WebView(host)
        web = view
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            javaScriptCanOpenWindowsAutomatically = false
            setSupportMultipleWindows(false)
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            useWideViewPort = true
        }
        view.webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(message: ConsoleMessage) = true
        }
        view.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) =
                request.isForMainFrame || request.url.scheme !in setOf("blob", "about")

            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
                val uri = request.url
                if (request.method != "GET" || uri.scheme != "https" || uri.authority != DOMAIN) {
                    return response(403, "禁止的阅读请求")
                }
                return try {
                    when (uri.path) {
                        "/book/settings" -> jsonResponse(200, ReaderSettings.state(host.applicationContext).toString())
                        "/book/meta" -> {
                            val data = future.get(25, TimeUnit.SECONDS).metadata(theme).toString()
                            jsonResponse(200, data)
                        }
                        "/book/raw" -> WebResourceResponse("application/octet-stream", null, future.get(25, TimeUnit.SECONDS).raw()).apply {
                            responseHeaders = mapOf("Cache-Control" to "no-store", "X-Content-Type-Options" to "nosniff")
                        }
                        "/book/resource" -> WebResourceResponse(
                            "application/octet-stream",
                            null,
                            future.get(25, TimeUnit.SECONDS).resource(uri.getQueryParameter("name") ?: "", uri.getQueryParameter("text") == "1"),
                        ).apply {
                            responseHeaders = mapOf("Cache-Control" to "no-store", "X-Content-Type-Options" to "nosniff")
                        }
                        else -> {
                            val urlPath = uri.path ?: return response(404, "阅读资源不存在")
                            if (!urlPath.startsWith("/assets/")) return response(404, "阅读资源不存在")
                            val name = urlPath.removePrefix("/assets/")
                            val mime = when (name.substringAfterLast('.')) {
                                "html" -> "text/html"
                                "js", "mjs" -> "application/javascript"
                                "css" -> "text/css"
                                else -> "text/plain"
                            }
                            try {
                                WebResourceResponse(
                                    mime,
                                    "UTF-8",
                                    200,
                                    "OK",
                                    mapOf("Content-Security-Policy" to CSP, "X-Content-Type-Options" to "nosniff", "Cache-Control" to "no-store"),
                                    componentAssets.open(name),
                                )
                            } catch (_: FileNotFoundException) {
                                response(404, "阅读资源不存在")
                            }
                        }
                    }
                } catch (error: Exception) {
                    response(422, (error.cause ?: error).message ?: "无法读取电子书")
                }
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                content.removeView(view)
                view.destroy()
                web = null
                showFailure("阅读页面已停止，可能是文件损坏或内存不足。文件管理器和原文件不受影响。")
                return true
            }
        }
        NativeAutomation.install(host)
        NativeAutomation.debugging(host)
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(view, "RHFilesReader", setOf("https://$DOMAIN")) { owner, message, origin, mainFrame, reply ->
                if (owner === web && mainFrame && origin.host == DOMAIN && !closing.get()) {
                    try {
                        val command = JSONObject(message.data ?: "{}")
                        val action = command.optString("action")
                        moduleSurface.handle(action, command, { value, error ->
                            val result = JSONObject().put("id", command.optInt("id"))
                            if (error != null) result.put("error", error) else result.put("result", value)
                            reply.postMessage(result.toString())
                        }) {
                            when (action) {
                                "close" -> closeReader()
                                "other" -> openOther()
                                "theme" -> setThemeColors(command.optString("theme"))
                                "title" -> title.text = command.optString("title").take(150)
                                "automation" -> {
                                    val response = JSONObject().put("id", command.optInt("id"))
                                    try {
                                        response.put("result", NativeAutomation.dispatch(host, command.getString("command"), command.optJSONObject("args") ?: JSONObject()))
                                    } catch (e: Exception) {
                                        response.put("error", e.message ?: "原生自动化操作失败")
                                    }
                                    reply.postMessage(response.toString())
                                }
                                "settings" -> worker.execute {
                                    val response = JSONObject().put("id", command.optInt("id"))
                                    try {
                                        if (command.has("values")) {
                                            ReaderSettings.replace(host.applicationContext, command.getJSONObject("values"))
                                        } else {
                                            ReaderSettings.update(host.applicationContext, command.getString("key"), command.getString("value"))
                                        }
                                        response.put("saved", true)
                                    } catch (e: Exception) {
                                        response.put("error", e.message ?: "阅读配置保存失败")
                                    }
                                    host.runOnUiThread {
                                        try {
                                            reply.postMessage(response.toString())
                                            if (settingsOnly && command.optBoolean("finish") && !response.has("error")) {
                                                host.setResult(AppCompatActivity.RESULT_OK)
                                                host.finish()
                                            }
                                        } catch (_: Exception) {
                                        }
                                    }
                                }
                                "settingsFailed" -> if (settingsOnly) {
                                    host.setResult(AppCompatActivity.RESULT_CANCELED, Intent().putExtra("error", command.optString("message")))
                                    host.finish()
                                }
                                else -> Unit
                            }
                        }
                    } catch (_: Exception) {
                    }
                }
            }
        }
        content.addView(view, FrameLayout.LayoutParams(-1, -1))
        view.loadUrl("https://$DOMAIN/assets/" + if (settingsOnly) "settings.html" else "index.html")
        host.onBackPressedDispatcher.addCallback(host, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val current = web ?: run { closeReader(); return }
                var replied = false
                val fallback = Runnable { if (!replied && !host.isFinishing) closeReader() }
                root.postDelayed(fallback, 500)
                current.evaluateJavascript("window.rhfilesReaderBack?.()===true") { handled ->
                    replied = true
                    root.removeCallbacks(fallback)
                    if (handled != "true") closeReader()
                }
            }
        })
    }

    private fun jsonResponse(status: Int, data: String) = WebResourceResponse(
        "application/json",
        "utf-8",
        status,
        if (status == 200) "OK" else "Error",
        mapOf("Cache-Control" to "no-store", "Content-Security-Policy" to CSP),
        ByteArrayInputStream(data.toByteArray()),
    )

    private fun response(status: Int, message: String) =
        jsonResponse(status, JSONObject().put("error", message.take(2000)).toString())

    private fun setThemeColors(value: String) {
        theme = if (value in setOf("light", "sepia", "dark")) value else "light"
        val dark = theme == "dark"
        val background = when (theme) {
            "dark" -> Color.rgb(28, 32, 38)
            "sepia" -> Color.rgb(248, 241, 226)
            else -> Color.WHITE
        }
        val foreground = if (dark) Color.rgb(232, 236, 241) else Color.rgb(37, 41, 48)
        root.setBackgroundColor(background)
        header.setBackgroundColor(background)
        title.setTextColor(foreground)
        for (i in 0 until header.childCount) (header.getChildAt(i) as? ImageButton)?.setColorFilter(foreground)
        WindowCompat.getInsetsController(host.window, root).apply {
            isAppearanceLightStatusBars = !dark
            isAppearanceLightNavigationBars = !dark
        }
    }

    private fun showFailure(message: String) {
        content.removeAllViews()
        content.addView(LinearLayout(host).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(24), dp(32), dp(24), 0)
            addView(TextView(host).apply { text = message; textSize = 16f })
            addView(Button(host).apply { text = "使用其他应用打开"; setOnClickListener { openOther() } })
            addView(Button(host).apply { text = "关闭阅读器"; setOnClickListener { closeReader() } })
        })
    }

    private fun openOther() {
        try {
            val storage = NativeStorage(host)
            val uri = if (storage.isDocument(path)) {
                storage.docUri(path)
            } else {
                FileProvider.getUriForFile(host, "${host.packageName}.fileprovider", storage.local(path))
            }
            val name = host.intent.getStringExtra("name") ?: "book.epub"
            val mime = when (name.substringAfterLast('.').lowercase()) {
                "epub" -> "application/epub+zip"
                "mobi", "prc" -> "application/x-mobipocket-ebook"
                "azw", "azw3" -> "application/vnd.amazon.ebook"
                else -> "application/octet-stream"
            }
            host.startActivity(
                Intent.createChooser(
                    Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION),
                    "选择其他阅读器",
                ),
            )
        } catch (error: Exception) {
            Toast.makeText(host, error.message ?: "没有可用的阅读器", Toast.LENGTH_LONG).show()
        }
    }

    override fun onPause() {
        web?.onPause()
    }

    override fun onResume() {
        web?.onResume()
    }

    override fun onDestroy() {
        synchronized(closing) {
            closing.set(true)
            try {
                source?.close()
            } catch (_: Exception) {
            }
        }
        worker.shutdownNow()
        web?.let {
            content.removeView(it)
            it.stopLoading()
            it.destroy()
        }
        web = null
        componentAssets.close()
    }
}
