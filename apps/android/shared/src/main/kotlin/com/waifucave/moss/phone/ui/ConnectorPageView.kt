package com.waifucave.moss.phone.ui

import android.annotation.SuppressLint
import android.content.Context
import android.content.MutableContextWrapper
import android.net.Uri
import android.os.SystemClock
import android.util.Log
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.ViewGroup
import android.webkit.*
import android.widget.FrameLayout
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.waifucave.moss.phone.model.ConnectorPage
import com.waifucave.moss.phone.model.ConnectorPageReply
import com.waifucave.moss.phone.model.PageRules
import com.waifucave.moss.phone.model.file
import com.waifucave.moss.phone.model.question
import com.waifucave.moss.phone.model.SentPage
import com.waifucave.moss.phone.vm.ConversationModel
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/** How far a page came, for whoever reads why its place stays empty: the stages only, never whose it is or what it says. */
private fun step(what: String) { Log.i("MossPage", what) }

/**
 * One open page (MCP Apps) in a web view of its own: nothing kept, no camera, microphone or place, no way out, and only the hosts it declared. What it says
 * goes to the engine, which judges it. A link or a message of its counts only after the person's touch or key in it, which the app saw.
 */
internal class OpenPage(height: Int, private val grew: () -> Unit, private val scope: CoroutineScope, private val read: suspend () -> ConnectorPage, private val ask: suspend (String, Boolean) -> ConnectorPageReply) {
    enum class State { Waiting, Shown, Gone }
    var state by mutableStateOf(State.Waiting); private set
    /** In dp, which is what a page's own pixels are. */
    var height by mutableIntStateOf(height); private set
    var web by mutableStateOf<PressedWebView?>(null); private set
    var from by mutableStateOf(""); private set
    var open: (String) -> Unit = {}
    /** (Not `id`, which a view has as well.) */
    private val place = UUID.randomUUID().toString()
    /** A row shows it now: it isn't put away then. */
    var inSight = 0
    private var port: WebMessagePort? = null
    private var maxHeight = 1_200
    private var colours: MossColors? = null
    private var language: String? = null

    /** The language the app speaks: the one picked in it, else the phone's own with its way of writing dates. */
    private fun locale(): Locale = if (PhoneWords.choice == "system") Locale.getDefault() else PhoneWords.locale
    private var modes: List<String>? = null
    private var sampling = false
    private var generation = 0
    var review by mutableStateOf<PageReview?>(null); private set
    var canGrow by mutableStateOf(false); private set
    var larger by mutableStateOf(false); private set
    var onExpand: (OpenPage?) -> Unit = {}
    fun expand(value: Boolean) {
        if (larger == value || (value && !canGrow)) return
        larger = value
        onExpand(if (value) this else null)
        changed()
    }
    private var begun = false
    private var ready = false

    suspend fun start(context: Context, colours: MossColors) {
        themed(colours)
        if (begun && state != State.Gone) return
        begun = true
        state = State.Waiting
        step("begun")
        try {
            val page = read()
            step("read")
            // A view is made on the main thread alone, wherever the answer came.
            withContext(Dispatchers.Main.immediate) {
                from = page.from; maxHeight = page.maxHeight
                modes = page.modes; canGrow = modes?.contains("fullscreen") == true
                web = view(context.applicationContext, page)
                state = State.Shown
            }
            step("shown, its web view asked to load")
        } catch (e: CancellationException) { begun = false; step("cancelled"); throw e } catch (e: Exception) { state = State.Gone; step("gone (${e.javaClass.simpleName})") }
    }

    /** Its web view goes, and what the system kept for it; its place and height stay. */
    fun close() {
        generation++; review = null; ready = false; expand(false)
        port?.close(); port = null
        web?.let { (it.parent as? ViewGroup)?.removeView(it); it.stopLoading(); it.clearCache(true); it.destroy() }
        web = null; begun = false; ready = false
        if (state == State.Shown) state = State.Waiting
    }

