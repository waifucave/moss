package com.waifucave.moss.phone.ui

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.SurfaceTexture
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.view.Surface
import android.view.TextureView
import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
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
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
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
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal enum class ZoomKind { Picture, Film }
private val FILMS = setOf("mp4", "m4v", "mov", "webm", "mkv", "3gp", "avi")
private val PICTURES = setOf("png", "jpg", "jpeg", "gif", "webp", "heic", "heif", "avif", "bmp")
/** Null for a file that is neither a picture nor a film: it opens as files do. */
internal fun zoomKind(name: String, picture: Boolean = false): ZoomKind? = name.substringAfterLast('.', "").lowercase().let {
    if (it in FILMS) ZoomKind.Film else if (it in PICTURES || picture && it != "svg") ZoomKind.Picture else null
}

/**
 * A picture or a film to show whole. [id] is the one its place on the page carries ([zoomPlace]): it grows out of it and goes back into it. [small] stands
 * there already: shown at once, until the file itself is here. [kept] and [key]: who gets it, and by what it is told there.
 */
internal class ZoomedFile(val id: String, val name: String, val kind: ZoomKind, val small: Bitmap?, val kept: KeptFiles? = null, val key: String = "", val fetch: suspend () -> File?) {
    companion object { fun place(file: Int, message: String) = "$message/file$file" }
}

/** What fills the window now, and where on the page each picture and film stands. */
internal class FileZoom {
    var shown by mutableStateOf<ZoomedFile?>(null)
    internal class Place(val at: Rect, val radius: Float)
    internal val places = HashMap<String, Place>()
}
internal val LocalFileZoom = staticCompositionLocalOf<FileZoom?> { null }

/** Where a picture or a film stands. While it is shown whole its place is empty. */
@Composable
internal fun Modifier.zoomPlace(id: String, radius: Dp): Modifier {
    val zoom = LocalFileZoom.current ?: return this
    val round = with(LocalDensity.current) { radius.toPx() }
    DisposableEffect(zoom, id) { onDispose { zoom.places.remove(id) } }
    return onGloballyPositioned { zoom.places[id] = FileZoom.Place(Rect(it.positionInRoot(), Size(it.size.width.toFloat(), it.size.height.toFloat())), round) }
        .graphicsLayer { alpha = if (zoom.shown?.id == id) 0f else 1f }
}

