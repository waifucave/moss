package com.waifucave.moss.phone.ui

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.SurfaceTexture
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.media.MediaRouter2
import android.os.Build
import android.view.Surface
import android.view.TextureView
import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.geometry.lerp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChanged
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.FileProvider
import com.waifucave.moss.phone.vm.KeptFiles
import java.io.File
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal enum class ZoomKind { Picture, Film, Sound }
private val SOUNDS = setOf("aiff", "mp3", "m4a", "aac", "wav", "flac", "oga", "ogg", "opus", "amr", "mid", "midi")
private val FILMS = setOf("mp4", "m4v", "mov", "webm", "mkv", "3gp", "avi")
private val PICTURES = setOf("png", "jpg", "jpeg", "gif", "webp", "heic", "heif", "avif", "bmp")
/** Null for a file that is neither a picture nor a film: it opens as files do. */
internal fun zoomKind(name: String, picture: Boolean = false): ZoomKind? = name.substringAfterLast('.', "").lowercase().let {
    if (it in FILMS) ZoomKind.Film else if (it in SOUNDS) ZoomKind.Sound else if (it in PICTURES || picture && it != "svg") ZoomKind.Picture else null
}

/**
 * A picture or a film to show whole. [id] is the one its place on the page carries ([zoomPlace]): it grows out of it and goes back into it. [small] stands
 * there already: shown at once, until the file itself is here; [look] brings it for one that was never in sight. [kept] and [key]: who gets it, and by
 * what it is told there.
 */
internal class ZoomedFile(val id: String, val name: String, val kind: ZoomKind, val small: () -> Bitmap?, val kept: KeptFiles? = null, val key: String = "", val look: (suspend () -> Bitmap?)? = null, val staged: Boolean = false, val fetch: suspend () -> File?) {
    companion object {
        fun place(file: Int, message: String) = "$message/file$file"
        fun place(file: com.waifucave.moss.phone.model.ChatReplyFile, message: com.waifucave.moss.phone.model.ChatMessage) = place(file.n, file.of ?: message.rowId)
        /** The message's row such a place stands in. */
        fun row(place: String): String? = place.substringBeforeLast("/file", "").ifEmpty { null }
    }
}

/**
 * What the shown one stands among, for who swipes on: every picture and film a press would open now, in the page's order. Read anew each time: the list may
 * grow, be read again or lose one meanwhile. [more] reads on past the first (true) or the last of them until another is there; [bring] moves the page to the
 * place of one that isn't laid out.
 */
internal class ZoomRow(val files: () -> List<ZoomedFile> = { emptyList() }, val more: (suspend (Boolean) -> Unit)? = null, val bring: (suspend (ZoomedFile) -> Unit)? = null,
    /** The page has gone to the place of the one shown. */
    val moved: () -> Unit = {})

/** What fills the window now, and where on the page each picture and film stands. */
internal class FileZoom {
    /** The one the person looks at: another as they swipe on. */
    var shown by mutableStateOf<ZoomedFile?>(null); private set
    /** The one that was pressed: a film of it plays at once. */
    var pressed: String? = null; private set
    var row = ZoomRow(); private set
    @OptIn(ExperimentalFoundationApi::class)
    internal class Place(val at: Rect, val radius: Float, val bring: BringIntoViewRequester)
    internal val places = HashMap<String, Place>()
    fun show(file: ZoomedFile, among: ZoomRow = ZoomRow()) { row = among; pressed = file.id; shown = file }
    fun close() { shown = null }
    /** The person stands on another one: the page goes to its place, so that it goes back there. */
    @OptIn(ExperimentalFoundationApi::class)
    suspend fun turned(file: ZoomedFile) {
        if (shown == null || shown?.id == file.id) return
        shown = file
        if (places[file.id] == null) {
            row.bring?.invoke(file)
            repeat(4) { if (places[file.id] == null) withFrameNanos { } }
        }
        places[file.id]?.bring?.bringIntoView()
        row.moved()
    }
}
internal val LocalFileZoom = staticCompositionLocalOf<FileZoom?> { null }

