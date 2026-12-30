package com.waifucave.moss.phone.ui

import android.annotation.SuppressLint
import android.app.ActivityManager
import android.content.ComponentCallbacks2
import android.content.Context
import android.content.pm.ApplicationInfo
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.ConnectivityManager
import android.net.Uri
import android.util.Log
import android.util.LruCache
import android.view.MotionEvent
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebMessage
import android.webkit.WebMessagePort
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.waifucave.moss.phone.client.FigureFiles
import com.waifucave.moss.phone.model.Bot
import com.waifucave.moss.phone.model.PageRules
import com.waifucave.moss.phone.model.byteCount
import com.waifucave.moss.phone.vm.BotFigureModel
import com.waifucave.moss.phone.vm.ConversationModel
import com.waifucave.moss.phone.vm.FigurePage
import com.waifucave.moss.phone.vm.FigureSays
import com.waifucave.moss.phone.vm.FigureServer
import java.io.File
import java.util.Base64
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel

private fun step(what: String) { Log.i("MossCharacter", what) }

/** The still picture of a bot's character, as its record brings it: a small picture in the text itself, framed for a circle and clear behind her. */
internal object BotPortraits {
    private val made = LruCache<String, Bitmap>(32)
    /** More than a small picture is none. */
    private const val MOST = 64 * 1024
    fun picture(portrait: String?): Bitmap? {
        if (portrait == null || portrait.length > MOST) return null
        return made.get(portrait) ?: read(portrait)?.also { made.put(portrait, it) }
    }
    fun read(portrait: String): Bitmap? {
        if (portrait.length > MOST || !portrait.startsWith("data:image/")) return null
        val at = portrait.indexOf(";base64,").takeIf { it > 0 } ?: return null
        val bytes = try { Base64.getDecoder().decode(portrait.substring(at + 8)) } catch (_: IllegalArgumentException) { return null }
        val size = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, size)
        if (size.outWidth !in 1..1024 || size.outHeight !in 1..1024) return null
        return BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
    }
}

/** A bot where it stands small, in a list, a notice or a choice: its character's face in a circle, or its own face where it has none. She doesn't move here. */
@Composable
internal fun BotPicture(bot: Bot, mood: FaceMood = FaceMood.idle, size: Dp, modifier: Modifier = Modifier, onRail: Boolean = false) {
    val picture = remember(bot.portrait) { BotPortraits.picture(bot.portrait) }
    if (picture == null) BotFace(bot.name, bot.face, mood, size, modifier, onRail)
    else InCircle(size, modifier.testTag("bot-portrait")) { Image(picture.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop) }
}

/** The characters that stand at the top of a chat now, by their bots. */
internal object CharactersShown {
    val figures = mutableStateMapOf<String, BotFigureModel>()
    fun shows(f: BotFigureModel) { figures[f.bot.id] = f }
    fun leaves(f: BotFigureModel) { if (figures[f.bot.id] === f) figures.remove(f.bot.id) }
}

/** A bot in the side panel. The one whose chat is open moves as at its top: its character is drawn once, there, and this shows the same drawing. Any other's
 *  still picture stands (one more drawing is one more web view with its textures), or the bot's own face. */
@Composable
internal fun BotInPanel(bot: Bot, mood: FaceMood) {
    val figure = CharactersShown.figures[bot.id]
    // (Nothing moves in a panel that is closed.)
    val moves = inFront() && !LocalStill.current && !animationsOff()
    var visible by remember { mutableStateOf(false) }
    if (figure != null) DisposableEffect(figure, moves && visible) {
        val shows = moves && visible
        if (shows) figure.row(true)
        onDispose { if (shows) figure.row(false) }
    }
    Box(Modifier.trackVisibility { visible = it }) {
        val small = figure?.small; val picture = remember(small) { small?.let(BotPortraits::read) }
        if (picture == null) BotPicture(bot, mood, 40.dp, onRail = true)
        else InCircle(40.dp, Modifier.testTag("bot-character-small")) { Image(picture.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop) }
    }
}

/** Her face and a little more, cut to a circle. Nothing is drawn behind her, as nothing is behind a bot's own face. */
@Composable
private fun InCircle(size: Dp, modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    Box(modifier.size(size).clip(CircleShape)) { content() }
}

/** What draws her page: a web view, or a test's own. */
internal val LocalFigurePages = staticCompositionLocalOf<(Context) -> (FigureServer, FigureSays) -> FigurePage> { { context -> { server, says ->
    try { WebFigurePage(context, server, says) } catch (e: Exception) { step("no web view here: ${e.javaClass.simpleName}"); throw e }
} } }
/** Whether the way to the environment is paid for by what comes. */
internal val LocalFigureMetered = staticCompositionLocalOf<(Context) -> Boolean> { { context -> isMetered(context) } }

@SuppressLint("MissingPermission") // The engine's part asks for it.
private fun isMetered(context: Context) = runCatching { context.getSystemService(ConnectivityManager::class.java).isActiveNetworkMetered }.getOrDefault(false)