    // Scripts: the page's own, in a frame with no origin, under the engine's policy. Nothing of the app is put into its reach.
    @SuppressLint("SetJavaScriptEnabled")
    private fun view(context: Context, page: ConnectorPage) = PressedWebView(MutableContextWrapper(context)).apply {
        layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        setBackgroundColor(android.graphics.Color.TRANSPARENT)
        // Typed into, also right after a touch.
        isFocusable = true; isFocusableInTouchMode = true
        isVerticalScrollBarEnabled = false; isHorizontalScrollBarEnabled = false; overScrollMode = WebView.OVER_SCROLL_NEVER
        settings.apply {
            javaScriptEnabled = true
            allowFileAccess = false; allowContentAccess = false; domStorageEnabled = false; setGeolocationEnabled(false)
            cacheMode = WebSettings.LOAD_NO_CACHE
            javaScriptCanOpenWindowsAutomatically = false; setSupportMultipleWindows(false); mediaPlaybackRequiresUserGesture = true
        }
        CookieManager.getInstance().setAcceptCookie(false)
        webChromeClient = object : WebChromeClient() { override fun onPermissionRequest(request: PermissionRequest) = request.deny() }
        val at = PageRules.host(place)
        webViewClient = object : WebViewClient() {
            // Not on the main thread: it reads nothing that changes.
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                val url = request.url
                if (url.host == at && url.path == "/" && request.isForMainFrame) { step("the web view asks for our document"); return served(PageRules.outer(place), PageRules.outerPolicy(place)) }
                if (url.host == at && url.path == "/view" && !request.isForMainFrame) { step("the web view asks for the page"); return served(page.html, page.csp) }
                if (!request.isForMainFrame && PageRules.mayLoad(url.scheme, url.host, url.port, page.csp)) return null
                return WebResourceResponse("text/plain", "utf-8", 403, "Not declared", PageRules.headers, ByteArray(0).inputStream())
            }
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = request.isForMainFrame
            override fun onPageFinished(view: WebView, url: String) { if (Uri.parse(url).host == at) join() }
            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean { step("the web view's program ended"); close(); state = State.Gone; return true }
        }
        addOnLayoutChangeListener { _, l, t, r, b, oldL, oldT, oldR, oldB ->
            if (r - l != oldR - oldL || b - t != oldB - oldT) changed()
        }
        loadUrl("https://$at/")
    }

    private fun served(html: String, policy: String) =
        WebResourceResponse("text/html", "utf-8", 200, "OK", PageRules.headers + ("Content-Security-Policy" to policy), html.byteInputStream())

    /** Our own document gets its port: the one way between it and the app. */
    private fun join() {
        val w = web ?: return
        if (port != null) return
        val (mine, theirs) = w.createWebMessageChannel()
        port = mine
        mine.setWebMessageCallback(object : WebMessagePort.WebMessageCallback() {
            override fun onMessage(port: WebMessagePort, message: WebMessage) { if (port === mine) message.data?.let(::heard) }
        })
        w.postWebMessage(WebMessage("", arrayOf(theirs)), Uri.parse("https://" + PageRules.host(place)))
    }
    private fun say(message: String) { port?.postMessage(WebMessage(message)) }

    private fun heard(message: String) {
        val m = PageRules.json(message) ?: return
        val method = m.optString("method")
        val params = m.optJSONObject("params") ?: JSONObject()
        val wantsLarge = method == "ui/request-display-mode" && params.opt("mode") == "fullscreen" && !larger
        val needsPress = wantsLarge || method in listOf("ui/message", "ui/open-link", "sampling/createMessage", "ui/download-file")
        val pressed = needsPress && web?.takePress() == true
        if (method == "ui/initialize") {
            generation++; ready = false; sampling = false; review = null
            val offered = params.optJSONObject("appCapabilities")?.optJSONArray("availableDisplayModes")
            canGrow = modes?.contains("fullscreen") ?: (offered != null && (0 until offered.length()).any { offered.opt(it) == "fullscreen" })
            if (!canGrow) expand(false)
            m.put("params", params.put("mossConfirmsSampling", from.isNotEmpty()))
        }
        val id = m.opt("id")
        if (method == "ui/request-display-mode" || method == "ui/download-file" || method == "sampling/createMessage") {
            if (id !is String && id !is Number) return
            if (method == "ui/request-display-mode") {
                if (wantsLarge && pressed && ready) expand(true)
                if (params.opt("mode") == "inline") expand(false)
                answer(id, JSONObject().put("mode", if (larger) "fullscreen" else "inline"))
                return
            }
            val allowed = pressed && ready && review == null && (inSight > 0 || larger)
            val current = generation
            if (method == "ui/download-file") {
                val file = if (allowed) PageRules.file(params) else null
                if (file == null) { saved(id, false); return }
                review = PageReview(from, file = file) { success ->
                    if (current == generation) { review = null; saved(id, success) }
                }
            } else {
                val question = if (allowed && sampling && from.isNotEmpty()) PageRules.question(params) else null
                if (question == null) { refused(id); return }
                review = PageReview(from, question = question) { yes ->
                    if (current == generation) {
                        review = null
                        if (yes && (inSight > 0 || larger)) forward(message, method, id, true) else refused(id)
                    }
                }
            }
            return
        }
        forward(if (method == "ui/initialize") m.toString() else message, method, id, pressed)
    }

    private fun answer(id: Any, result: JSONObject) = say(JSONObject().put("jsonrpc", "2.0").put("id", id).put("result", result).toString())
    private fun saved(id: Any, success: Boolean) = answer(id, if (success) JSONObject() else JSONObject().put("isError", true))
    private fun refused(id: Any) = say(JSONObject().put("jsonrpc", "2.0").put("id", id)
        .put("error", JSONObject().put("code", -32000).put("message", "The request wasn't completed.")).toString())

    private fun forward(message: String, method: String, id: Any?, pressed: Boolean) {
        val current = generation
        scope.launch {
            val r = try { ask(message, pressed) } catch (e: CancellationException) { throw e } catch (_: Exception) {
                if (current == generation && id != null && method != "") refused(id)
                return@launch
            }
            if (current != generation) return@launch
            for (x in r.messages) {
                if (method == "ui/initialize") {
                    val reply = PageRules.json(x)
                    if (reply?.opt("id") == id) sampling = reply?.optJSONObject("result")?.optJSONObject("hostCapabilities")?.optJSONObject("sampling") != null
                }
                say(PageRules.placed(x, id.takeIf { method == "ui/initialize" }, context()))
            }
            if (method == "ui/notifications/initialized") { ready = true; changed(); step("the page has started") }
            if (!larger) r.height?.takeIf { it > 0 }?.coerceIn(48, maxHeight.coerceAtLeast(48))?.let { if (it != height) { height = it; grew() } }
            if (pressed && method == "ui/open-link") r.openLink?.let { open(it) }
        }
    }

    fun themed(colours: MossColors) {
        val speaks = locale().toLanguageTag()
        if (this.colours == colours && language == speaks) return
        this.colours = colours
        language = speaks
        changed()
    }
    private fun changed() {
        if (ready) say(JSONObject().put("jsonrpc", "2.0").put("method", "ui/notifications/host-context-changed").put("params", context()).toString())
    }
    /** What the page is told of where it stands. */
    internal fun context() = JSONObject().put("theme", if (colours?.dark == true) "dark" else "light").put("platform", "mobile")
        .put("styles", JSONObject().put("variables", colours?.pageVariables()))
        .put("displayMode", if (larger) "fullscreen" else "inline")
        .put("availableDisplayModes", JSONArray().put("inline").apply { if (canGrow) put("fullscreen") })
        .put("locale", locale().toLanguageTag()).put("timeZone", TimeZone.getDefault().id)
        .put("containerDimensions", JSONObject().apply {
            if (!larger) put("maxHeight", maxHeight)
            web?.let {
                val density = it.resources.displayMetrics.density
                if (it.width > 0) put("width", (it.width / density).toInt())
                if (larger) put("height", (it.height / density).toInt())
            }
        })
}