/** Where a picture or a film stands. While it is shown whole its place is empty. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun Modifier.zoomPlace(id: String, radius: Dp): Modifier {
    val zoom = LocalFileZoom.current ?: return this
    val round = with(LocalDensity.current) { radius.toPx() }
    val bring = remember(id) { BringIntoViewRequester() }
    DisposableEffect(zoom, id) { onDispose { if (zoom.places[id]?.bring === bring) zoom.places.remove(id) } }
    return bringIntoViewRequester(bring).onGloballyPositioned { zoom.places[id] = FileZoom.Place(Rect(it.positionInRoot(), Size(it.size.width.toFloat(), it.size.height.toFloat())), round, bring) }
        .graphicsLayer { alpha = if (zoom.shown?.id == id) 0f else 1f }
}

/**
 * Pictures and films of what is in here open over all of it, out of their place, and go back by the cross, the way back or a drag down. A swipe goes on to
 * the next one, which then goes back into its own place. The iPhone's `FileZoom`.
 */
@Composable
internal fun ZoomsFiles(content: @Composable () -> Unit) {
    val zoom = remember { FileZoom() }
    CompositionLocalProvider(LocalFileZoom provides zoom) {
        Box(Modifier.fillMaxSize()) {
            val open = zoom.shown != null
            // (A screen reader reads what is in front alone.)
            Box(if (!open) Modifier.fillMaxSize() else Modifier.fillMaxSize().clearAndSetSemantics { }) { content() }
            if (open) ZoomedFiles(zoom)
        }
    }
}

/** The sign on a film's picture. */
@Composable
internal fun PlaySign(modifier: Modifier = Modifier, side: Dp = 52.dp) =
    Box(modifier.size(side).background(Color.Black.copy(alpha = 0.45f), CircleShape), contentAlignment = Alignment.Center) { Icon(MossIcon.Play.vector, null, Modifier.size(side * 0.42f), tint = Color.White) }

/** The whole of a picture of this shape in [room], in the middle. */
internal fun wholeIn(room: Size, shape: Size): Rect {
    if (shape.width <= 0f || shape.height <= 0f) return Rect(Offset.Zero, room)
    val by = minOf(room.width / shape.width, room.height / shape.height)
    val size = Size(shape.width * by, shape.height * by)
    return Rect(Offset((room.width - size.width) / 2, (room.height - size.height) / 2), size)
}

/** One of them: the picture or film, and how far it is. It is read when the person stands on it, not when it lies beside. */
@Stable
private class ZoomedPage(val file: ZoomedFile) {
    var small by mutableStateOf(file.small()); private set
    var here by mutableStateOf<File?>(null); private set
    var whole by mutableStateOf<Bitmap?>(null); private set
    var film by mutableStateOf<Film?>(null); private set
    var lost by mutableStateOf<String?>(null); private set
    /** It is being got. */
    var comes by mutableStateOf(false); private set
    /** The person didn't want it over mobile data, or stopped it. */
    var left by mutableStateOf(false); private set
    /** How the person holds it: dragged while whole; bigger, and moved about, by two fingers. */
    var drag by mutableStateOf(Offset.Zero)
    var bigger by mutableFloatStateOf(1f)
    var moved by mutableStateOf(Offset.Zero)
    var stands by mutableStateOf(false); private set
    private var job: Job? = null

    val picture get() = whole ?: small
    val shape: Size get() = film?.size?.takeIf { it != IntSize.Zero }?.let { Size(it.width.toFloat(), it.height.toFloat()) } ?: picture?.let { Size(it.width.toFloat(), it.height.toFloat()) } ?: Size(16f, 9f)
    /** Its small picture, for one that lies beside. */
    suspend fun look() { if (picture == null) file.look?.invoke()?.let { small = it } }

