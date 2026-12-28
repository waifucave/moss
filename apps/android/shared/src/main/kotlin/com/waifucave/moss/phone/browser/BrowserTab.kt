package com.waifucave.moss.phone.browser

import android.annotation.SuppressLint
import android.content.Context
import android.content.MutableContextWrapper
import android.graphics.Bitmap
import android.graphics.Canvas
import android.net.Uri
import android.util.Base64
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.*
import androidx.compose.runtime.*
import androidx.webkit.ProfileStore
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.ByteArrayOutputStream
import java.util.UUID
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/** One tab with its own sign-ins, never the default WebView profile. All access to the view is on the main thread. */
internal class BrowserTab(
    context: Context,
    val id: String,
    private val owner: JSONObject,
    private val tell: (JSONObject) -> Unit,
    private val crashed: (BrowserTab) -> Unit,
) {
    companion object {
        private const val PREFIX = "moss-tab-"
        private var cleaned = false
        fun supported(): Boolean = runCatching {
            WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE) &&
                WebViewFeature.isFeatureSupported(WebViewFeature.JS_INJECTION_IN_FRAME_AND_WORLD)
        }.getOrDefault(false)

        fun allowed(url: String): Boolean {
            val uri = Uri.parse(url)
            return uri.scheme?.lowercase() in setOf("https", "http") && !uri.host.isNullOrEmpty()
        }

        /** A process may have gone away with a tab still open. Its random profile is never reused. */
        private fun newView(context: Context, profile: String): WebView {
            val store = ProfileStore.getInstance()
            if (!cleaned) {
                cleaned = true
                store.allProfileNames.filter { it.startsWith(PREFIX) }.forEach { runCatching { store.deleteProfile(it) } }
            }
            val view = WebView(context)
            try {
                WebViewCompat.setProfile(view, profile)
                return view
            } catch (e: Exception) {
                view.destroy()
                throw e
            }
        }
    }

    private val profile = PREFIX + UUID.randomUUID()
    val wrapper = MutableContextWrapper(context.applicationContext)
    val web = newView(wrapper, profile)
    private val scripts = BrowserScripts(web)
    private var loader = 0
    private var failed: String? = null
    private var closed = false
    var adopted by mutableStateOf(false)
    var held by mutableStateOf(false)
        private set
    var title by mutableStateOf("")
        private set
    var url by mutableStateOf("about:blank")
        private set
    var loading by mutableStateOf(false)
        private set
    var notice by mutableStateOf<String?>(null)
        private set

    @SuppressLint("SetJavaScriptEnabled", "ClickableViewAccessibility")
    private fun configure() {
        web.settings.apply {
            allowFileAccess = false
            allowContentAccess = false
            javaScriptEnabled = true
            domStorageEnabled = true
            javaScriptCanOpenWindowsAutomatically = false
            setGeolocationEnabled(false)
        }
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                request.url.toString().let { it != "about:blank" && !allowed(it) }

            override fun onPageStarted(view: WebView, page: String, icon: Bitmap?) {
                scripts.reset()
                loading = true
                failed = null
                notice = null
                loader++
                changed()
            }

            override fun onPageFinished(view: WebView, page: String) {
                loading = false
                changed()
            }

            override fun doUpdateVisitedHistory(view: WebView, page: String, reload: Boolean) = changed()

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (!request.isForMainFrame) return
                failed = request.url.toString()
                loading = false
                notice = "This page couldn't load."
                changed()
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                crashed(this@BrowserTab)
                return true
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onReceivedTitle(view: WebView, title: String?) = changed()
            // The page has no file picker and the phone doesn't grant camera or microphone access.
            override fun onPermissionRequest(request: PermissionRequest) = request.deny()
            override fun onConsoleMessage(message: ConsoleMessage): Boolean = true
        }
        web.setDownloadListener { _, _, _, _, _ ->
            loading = false
            notice = "Downloads aren't saved from a tab on this phone."
            changed()
        }
        web.setOnTouchListener { _, event ->
            if (event.actionMasked == MotionEvent.ACTION_DOWN) hold(true)
            false
        }
        // A tab queued behind the visible one still needs a viewport.
        val screen = web.resources.displayMetrics
        val width = screen.widthPixels
        val height = (screen.heightPixels - 128 * screen.density).roundToInt().coerceAtLeast(1)
        web.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY))
        web.layout(0, 0, width, height)
    }

    init { configure() }

    fun hold(value: Boolean) {
        if (closed || held == value) return
        held = value
        send(json("ev" to "tab.held", "id" to id, "held" to held))
    }

    private fun send(message: JSONObject) { if (!adopted && !closed) tell(message) }

    private fun changed() {
        if (closed) return
        url = web.url ?: "about:blank"
        title = web.title.orEmpty().take(1024)
        send(json("ev" to "tab.changed", "tab" to view()))
    }

    private val width get() = (web.width / web.resources.displayMetrics.density).roundToInt().coerceAtLeast(1)
    private val height get() = (web.height / web.resources.displayMetrics.density).roundToInt().coerceAtLeast(1)

    fun view(): JSONObject = json(
        "id" to id, "owner" to owner, "computer" to "phone", "partition" to "phone",
        "url" to url.take(8192), "title" to title, "place" to "headless",
        "viewport" to json("width" to width, "height" to height), "loading" to loading, "heldByUser" to held,
    ).apply { if (failed != null) put("failed", "This page couldn't load.") }

    fun navigate(page: String) {
        if (!allowed(page)) throw BrowserFailure("url_refused", "Only http and https pages can be opened.")
        url = page
        loading = true
        failed = null
        web.loadUrl(page)
    }

    fun destroy() {
        if (closed) return
        closed = true
        scripts.reset(BrowserFailure("tab_closed", "The tab was closed before this was done."))
        (web.parent as? ViewGroup)?.removeView(web)
        web.destroy()
        runCatching { ProfileStore.getInstance().deleteProfile(profile) }
    }

    suspend fun command(command: JSONObject): Any {
        when (command.getString("kind")) {
            "place" -> return JSONObject.NULL
            "navigate" -> { navigate(command.getString("url")); return JSONObject.NULL }
            "screenshot" -> return picture(command)
            "cdp" -> return devtools(command.getString("method"), command.optJSONObject("params") ?: JSONObject())
            else -> throw BrowserFailure("method_refused", "That command isn't available on a phone.")
        }
    }

    private suspend fun devtools(method: String, p: JSONObject): JSONObject {
        when (method) {
            "Page.getFrameTree" -> {
                val frame = json("id" to "main", "loaderId" to "L$loader", "url" to url)
                failed?.let { frame.put("unreachableUrl", it) }
                return json("frameTree" to json("frame" to frame))
            }
            "Page.createIsolatedWorld" -> return json("executionContextId" to 2)
            "Runtime.evaluate" -> return scripts.evaluate(p.getString("expression"))
            "Page.getNavigationHistory" -> {
                val history = web.copyBackForwardList()
                val entries = JSONArray()
                for (i in 0 until history.size) {
                    val item = history.getItemAtIndex(i)
                    entries.put(json("id" to i, "url" to item.url, "title" to item.title.orEmpty()))
                }
                return json("entries" to entries, "currentIndex" to history.currentIndex)
            }
            "Page.navigateToHistoryEntry" -> {
                val history = web.copyBackForwardList()
                val index = p.getInt("entryId")
                if (index !in 0 until history.size) throw BrowserFailure("app_failed", "There is no such history entry.")
                web.goBackOrForward(index - history.currentIndex)
            }
            "Page.reload" -> web.reload()
            "Input.dispatchKeyEvent", "Input.insertText", "Input.dispatchMouseEvent" -> return scripts.input(method, p)
            else -> throw BrowserFailure("method_refused", "That DevTools method isn't available on a phone.")
        }
        return JSONObject()
    }

    /** CSS-sized, page only. The encode and the potentially multi-frame reply stay off the UI thread. */
    private suspend fun picture(command: JSONObject): JSONObject {
        val w = width
        val h = height
        val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        try {
            val canvas = Canvas(bitmap)
            canvas.scale(w.toFloat() / web.width, h.toFloat() / web.height)
            canvas.translate(-web.scrollX.toFloat(), -web.scrollY.toFloat())
            web.draw(canvas)
            return withContext(Dispatchers.Default) {
                val png = command.optString("format") == "png"
                val bytes = ByteArrayOutputStream()
                check(bitmap.compress(if (png) Bitmap.CompressFormat.PNG else Bitmap.CompressFormat.JPEG,
                    command.optInt("quality", 70).coerceIn(1, 100), bytes))
                json("format" to if (png) "png" else "jpeg", "width" to w, "height" to h,
                    "data" to Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP), "takenAt" to System.currentTimeMillis())
            }
        } finally { bitmap.recycle() }
    }
}