/** What the person said of each character on mobile data. */
private class KeptWords(context: Context) : BotFigureModel.Words {
    private val kept = context.applicationContext.getSharedPreferences("characters", Context.MODE_PRIVATE)
    override fun of(key: String) = if (kept.contains(key)) kept.getBoolean(key, false) else null
    override fun keep(key: String, yes: Boolean) { kept.edit().putBoolean(key, yes).apply() }
}

/** The character of the chat's bot: asked for as the chat opens and when its record changed; gone with the chat. */
@Composable
internal fun rememberCharacter(bot: Bot, model: ConversationModel): BotFigureModel {
    val context = LocalContext.current
    // (On the main thread whatever drives the screen: a web view is made and spoken to there alone.)
    val scope = remember { CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate) }
    val pages = LocalFigurePages.current; val metered = LocalFigureMetered.current
    val figure = remember(bot.id, model) {
        val memory = ActivityManager.MemoryInfo().also { context.getSystemService(ActivityManager::class.java).getMemoryInfo(it) }
        val small = context.getSystemService(ActivityManager::class.java).isLowRamDevice || memory.totalMem in 1 until BotFigureModel.LEAST_MEMORY
        BotFigureModel(bot, model.engine, FigureFiles(File(context.cacheDir, "reply-files/characters")), scope, { metered(context) }, KeptWords(context), fits = !small, make = pages(context))
    }
    DisposableEffect(figure) {
        figure.costs = { ms, size -> step("a copy for the panel: ${"%.2f".format(java.util.Locale.ROOT, ms)} ms, $size bytes") }
        CharactersShown.shows(figure)
        val low = object : ComponentCallbacks2 {
            override fun onConfigurationChanged(c: Configuration) {}
            @Deprecated("The system still calls it") override fun onLowMemory() = figure.shed()
            // (Only while the app is in front: what the system says of an app that was put away is not about her.)
            @Suppress("DEPRECATION") override fun onTrimMemory(level: Int) { if (level == ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL) figure.shed() }
        }
        context.registerComponentCallbacks(low)
        onDispose { context.unregisterComponentCallbacks(low); CharactersShown.leaves(figure); figure.close() }
    }
    DisposableEffect(scope) { onDispose { scope.cancel() } }
    LaunchedEffect(figure, bot.portrait, model.characterRevision) { figure.open() }
    val state = figure.state
    LaunchedEffect(state::class) { step("now: ${state::class.simpleName}") }
    return figure
}

/** What stands at the top of a bot's chat: its character, alive, where it has one and this phone can draw her; until then her still picture, or the bot's
 *  face. [face]: what is asked of the bot's own face, where that is what stands. */
@Composable
internal fun BotHead(bot: Bot, mood: FaceMood, size: Dp, figure: BotFigureModel, face: Modifier) {
    val state = figure.state; val stands = state == BotFigureModel.State.Stands
    val front = inFront(); val still = LocalStill.current; val calm = animationsOff(); val saves = savesBattery(); val dark = MossTheme.colors.dark
    var visible by remember { mutableStateOf(true) }
    // A page that lies over her stops her, as it does a bot's own face (`FaceCover`).
    val window = LocalView.current; var place by remember { mutableStateOf(Rect.Zero) }
    val covered by remember(window) { derivedStateOf { FaceCover.covers(window.rootView, place) } }
    // (Before the page begins, so its first picture is the right one.)
    LaunchedEffect(figure, dark) { figure.themed(dark) }
    LaunchedEffect(figure, mood) { figure.moves(mood.name) }
    LaunchedEffect(figure, front, still, calm, saves, visible, covered) { figure.rests(BotFigureModel.Rest(hidden = !front || !visible || covered, saves = saves, still = still, calm = calm)) }
    Box(Modifier.size(size).trackVisibility { visible = it }.onGloballyPositioned { place = it.onScreen(window) }) {
        // One that can't be drawn here leaves her still picture or the bot's face, never an empty place.
        if (!stands) { if (showsPortrait(bot, figure)) BotPicture(bot, size = size) else BotFace(bot.name, bot.face, mood, size, face) }
        (figure.page as? WebFigurePage)?.let { page ->
            // (Never quite clear before she stands: a web view that isn't drawn gets no frames, and what waits for one never begins.)
            val pose = figure.held; val held = remember(pose) { pose?.let(BotPortraits::read) }
            if (held != null) InCircle(size, Modifier.testTag("bot-character-held")) { Image(held.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop) }
            InCircle(size, Modifier.alpha(if (stands) 1f else 0.01f).drawWithContent { if (held == null) drawContent() }.testTag("bot-character")) {
                key(page) { AndroidView(factory = { FrameLayout(it).also { at -> (page.web.parent as? ViewGroup)?.removeView(page.web); at.addView(page.web) } }, onRelease = { it.removeAllViews() }, modifier = Modifier.fillMaxSize()) }
            }
        } ?: if (stands) Box(Modifier.size(size).testTag("bot-character")) else Unit
    }
    (state as? BotFigureModel.State.Asks)?.let { ask ->
        val c = MossTheme.colors
        AlertDialog(onDismissRequest = { figure.decide(false) }, containerColor = c.card, title = { Text(phoneText("Get it on mobile data?")) }, text = { Text(phoneText("{0} is {1}.", ask.name, byteCount(ask.size))) },
            confirmButton = { TextButton(onClick = { figure.decide(true) }) { Text(phoneText("Get it"), color = c.text) } },
            dismissButton = { TextButton(onClick = { figure.decide(false) }) { Text(phoneText("Not now"), color = c.text) } })
    }
}
/** Whether the bot's own face is not what stands now: her picture or she herself does. */
@Composable
internal fun showsPortrait(bot: Bot, figure: BotFigureModel): Boolean {
    val picture = remember(bot.portrait) { BotPortraits.picture(bot.portrait) }
    return figure.state == BotFigureModel.State.Stands || picture != null
}