    /** The person stands on it: a picture is got; a film only when it was pressed, and then it plays. [gone]: there is nothing to show. */
    fun stand(scope: CoroutineScope, pressed: Boolean, gone: () -> Unit) {
        if (stands) return
        stands = true
        if (here != null || left || !pressed && file.kind != ZoomKind.Picture) return
        // (Who swipes past several gets none of them.)
        get(scope, if (pressed) 0 else 250, if (pressed) gone else null)
    }
    /** Swiped away: a film stops, a picture is whole again, and what isn't here yet is not got any further. */
    fun leave() {
        stands = false
        film?.leave()
        bigger = 1f; moved = Offset.Zero; drag = Offset.Zero
        if (!comes) return
        job?.cancel(); job = null; comes = false
        if (file.kept?.coming?.containsKey(file.key) == true) file.kept.stop(file.key)
    }
    fun end() { leave(); film?.end(); film = null; here = null }
    /** The person asks for it: a film they swiped to, or one they didn't want before. */
    fun press(scope: CoroutineScope) { val film = film; if (film != null) film.press() else if (!comes) { left = false; lost = null; get(scope, 0, null) } }

    private fun get(scope: CoroutineScope, after: Long, gone: (() -> Unit)?) {
        comes = true
        job = scope.launch {
            delay(after)
            val got = file.fetch()
            // Stopped, or not wanted over mobile data: there is nothing to show. Else why it didn't come stands here.
            if (got == null) { val why = file.kept?.refused?.get(file.key); if (why != null) lost = why else if (gone != null) gone() else left = true }
            else {
                if (file.kind != ZoomKind.Picture) film = Film(got, file.kind == ZoomKind.Sound) else {
                    whole = withContext(Dispatchers.IO) { wholePicture(got) }
                    if (picture == null) lost = phoneText("This picture can’t be shown here.")
                }
                here = got
            }
            comes = false
        }
    }
}