/** A web view that knows when the person touched it or pressed a key in it. One press pays for one message. */
internal class PressedWebView(val base: MutableContextWrapper) : WebView(base) {
    private var pressedAt = 0L
    /** A finger is on it. */
    var touched = false; private set
    /** Touched, it has the keyboard as well: what one types next is for the page. Asked of Compose, which keeps the focus of the views in it. */
    var takesKeys: () -> Unit = {}
    override fun dispatchTouchEvent(e: MotionEvent): Boolean {
        if (e.actionMasked == MotionEvent.ACTION_DOWN) pressedAt = SystemClock.uptimeMillis()
        when (e.actionMasked) { MotionEvent.ACTION_DOWN -> touched = true; MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> touched = false }
        if (e.actionMasked == MotionEvent.ACTION_UP) post { if (!isFocused || rootView.findFocus() !== this) takesKeys() }
        return super.dispatchTouchEvent(e)
    }
    override fun dispatchKeyEvent(e: KeyEvent): Boolean {
        if (e.action == KeyEvent.ACTION_DOWN && e.repeatCount == 0) pressedAt = SystemClock.uptimeMillis()
        return super.dispatchKeyEvent(e)
    }
    fun takePress(): Boolean { val at = pressedAt; pressedAt = 0; return at != 0L && SystemClock.uptimeMillis() - at <= 1_500 }
}