/** Pictures and films of what is in here open over all of it, out of their place, and go back by the cross, the way back or a drag down. The iPhone's `FileZoom`. */
@Composable
internal fun ZoomsFiles(content: @Composable () -> Unit) {
    val zoom = remember { FileZoom() }
    CompositionLocalProvider(LocalFileZoom provides zoom) {
        Box(Modifier.fillMaxSize()) {
            val shown = zoom.shown
            // (A screen reader reads what is in front alone.)
            Box(if (shown == null) Modifier.fillMaxSize() else Modifier.fillMaxSize().clearAndSetSemantics { }) { content() }
            if (shown != null) key(shown.id) { ZoomedPage(shown, zoom.places[shown.id]) { zoom.shown = null } }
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

@Composable
private fun ZoomedPage(file: ZoomedFile, from: FileZoom.Place?, gone: () -> Unit) {
    val c = MossTheme.colors
    val context = LocalContext.current
    val focus = LocalFocusManager.current
    val scope = rememberCoroutineScope()
    val still = LocalStill.current || animationsOff()
    var room by remember { mutableStateOf(IntSize.Zero) }
    // 0: in its place; 1: whole.
    val out = remember { Animatable(if (still) 1f else 0f) }
    var closing by remember { mutableStateOf(false) }
    // How the person holds it: dragged while whole; bigger, and moved about, by two fingers.
    var drag by remember { mutableStateOf(Offset.Zero) }
    var bigger by remember { mutableFloatStateOf(1f) }
    var moved by remember { mutableStateOf(Offset.Zero) }
    var here by remember { mutableStateOf<File?>(null) }
    var whole by remember { mutableStateOf<Bitmap?>(null) }
    var film by remember { mutableStateOf<Film?>(null) }
    var lost by remember { mutableStateOf<String?>(null) }
    // A press leaves the picture or the film alone on black.
    var alone by remember { mutableStateOf(false) }

    fun close() {
        if (closing) return
        closing = true
        film?.pause()
        scope.launch {
            if (!still) {
                if (bigger > 1f) launch { val b = bigger; val m = moved; Animatable(1f).animateTo(0f, tween(180)) { bigger = 1f + (b - 1f) * value; moved = m * value } }
                out.animateTo(0f, tween(240, easing = FastOutSlowInEasing))
            }
            gone()
        }
    }
    BackHandler { close() }
    LaunchedEffect(Unit) { focus.clearFocus(); if (!still) out.animateTo(1f, tween(280, easing = FastOutSlowInEasing)) }
    LaunchedEffect(Unit) {
        val got = file.fetch()
        // Stopped, or not wanted over mobile data: there is nothing to show. Else why it didn't come stands here.
        if (got == null) { val why = file.kept?.refused?.get(file.key); if (why == null) close() else lost = why; return@LaunchedEffect }
        if (file.kind == ZoomKind.Film) film = Film(got) else {
            whole = withContext(Dispatchers.IO) { wholePicture(got) }
            if (whole == null && file.small == null) lost = phoneText("This picture can’t be shown here.")
        }
        here = got
    }
    DisposableEffect(Unit) { onDispose { film?.end() } }
    val picture = whole ?: file.small
    val shape = film?.size?.takeIf { it != IntSize.Zero }?.let { Size(it.width.toFloat(), it.height.toFloat()) } ?: picture?.let { Size(it.width.toFloat(), it.height.toFloat()) } ?: Size(16f, 9f)
    val ground by animateFloatAsState(if (alone) 1f else 0f, label = "alone")

    Box(Modifier.fillMaxSize().onSizeChanged { room = it }.testTag("zoom")
        .pointerInput(Unit) {
            detectTapGestures(onTap = { alone = !alone }, onDoubleTap = { at ->
                if (file.kind == ZoomKind.Film) return@detectTapGestures
                val middle = Offset(size.width / 2f, size.height / 2f)
                if (bigger > 1.01f) { bigger = 1f; moved = Offset.Zero } else { bigger = 2.5f; moved = held((middle - at) * 1.5f, 2.5f, size, shape) }
            })
        }
        .pointerInput(shape) {
            awaitEachGesture {
                awaitFirstDown(requireUnconsumed = false)
                var way = Offset.Zero; var takes = false
                do {
                    val event = awaitPointerEvent()
                    val by = event.calculateZoom(); val pan = event.calculatePan()
                    if (event.changes.any { it.isConsumed }) continue
                    way += pan
                    if (!takes) takes = event.changes.size > 1 || way.getDistance() > viewConfiguration.touchSlop
                    if (!takes || closing) continue
                    if (file.kind == ZoomKind.Picture && (event.changes.size > 1 || bigger > 1.01f)) {
                        bigger = (bigger * by).coerceIn(0.6f, 5f)
                        moved = held(moved * by + pan, bigger, size, shape)
                    } else drag += pan
                    event.changes.forEach { if (it.positionChanged()) it.consume() }
                } while (event.changes.any { it.pressed })
                // Pinched small or dragged down far enough it goes back into its place.
                if (bigger < 0.85f || drag.y > size.height * 0.12f) close()
                else {
                    if (bigger < 1f) { bigger = 1f; moved = Offset.Zero }
                    if (drag != Offset.Zero) { val d = drag; scope.launch { if (still) drag = Offset.Zero else Animatable(1f).animateTo(0f, tween(180)) { drag = d * value } } }
                }
            }
        }) {
        Box(Modifier.fillMaxSize().graphicsLayer { alpha = out.value * (1f - (drag.y / size.height.coerceAtLeast(1f)).coerceIn(0f, 0.7f)) }.background(c.background).background(Color.Black.copy(alpha = ground)))
        if (room != IntSize.Zero) Box(Modifier.layout { measurable, _ ->
            val to = wholeIn(Size(room.width.toFloat(), room.height.toFloat()), shape)
            // (With no place left on the page it comes out of the middle.)
            val at = lerp(from?.at ?: Rect(to.center, minOf(to.width, to.height) / 3), to, out.value).translate(drag * out.value)
            val placed = measurable.measure(Constraints.fixed(at.width.roundToInt().coerceAtLeast(1), at.height.roundToInt().coerceAtLeast(1)))
            layout(room.width, room.height) { placed.place(at.left.roundToInt(), at.top.roundToInt()) }
        }.graphicsLayer {
            scaleX = bigger; scaleY = bigger; translationX = moved.x; translationY = moved.y
            if (from == null) alpha = out.value
            if (out.value < 1f) { this.shape = RoundedCornerShape((from?.radius ?: 0f) * (1f - out.value)); clip = true }
        }.semantics { contentDescription = (if (file.kind == ZoomKind.Film) phoneText("Film: ") else phoneText("Picture: ")) + file.name }) {
            if (picture != null) Image(picture.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
            else if (film == null) Box(Modifier.fillMaxSize().background(c.softButton))
            film?.let { FilmPicture(it, Modifier.fillMaxSize()) }
        }
        val waits = here == null && lost == null || film?.ready == false && film?.failed == false
        if (waits && !closing) Box(Modifier.align(Alignment.Center).size(52.dp).background(Color.Black.copy(alpha = 0.45f), CircleShape), contentAlignment = Alignment.Center) {
            val coming = file.kept?.coming?.get(file.key)
            val part = coming?.size?.takeIf { it > 0 }?.let { coming.got.toFloat() / it }
            if (part != null) CircularProgressIndicator({ part.coerceIn(0.03f, 1f) }, Modifier.size(26.dp), Color.White, strokeWidth = 2.dp, trackColor = Color.White.copy(alpha = 0.3f))
            else CircularProgressIndicator(Modifier.size(26.dp), Color.White, strokeWidth = 2.dp)
        }
        lost?.let { Text(it, Modifier.align(Alignment.Center).padding(24.dp).background(Color.Black.copy(alpha = 0.6f), RoundedCornerShape(20.dp)).padding(horizontal = 16.dp, vertical = 12.dp), color = Color.White, style = MossType.line, textAlign = TextAlign.Center) }

        if (!alone && !closing) {
            Row(Modifier.fillMaxWidth().graphicsLayer { alpha = out.value }.statusBarsPadding().displayCutoutPadding().padding(horizontal = 16.dp, vertical = 6.dp)) {
                Sign(MossIcon.Close, phoneText("Close"), "zoom-close") { close() }
                Spacer(Modifier.weight(1f))
                here?.let { got -> remember(got) { sharing(context, got) }?.let { send -> Sign(MossIcon.Share, phoneText("Share"), "zoom-share") { runCatching { context.startActivity(send) } } } }
            }
            film?.takeIf { it.ready }?.let { FilmBar(it, Modifier.align(Alignment.BottomCenter).graphicsLayer { alpha = out.value }) }
        }
        // What this phone can't play another app may.
        if (film?.failed == true) LaunchedEffect(film) { here?.let { view(context, it, false) }; close() }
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
internal fun wholePicture(file: File): Bitmap? = runCatching {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(file.path, bounds)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
    var by = 1
    while (maxOf(bounds.outWidth, bounds.outHeight) / by > 4096) by *= 2
    val picture = BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = by }) ?: return null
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
internal class Film(file: File) {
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

    init {
        player.setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MOVIE).build())
        player.setOnVideoSizeChangedListener { _, width, height -> if (width > 0 && height > 0) size = IntSize(width, height) }
        player.setOnPreparedListener { length = it.duration.coerceAtLeast(0); ready = true; play() }
        player.setOnCompletionListener { runs = false; at = length }
        player.setOnErrorListener { _, _, _ -> failed = true; runs = false; true }
        try { player.setDataSource(file.path); player.prepareAsync() } catch (_: Exception) { failed = true }
    }
    fun on(surface: Surface?) { if (!over) player.setSurface(surface) }
    private fun play() { if (over) return; player.start(); runs = true }
    fun pause() { if (over || !runs) return; player.pause(); runs = false }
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
        Slider(film.at.coerceIn(0, film.length).toFloat(), { film.hold(it.roundToInt()) }, Modifier.weight(1f).semantics { contentDescription = phoneText("Place in the film"); stateDescription = phoneText("At {0} of {1}", filmClock(film.at), filmClock(film.length)) }, valueRange = 0f..film.length.coerceAtLeast(1).toFloat(), onValueChangeFinished = { film.letGo() },
            colors = SliderDefaults.colors(thumbColor = c.text, activeTrackColor = c.text, inactiveTrackColor = c.stroke))
        Text("-" + filmClock(film.length - film.at), color = c.text, style = MossType.footnote)
    }
}
internal fun filmClock(ms: Int): String { val all = (ms / 1000).coerceAtLeast(0); return "${all / 60}:" + (all % 60).toString().padStart(2, '0') }