/** The one that is shown and those beside it, with the cross, the share sign and a film's bar over them. */
@Composable
private fun ZoomedFiles(zoom: FileZoom) {
    val c = MossTheme.colors
    val context = LocalContext.current
    val focus = LocalFocusManager.current
    val scope = rememberCoroutineScope()
    val still = LocalStill.current || animationsOff()
    var room by remember { mutableStateOf(IntSize.Zero) }
    // 0: in its place; 1: whole.
    val out = remember { Animatable(if (still) 1f else 0f) }
    var closing by remember { mutableStateOf(false) }
    // A press leaves the picture or the film alone on black.
    var alone by remember { mutableStateOf(false) }
    val pages = remember { HashMap<String, ZoomedPage>() }
    // (One that is gone from the list has nothing beside it.)
    val files by remember { derivedStateOf { val row = zoom.row.files(); val shown = zoom.shown; if (shown == null || row.any { it.id == shown.id }) row else listOf(shown) } }
    val pager = rememberPagerState(files.indexOfFirst { it.id == zoom.shown?.id }.coerceAtLeast(0)) { files.size }
    fun page(file: ZoomedFile) = pages.getOrPut(file.id) { ZoomedPage(file) }
    val now = zoom.shown?.let(::page) ?: return

    fun close() {
        if (closing) return
        closing = true
        now.film?.pause()
        scope.launch {
            if (!still) {
                if (now.bigger > 1f) launch { val b = now.bigger; val m = now.moved; Animatable(1f).animateTo(0f, tween(180)) { now.bigger = 1f + (b - 1f) * value; now.moved = m * value } }
                out.animateTo(0f, tween(240, easing = FastOutSlowInEasing))
            }
            zoom.close()
        }
    }
    fun turn(by: Int) { if (!closing && pager.settledPage + by in files.indices) scope.launch { val to = pager.settledPage + by; if (still) pager.scrollToPage(to) else pager.animateScrollToPage(to) } }
    BackHandler { close() }
    Shortcuts(phoneText("Pictures"), listOf(PhoneKey(phoneText("Close"), android.view.KeyEvent.KEYCODE_ESCAPE, 0, ::close),
        PhoneKey(phoneText("Previous"), android.view.KeyEvent.KEYCODE_DPAD_LEFT, 0) { turn(-1) }, PhoneKey(phoneText("Next"), android.view.KeyEvent.KEYCODE_DPAD_RIGHT, 0) { turn(1) },
        PhoneKey(phoneText("Play"), android.view.KeyEvent.KEYCODE_SPACE, 0, now.film?.takeIf { it.ready }?.let { film -> { film.press(); Unit } })), covers = true)
    LaunchedEffect(Unit) { focus.clearFocus(); if (!still) out.animateTo(1f, tween(280, easing = FastOutSlowInEasing)) }
    DisposableEffect(Unit) { onDispose { pages.values.forEach(ZoomedPage::end) } }
    // Where the person has come to: by the page that stands there, for the list may grow before it.
    LaunchedEffect(pager) {
        snapshotFlow { if (closing || pager.isScrollInProgress) null else pager.layoutInfo.visiblePagesInfo.firstOrNull { it.index == pager.currentPage }?.key as? String }
            .filterNotNull().distinctUntilChanged().collectLatest { id -> files.firstOrNull { it.id == id }?.let { zoom.turned(it) } }
    }
    LaunchedEffect(now) {
        for ((id, one) in pages) if (id != now.file.id) one.leave()
        now.stand(scope, zoom.pressed == now.file.id) { close() }
        val at = files.indexOfFirst { it.id == now.file.id }
        val beside = listOfNotNull(files.getOrNull(at - 1), files.getOrNull(at + 1)).map { it.id }
        // Only what lies beside it is kept.
        pages.keys.filter { it != now.file.id && it !in beside }.forEach { pages.remove(it)?.end() }
    }
    // Near the end of what is loaded it is read on. (Once its page is laid out: until then the pager knows only a number, and what comes in before it would move it.)
    suspend fun laidOut() { snapshotFlow { pager.layoutInfo.visiblePagesInfo.isNotEmpty() }.first { it } }
    LaunchedEffect(now, files.size) {
        laidOut()
        val at = files.indexOfFirst { it.id == now.file.id }
        if (at in 0..1) zoom.row.more?.invoke(true)
    }
    LaunchedEffect(now, files.size) {
        laidOut()
        val at = files.indexOfFirst { it.id == now.file.id }
        if (at >= files.size - 2) zoom.row.more?.invoke(false)
    }
    val ground by animateFloatAsState(if (alone) 1f else 0f, label = "alone")

    Box(Modifier.fillMaxSize().onSizeChanged { room = it }.testTag("zoom")) {
        Box(Modifier.fillMaxSize().graphicsLayer { alpha = out.value * (1f - (now.drag.y / size.height.coerceAtLeast(1f)).coerceIn(0f, 0.7f)) }.background(c.background).background(Color.Black.copy(alpha = ground)))
        if (room != IntSize.Zero) HorizontalPager(pager, Modifier.fillMaxSize().testTag("zoom-pages"), key = { files[it].id }, pageSpacing = 20.dp, beyondViewportPageCount = 1, userScrollEnabled = !closing) { index ->
            val file = files.getOrNull(index) ?: return@HorizontalPager
            val one = remember(file.id) { page(file) }
            val stands = file.id == zoom.shown?.id
            LaunchedEffect(one) { one.look() }
            ZoomedPicture(one, if (stands) zoom.places[file.id] else null, room, { if (stands) out.value else 1f }, still, closing, scope, press = { alone = !alone }, close = ::close,
                turns = listOfNotNull(if (index > 0) phoneText("Previous") to { turn(-1) } else null, if (index < files.size - 1) phoneText("Next") to { turn(1) } else null))
        }
        if (!alone && !closing) {
            Row(Modifier.fillMaxWidth().graphicsLayer { alpha = out.value }.statusBarsPadding().displayCutoutPadding().padding(horizontal = 16.dp, vertical = 6.dp)) {
                Sign(MossIcon.Close, phoneText("Close"), "zoom-close") { close() }
                Spacer(Modifier.weight(1f))
                if (now.film != null && Build.VERSION.SDK_INT >= 34) {
                    Sign(MossIcon.Volume, phoneText("Audio output"), "player-routes") {
                        if (!MediaRouter2.getInstance(context).showSystemOutputSwitcher()) {
                            android.widget.Toast.makeText(context, phoneText("Audio output unavailable"), android.widget.Toast.LENGTH_SHORT).show()
                        }
                    }
                    Spacer(Modifier.width(8.dp))
                }
                now.here?.let { got -> remember(got) { sharing(context, got) }?.let { send -> Sign(MossIcon.Share, phoneText("Share"), "zoom-share") { runCatching { context.startActivity(send) } } } }
            }
            now.film?.takeIf { it.ready }?.let { FilmBar(it, Modifier.align(Alignment.BottomCenter).graphicsLayer { alpha = out.value }) }
        }
        // What this phone can't play another app may.
        // A draft's temporary copy has no external viewer URI. Keep the preview and Back available here.
        if (now.film?.failed == true && !now.file.staged) LaunchedEffect(now.film) { now.here?.let { view(context, it, false) }; close() }
    }
}