/** Her page in a web view of its own: nothing kept, no camera, microphone or place, no network, and no file but those the server names. */
internal class WebFigurePage(context: Context, private val server: FigureServer, private val says: FigureSays) : FigurePage {
    private var port: WebMessagePort? = null
    private var closed = false

    // Scripts: the one module the environment gave with her, under this document's policy. Nothing of the app is put into its reach.
    @SuppressLint("SetJavaScriptEnabled")
    val web: WebView = object : WebView(context) {
        // A press on her is a press on the chat's title.
        override fun dispatchTouchEvent(e: MotionEvent) = false
    }.apply {
        layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        setBackgroundColor(android.graphics.Color.TRANSPARENT)
        isVerticalScrollBarEnabled = false; isHorizontalScrollBarEnabled = false; overScrollMode = WebView.OVER_SCROLL_NEVER
        isFocusable = false; importantForAccessibility = WebView.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        settings.apply {
            javaScriptEnabled = true
            allowFileAccess = false; allowContentAccess = false; domStorageEnabled = false; setGeolocationEnabled(false)
            cacheMode = WebSettings.LOAD_NO_CACHE
            javaScriptCanOpenWindowsAutomatically = false; setSupportMultipleWindows(false); mediaPlaybackRequiresUserGesture = true
        }
        CookieManager.getInstance().setAcceptCookie(false)
        webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) = request.deny()
            override fun onConsoleMessage(m: ConsoleMessage): Boolean {
                // (What a page says is for a test build's log alone.)
                val tests = context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0
                if (m.messageLevel() == ConsoleMessage.MessageLevel.ERROR) step("the page has an error" + if (tests) ": ${m.message().take(200)} (${m.lineNumber()})" else "")
                return true
            }
        }
        webViewClient = object : WebViewClient() {
            // Not on the main thread: it reads nothing that changes.
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
                val url = request.url
                val path = url.path.orEmpty()
                val got = if (url.scheme == "https" && url.host == server.host && (path == "/") == request.isForMainFrame) server.answer(path) else null
                return when (got) {
                    FigureServer.Answer.Document -> WebResourceResponse("text/html", "utf-8", 200, "OK", PageRules.headers + ("Content-Security-Policy" to server.policy), server.document.byteInputStream())
                    is FigureServer.Answer.Of -> runCatching { WebResourceResponse(got.media, null, 200, "OK", PageRules.headers, got.file.inputStream()) }.getOrElse { none() }
                    null -> none()
                }
            }
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
            override fun onPageFinished(view: WebView, url: String) { if (Uri.parse(url).host == server.host) join() }
            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean { step("the web view's program ended"); if (!closed) says.gone(); return true }
        }
        loadUrl(server.start)
    }
    private fun none() = WebResourceResponse("text/plain", "utf-8", 404, "Not there", PageRules.headers, ByteArray(0).inputStream())

    /** The page gets its port: the one way between it and the app. */
    private fun join() {
        if (port != null || closed) return
        val (mine, theirs) = web.createWebMessageChannel()
        port = mine
        step("the page is up")
        mine.setWebMessageCallback(object : WebMessagePort.WebMessageCallback() {
            override fun onMessage(port: WebMessagePort, message: WebMessage) { if (!closed) message.data?.let(says.heard) }
        })
        web.postWebMessage(WebMessage("", arrayOf(theirs)), Uri.parse("https://" + server.host))
    }
    override fun tell(message: String) { if (!closed) port?.postMessage(WebMessage(message)) }
    override fun paused(on: Boolean) { if (!closed) { if (on) web.onPause() else web.onResume() } }
    override fun close() {
        if (closed) return
        closed = true
        port?.close(); port = null
        (web.parent as? ViewGroup)?.removeView(web); web.stopLoading(); web.clearCache(true); web.destroy()
    }
}