/** The pages of a conversation. One opens as it comes into sight, and the last few stay open, so one that is scrolled back to is as the person left it. */
internal class ConnectorPages(private val model: ConversationModel) {
    private val scope = CoroutineScope(Dispatchers.Main.immediate + SupervisorJob())
    var expanded by mutableStateOf<OpenPage?>(null); private set
    private val open = LinkedHashMap<String, OpenPage>()
    private val heights = HashMap<String, Int>()
    /** Counts each time a page became another height: a conversation read at its end stays there. */
    var grown by mutableIntStateOf(0); private set
    private val stood = HashMap<String, Int>()
    /** How high a page's row stands. A page says its height before the row has it, and the name under it comes without a word: the end is kept once the row stands so. */
    fun stands(call: String, height: Int) { if ((stood.put(call, height) ?: height) != height) grown++ }
    /** The one that has the keyboard is being touched. */
    val typedInto get() = open.values.any { it.web?.let { w -> w.touched && w.isFocused } == true }
    fun page(call: String): OpenPage {
        open.remove(call)?.let { open[call] = it; return it }
        val page = OpenPage(heights[call] ?: 96, { grown++ }, scope, { model.openPage(call) }, { message, pressed -> model.pageMessage(call, message, pressed) })
        page.onExpand = { expanded = it }
        open[call] = page
        if (open.size > KEPT) open.entries.firstOrNull { !it.value.larger && it.value.inSight == 0 && it.key != call }?.let { old -> heights[old.key] = old.value.height; open.remove(old.key); old.value.close() }
        return page
    }
    fun close() { scope.cancel(); open.values.forEach { it.close() }; open.clear() }
    companion object { const val KEPT = 4 }
}
internal val LocalConnectorPages = staticCompositionLocalOf<ConnectorPages?> { null }
/** Asks the bot or agent for a page that can't be shown any more. */
internal val LocalAskForPage = staticCompositionLocalOf<suspend (String) -> Boolean> { { false } }

@Composable
internal fun rememberConnectorPages(model: ConversationModel): ConnectorPages {
    val pages = remember(model) { ConnectorPages(model) }
    DisposableEffect(pages) { onDispose { pages.close() } }
    return pages
}

/** A page in its place in the conversation: as wide as the bubbles may be, as high as it asks, with the rim of a reply's other parts and whose it is under it. */
@Composable
internal fun ConnectorPageRow(sent: SentPage, ask: suspend (String) -> Boolean) {
    val pages = LocalConnectorPages.current ?: return
    val c = MossTheme.colors
    val context = LocalContext.current
    val uri = LocalUriHandler.current
    val page = remember(pages, sent.call) { pages.page(sent.call) }
    val scope = rememberCoroutineScope()
    var asked by remember(sent.call) { mutableStateOf(false) }
    val from = sent.from.ifEmpty { page.from }
    page.open = { runCatching { uri.openUri(it) } }
    DisposableEffect(page) { page.inSight++; onDispose { page.inSight-- } }
    LaunchedEffect(page) { page.start(context, c) }
    LaunchedEffect(page, c, PhoneWords.choice, LocalConfiguration.current) { page.themed(c) }
    if (!page.larger) page.review?.let { ReviewSheet(it) }
    Column(Modifier.fillMaxWidth().onSizeChanged { pages.stands(sent.call, it.height) }, verticalArrangement = Arrangement.spacedBy(4.dp)) {
        if (page.state == OpenPage.State.Gone) {
            Row(Modifier.bubbleRim().padding(horizontal = 16.dp, vertical = 11.dp), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(phoneText("The page can’t be shown now."), style = MossType.footnote, color = c.secondary, modifier = Modifier.weight(1f, fill = false))
                if (!asked) Text(phoneText("Ask for it again"), style = MossType.footnote, color = c.text, modifier = Modifier.clickable(role = Role.Button) {
                    asked = true
                    scope.launch { if (!ask(if (from.isEmpty()) "Show me that page again." else "Show me the page from $from again.")) asked = false }
                })
            }
        } else Box(Modifier.fillMaxWidth().height(page.height.dp).clip(BUBBLE_SHAPE).background(c.botBubble).bubbleRim().testTag("connector-page")
            .semantics { if (from.isNotEmpty()) contentDescription = phoneText("Page from {0}", from) }) {
            if (!page.larger) PageWeb(page)
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            if (from.isNotEmpty()) NameText(from, MossType.caption, c.secondary, Modifier.weight(1f).padding(start = 6.dp).testTag("connector-page-from"))
            if (page.canGrow) TextButton(onClick = { page.expand(true) }, modifier = Modifier.testTag("page-larger")) { Text(phoneText("Larger")) }
        }
    }
}

@Composable
internal fun PageWeb(page: OpenPage) {
    page.web?.let { web ->
        key(web) {
            val keys = remember { FocusRequester() }
            DisposableEffect(Unit) {
                val focus: () -> Unit = { keys.requestFocus() }
                web.takesKeys = focus
                onDispose { if (web.takesKeys === focus) web.takesKeys = {} }
            }
            AndroidView(factory = { at -> FrameLayout(at).also {
                (web.parent as? ViewGroup)?.removeView(web)
                web.base.baseContext = at
                it.addView(web)
            } }, onRelease = {
                if (web.parent === it) { it.removeView(web); web.base.baseContext = it.context.applicationContext }
            }, modifier = Modifier.focusRequester(keys).fillMaxSize())
        }
    }
}