/** One page: the picture or the film, or how far it is. What a finger does sideways to a whole one is the pager's, as is what goes on past a bigger one's edge. */
@Composable
private fun ZoomedPicture(page: ZoomedPage, from: FileZoom.Place?, room: IntSize, out: () -> Float, still: Boolean, closing: Boolean, scope: CoroutineScope, press: () -> Unit, close: () -> Unit, turns: List<Pair<String, () -> Unit>>) {
    val c = MossTheme.colors
    val file = page.file
    val shape = page.shape
    val closed by rememberUpdatedState(closing); val back by rememberUpdatedState(close); val pressed by rememberUpdatedState(press)
    Box(Modifier.fillMaxSize()
        .pointerInput(page) {
            detectTapGestures(onTap = { pressed() }, onDoubleTap = { at ->
                if (file.kind != ZoomKind.Picture) return@detectTapGestures
                val middle = Offset(size.width / 2f, size.height / 2f)
                if (page.bigger > 1.01f) { page.bigger = 1f; page.moved = Offset.Zero } else { page.bigger = 2.5f; page.moved = held((middle - at) * 1.5f, 2.5f, size, page.shape) }
            })
        }
        .pointerInput(page) {
            awaitEachGesture {
                awaitFirstDown(requireUnconsumed = false)
                var way = Offset.Zero; var takes = false; var passes = false
                do {
                    val event = awaitPointerEvent()
                    val by = event.calculateZoom(); val pan = event.calculatePan()
                    if (passes || event.changes.any { it.isConsumed }) continue
                    way += pan
                    if (!takes && (event.changes.size > 1 || way.getDistance() > viewConfiguration.touchSlop)) {
                        // Sideways it goes on to the next one, a bigger one only at its edge.
                        val sideways = event.changes.size == 1 && abs(way.x) > abs(way.y)
                        val edge = page.bigger <= 1.01f || held(page.moved + Offset(way.x, 0f), page.bigger, size, page.shape).x == page.moved.x
                        if (sideways && edge) { passes = true; continue }
                        takes = true
                    }
                    if (!takes || closed) continue
                    if (file.kind == ZoomKind.Picture && (event.changes.size > 1 || page.bigger > 1.01f)) {
                        page.bigger = (page.bigger * by).coerceIn(0.6f, 5f)
                        page.moved = held(page.moved * by + pan, page.bigger, size, page.shape)
                    } else page.drag += pan
                    event.changes.forEach { if (it.positionChanged()) it.consume() }
                } while (event.changes.any { it.pressed })
                // Pinched small or dragged down far enough it goes back into its place.
                if (page.bigger < 0.85f || page.drag.y > size.height * 0.12f) back()
                else {
                    if (page.bigger < 1f) { page.bigger = 1f; page.moved = Offset.Zero }
                    if (page.drag != Offset.Zero) { val d = page.drag; scope.launch { if (still) page.drag = Offset.Zero else Animatable(1f).animateTo(0f, tween(180)) { page.drag = d * value } } }
                }
            }
        }) {
        Box(Modifier.layout { measurable, _ ->
            val whole = out()
            val to = wholeIn(Size(room.width.toFloat(), room.height.toFloat()), shape)
            // (With no place left on the page it comes out of the middle.)
            val at = lerp(from?.at ?: Rect(to.center, minOf(to.width, to.height) / 3), to, whole).translate(page.drag * whole)
            val placed = measurable.measure(Constraints.fixed(at.width.roundToInt().coerceAtLeast(1), at.height.roundToInt().coerceAtLeast(1)))
            layout(room.width, room.height) { placed.place(at.left.roundToInt(), at.top.roundToInt()) }
        }.graphicsLayer {
            val whole = out()
            scaleX = page.bigger; scaleY = page.bigger; translationX = page.moved.x; translationY = page.moved.y
            if (from == null) alpha = whole
            if (whole < 1f) { this.shape = RoundedCornerShape((from?.radius ?: 0f) * (1f - whole)); clip = true }
        }.semantics {
            contentDescription = (when (file.kind) { ZoomKind.Sound -> phoneText("Sound: "); ZoomKind.Film -> phoneText("Film: "); ZoomKind.Picture -> phoneText("Picture: ") }) + file.name
            customActions = turns.map { (name, turn) -> CustomAccessibilityAction(name) { turn(); true } }
        }) {
            val picture = page.picture
            val original = page.here
            if (picture != null && original != null && (isGif(file.name) || isGif(original.name))) {
                GifPicture(picture.asImageBitmap(), null, Modifier.fillMaxSize(), ContentScale.Crop, original,
                    full = true, enabled = page.stands && !closing, pixels = 4096) { GifInput.Disk(original) }
            } else if (picture != null) Image(picture.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
            else if (page.film == null) Box(Modifier.fillMaxSize().background(c.softButton))
            page.film?.let {
                if (file.kind == ZoomKind.Sound) {
                    Column(Modifier.fillMaxSize().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                        Icon(MossIcon.Waveform.vector, null, Modifier.size(64.dp), tint = c.text)
                        Spacer(Modifier.height(16.dp))
                        Text(file.name, style = MossType.title, color = c.text, textAlign = TextAlign.Center)
                    }
                } else FilmPicture(it, Modifier.fillMaxSize())
            }
        }
        val film = page.film
        if ((page.comes || film?.ready == false && !film.failed) && !closing) Box(Modifier.align(Alignment.Center).size(52.dp).background(Color.Black.copy(alpha = 0.45f), CircleShape), contentAlignment = Alignment.Center) {
            val coming = file.kept?.coming?.get(file.key)
            val part = coming?.size?.takeIf { it > 0 }?.let { coming.got.toFloat() / it }
            if (part != null) CircularProgressIndicator({ part.coerceIn(0.03f, 1f) }, Modifier.size(26.dp), Color.White, strokeWidth = 2.dp, trackColor = Color.White.copy(alpha = 0.3f))
            else CircularProgressIndicator(Modifier.size(26.dp), Color.White, strokeWidth = 2.dp)
        }
        else if (page.lost == null && !closing && page.left) Text(phoneText("Get it"), Modifier.align(Alignment.Center).clip(CircleShape).background(Color.Black.copy(alpha = 0.6f)).clickable(role = Role.Button) { page.press(scope) }.testTag("zoom-get")
            .padding(horizontal = 20.dp, vertical = 14.dp), color = Color.White, style = MossType.line)
        // Swiped to, a film waits for a press.
        else if (page.lost == null && !closing && file.kind != ZoomKind.Picture && film == null) PlaySign(Modifier.align(Alignment.Center).clip(CircleShape).clickable(role = Role.Button) { page.press(scope) }.semantics { contentDescription = phoneText("Play") }.testTag("film-start"), 68.dp)
        val failedDraft = file.staged && film?.failed == true
        val problem = if (failedDraft) phoneText("This phone couldn’t play this file.") else page.lost
        problem?.let { Text(it, Modifier.align(Alignment.Center).then(if (failedDraft) Modifier.testTag("draft-playback-error") else Modifier).padding(24.dp).background(Color.Black.copy(alpha = 0.6f), RoundedCornerShape(20.dp)).padding(horizontal = 16.dp, vertical = 12.dp), color = Color.White, style = MossType.line, textAlign = TextAlign.Center) }
    }
}

/** So far it can be moved about that the window stays full of it. */
private fun held(to: Offset, bigger: Float, room: IntSize, shape: Size): Offset {
    val whole = wholeIn(Size(room.width.toFloat(), room.height.toFloat()), shape)
    val x = maxOf(0f, (whole.width * bigger - room.width) / 2); val y = maxOf(0f, (whole.height * bigger - room.height) / 2)
    return Offset(to.x.coerceIn(-x, x), to.y.coerceIn(-y, y))
}

@Composable
private fun Sign(icon: MossIcon, name: String, tag: String, press: () -> Unit) {
    val c = MossTheme.colors
    Box(Modifier.size(48.dp).shadowed().clip(CircleShape).background(c.messageBox).clickable(role = Role.Button, onClick = press).semantics { contentDescription = name }.testTag(tag), contentAlignment = Alignment.Center) {
        Icon(icon.vector, null, Modifier.size(22.dp), tint = c.text)
    }
}

/** The picture itself, no larger in memory than a screen can show five times bigger. */
internal fun wholePicture(file: File, maxPixels: Int = 4096): Bitmap? = runCatching {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(file.path, bounds)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
    var by = 1
    while (maxOf(bounds.outWidth, bounds.outHeight) / by > maxPixels) by *= 2
    val picture = BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = by }) ?: return null
    if (bounds.outMimeType == "image/gif") return picture
    // As the camera held it.
    val turn = when (android.media.ExifInterface(file.path).getAttributeInt(android.media.ExifInterface.TAG_ORIENTATION, 1)) { 3 -> 180f; 6 -> 90f; 8 -> 270f; else -> 0f }
    if (turn == 0f) picture else Bitmap.createBitmap(picture, 0, 0, picture.width, picture.height, android.graphics.Matrix().apply { postRotate(turn) }, true)
}.getOrNull()

/** Null for one that only this app may read. */
private fun sharing(context: Context, file: File): Intent? = runCatching {
    val uri = FileProvider.getUriForFile(context, context.packageName + ".replyfiles", file)
    val type = android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(file.extension.lowercase()) ?: "*/*"
    Intent.createChooser(Intent(Intent.ACTION_SEND).setType(type).putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION), null)
}.getOrNull()

/** A film that plays: where it is, how long it is. */
@Stable
internal class Film(file: File, val soundOnly: Boolean = false) {
    private val player = MediaPlayer()
    var ready by mutableStateOf(false); private set
    var failed by mutableStateOf(false); private set
    var runs by mutableStateOf(false); private set
    var length by mutableIntStateOf(0); private set
    var at by mutableIntStateOf(0)
    var size by mutableStateOf(IntSize.Zero); private set
    /** The person holds the slider: the film waits, and goes on from there if it ran. */
    private var held = false
    private var ran = false
    private var over = false
    private var startWhenReady = true

    init {
        player.setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(if (soundOnly) AudioAttributes.CONTENT_TYPE_MUSIC else AudioAttributes.CONTENT_TYPE_MOVIE).build())
        player.setOnVideoSizeChangedListener { _, width, height -> if (width > 0 && height > 0) size = IntSize(width, height) }
        player.setOnPreparedListener { length = it.duration.coerceAtLeast(0); ready = true; if (startWhenReady) play() }
        player.setOnCompletionListener { runs = false; at = length }
        player.setOnErrorListener { _, _, _ -> failed = true; runs = false; true }
        try { player.setDataSource(file.path); player.prepareAsync() } catch (_: Exception) { failed = true }
    }
    fun on(surface: Surface?) { if (!over) player.setSurface(surface) }
    private fun play() { if (over) return; player.start(); runs = true }
    fun pause() { startWhenReady = false; if (over || !runs) return; player.pause(); runs = false }
    fun leave() { held = false; ran = false; pause() }
    /** At its end it begins again. */
    fun press() { if (!ready) return; if (runs) pause() else { if (at >= length - 100) go(0); play() } }
    fun hold(to: Int) { if (!held) { held = true; ran = runs; pause() }; at = to; go(to) }
    fun letGo() { held = false; if (ran) play() }
    private fun go(to: Int) { if (over) return; at = to; player.seekTo(to.toLong(), MediaPlayer.SEEK_CLOSEST) }
    fun read() { if (!over && runs && !held) at = player.currentPosition }
    fun end() { if (over) return; over = true; runs = false; player.release() }
}

@Composable
private fun FilmPicture(film: Film, modifier: Modifier) = AndroidView(factory = { context ->
    TextureView(context).apply {
        isOpaque = false
        surfaceTextureListener = object : TextureView.SurfaceTextureListener {
            override fun onSurfaceTextureAvailable(texture: SurfaceTexture, width: Int, height: Int) = film.on(Surface(texture))
            override fun onSurfaceTextureSizeChanged(texture: SurfaceTexture, width: Int, height: Int) {}
            override fun onSurfaceTextureDestroyed(texture: SurfaceTexture): Boolean { film.on(null); return true }
            override fun onSurfaceTextureUpdated(texture: SurfaceTexture) {}
        }
    }
}, modifier = modifier)

/** At a film's foot: play or pause, where it is, and how much is left. */
@Composable
private fun FilmBar(film: Film, modifier: Modifier) {
    val c = MossTheme.colors
    LaunchedEffect(film, film.runs) { while (film.runs) { film.read(); delay(50) } }
    Row(modifier.navigationBarsPadding().padding(horizontal = 16.dp).padding(bottom = 8.dp).widthIn(max = 560.dp).fillMaxWidth().heightIn(min = 56.dp).shadowed().clip(CircleShape).background(c.messageBox).padding(start = 6.dp, end = 18.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Box(Modifier.size(48.dp).clip(CircleShape).clickable(role = Role.Button) { film.press() }.semantics { contentDescription = if (film.runs) phoneText("Pause") else phoneText("Play") }.testTag("film-play"), contentAlignment = Alignment.Center) {
            Icon((if (film.runs) MossIcon.Pause else MossIcon.Play).vector, null, Modifier.size(22.dp), tint = c.text)
        }
        Text(filmClock(film.at), color = c.text, style = MossType.footnote)
        Slider(film.at.coerceIn(0, film.length).toFloat(), { film.hold(it.roundToInt()) }, Modifier.weight(1f).semantics { contentDescription = if (film.soundOnly) phoneText("Playback position") else phoneText("Place in the film"); stateDescription = phoneText("At {0} of {1}", filmClock(film.at), filmClock(film.length)) }, valueRange = 0f..film.length.coerceAtLeast(1).toFloat(), onValueChangeFinished = { film.letGo() },
            colors = SliderDefaults.colors(thumbColor = c.text, activeTrackColor = c.text, inactiveTrackColor = c.stroke))
        Text("-" + filmClock(film.length - film.at), color = c.text, style = MossType.footnote)
    }
}
internal fun filmClock(ms: Int): String { val all = (ms / 1000).coerceAtLeast(0); return "${all / 60}:" + (all % 60).toString().padStart(2, '0') }
