package com.waifucave.moss.phone.ui

import android.graphics.BitmapFactory
import android.view.SurfaceHolder
import android.view.SurfaceView
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.key.KeyEvent
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.input.pointer.PointerInputScope
import androidx.compose.ui.input.pointer.PointerType
import androidx.compose.ui.input.pointer.isPrimaryPressed
import androidx.compose.ui.input.pointer.isSecondaryPressed
import androidx.compose.ui.input.pointer.isTertiaryPressed
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.ScreenDisplaysModel
import com.waifucave.moss.phone.vm.ScreenWatchModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.math.max
import kotlin.math.roundToInt
import kotlin.math.sqrt

/** The longest side a cursor picture keeps: a pointer is a few dozen points, so anything bigger is not one. */
private const val CURSOR_SIDE_MAX = 512

/** One cursor shape's PNG as a picture whose pixels are display points (it is not scaled by the phone's density); `null` when it isn't a small picture. */
suspend fun decodeCursorPng(data: ByteArray): CursorPicture? = withContext(Dispatchers.Default) {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(data, 0, data.size, bounds)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0 || bounds.outWidth > CURSOR_SIDE_MAX || bounds.outHeight > CURSOR_SIDE_MAX) return@withContext null
    val options = BitmapFactory.Options().apply { inScaled = false }
    BitmapFactory.decodeByteArray(data, 0, data.size, options)?.let { CursorPicture(it.asImageBitmap(), it.width, it.height) }
}

/**
 * Settings, Screen: the computer's displays, and the live view of the one the person chooses. `openDisplay` opens that display
 * at once (a picture of the live view); with `opensOnly` the only display's live view opens by itself.
 */
@Composable
fun ScreenFlow(client: EngineClient, computerName: String, openDisplay: Long? = null, opensOnly: Boolean = false, onBack: () -> Unit) {
    val displays = remember(client) { ScreenDisplaysModel(client) }
    var watching by remember { mutableStateOf<ScreenWatchModel?>(null) }
    LaunchedEffect(displays) {
        displays.load()
        if (openDisplay != null) displays.display(openDisplay)?.let { watching = displays.watchModel(it) }
        else if (opensOnly) (displays.state as? ScreenDisplaysModel.State.Loaded)?.displays?.singleOrNull()?.let { watching = displays.watchModel(it) }
    }
    val open = watching
    if (open != null) {
        BackHandler { watching = null }
        ScreenWatchScreen(open, computerName) { watching = null }
    } else {
        ScreenDisplaysScreen(displays, computerName, onOpen = { watching = displays.watchModel(it) }, onBack = onBack)
    }
}

/** The computer's displays; choosing one opens its live view. */
@Composable
fun ScreenDisplaysScreen(model: ScreenDisplaysModel, computerName: String, onOpen: (ComputerDisplay) -> Unit, onBack: () -> Unit) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    Column(Modifier.fillMaxSize().background(c.grouped).systemBarsPadding()) {
        ScreenHeader("Screen", onBack)
        Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            when (val s = model.state) {
                ScreenDisplaysModel.State.Loading -> Box(Modifier.fillMaxWidth().padding(32.dp), contentAlignment = Alignment.Center) {
                    Loading { model.load() }
                }
                is ScreenDisplaysModel.State.Loaded -> {
                    Column(Modifier.fillMaxWidth().background(c.card, RoundedCornerShape(20.dp)).padding(vertical = 4.dp)) {
                        s.displays.forEachIndexed { i, d ->
                            if (i > 0) HorizontalDivider(Modifier.padding(start = 16.dp), color = c.stroke)
                            Row(
                                Modifier.fillMaxWidth().heightIn(min = 52.dp).clickable(role = androidx.compose.ui.semantics.Role.Button) { onOpen(d) }
                                    .padding(horizontal = 16.dp).testTag("screen-display-${d.id}"),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(d.name, style = MossType.body, color = c.text, modifier = Modifier.weight(1f))
                                Text(d.sizeText, style = MossType.body, color = c.secondary)
                            }
                        }
                    }
                    Text(
                        "You see the screen live and can control it with touches and the keyboard. Anyone at $computerName sees what you do.",
                        style = MossType.footnote, color = c.secondary, modifier = Modifier.padding(horizontal = 16.dp),
                    )
                }
                is ScreenDisplaysModel.State.Empty -> ScreenWords(s.words) { scope.launch { model.load() } }
                is ScreenDisplaysModel.State.Failed -> ScreenWords(s.words) { scope.launch { model.load() } }
            }
        }
    }
}

@Composable
private fun ScreenWords(words: String, onRetry: () -> Unit) {
    val c = MossTheme.colors
    Text(words, style = MossType.body, color = c.secondary, modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
    OutlinedButton(onClick = onRetry, modifier = Modifier.heightIn(min = 48.dp).padding(horizontal = 16.dp)) { Text("Try again", color = c.text) }
}

@Composable
internal fun ScreenHeader(title: String, onBack: () -> Unit) {
    val c = MossTheme.colors
    Box(Modifier.fillMaxWidth().height(56.dp).padding(horizontal = 8.dp)) {
        Box(Modifier.align(Alignment.CenterStart)) { RoundButton(MossIcon.ArrowLeft.vector, "Back", onClick = onBack) }
        Text(title, style = MossType.title, color = c.text, modifier = Modifier.align(Alignment.Center).semantics { heading() })
    }
}

/** The live view of one display of the person's computer, with the person's touches and keys going to it. */
@Composable
fun ScreenWatchScreen(model: ScreenWatchModel, computerName: String, onDone: () -> Unit) {
    val c = MossTheme.colors
    var typing by remember { mutableStateOf(false) }
    DisposableEffect(model) {
        model.start()
        // Leaving the screen lets go of every button and key held, then stops the watch.
        onDispose {
            model.stop()
            model.video.release()
        }
    }
    Column(Modifier.fillMaxSize().background(c.background).systemBarsPadding()) {
        ScreenHeader(computerName, onDone)
        Column(Modifier.weight(1f).fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (model.relayed) {
                Text(ScreenWatchModel.relayWords, style = MossType.footnote, color = c.secondary, modifier = Modifier.fillMaxWidth().testTag("screen-relay-note"))
            }
            model.computerNotice?.let {
                Text(it, style = MossType.footnote, color = c.secondary, modifier = Modifier.fillMaxWidth().testTag("screen-notice"))
            }
            val d = model.display
            val aspect = if (d.width > 0 && d.height > 0) (d.width / d.height).toFloat() else 16f / 10f
            Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                Box(
                    Modifier.aspectRatio(aspect).clip(RoundedCornerShape(8.dp)).background(Color.Black).testTag("screen-picture"),
                    contentAlignment = Alignment.Center,
                ) {
                    ScreenPictureArea(model, computerName)
                    ScreenCursor(model)
                    ScreenTouchSurface(model.canControl, Modifier.fillMaxSize()) { g, surface -> model.handle(g, surface) }
                    if (model.canControl) {
                        if (typing) SoftKeys(model) else HardwareKeys(model)
                    }
                }
            }
            ScreenStatus(model)
            ScreenControls(model, typing) { typing = it }
        }
    }
}

@Composable
private fun ScreenPictureArea(model: ScreenWatchModel, computerName: String) {
    @Composable fun said(words: String) {
        Text(words, style = MossType.line, color = Color.White, textAlign = TextAlign.Center, modifier = Modifier.padding(24.dp))
    }
    when (val s = model.state) {
        is ScreenWatchModel.State.Failed -> if (model.framesShown > 0) ScreenPicture(model, computerName) else said(s.words)
        is ScreenWatchModel.State.Ended -> if (model.framesShown > 0) ScreenPicture(model, computerName) else said(s.words)
        ScreenWatchModel.State.Starting -> if (model.framesShown == 0) {
            MossTheme(dark = true) { Connecting(loading = "Opening the screen", retry = { model.retry() }) }
        } else ScreenPicture(model, computerName)
        ScreenWatchModel.State.Live -> ScreenPicture(model, computerName)
    }
}

@Composable
private fun ScreenPicture(model: ScreenWatchModel, computerName: String) {
    if (model.showsVideo) {
        ScreenSurface(model)
    } else {
        model.picture?.image?.let { image ->
            Image(bitmap = image, contentDescription = "Live view of $computerName's screen", contentScale = ContentScale.Fit, modifier = Modifier.fillMaxSize())
        }
    }
}

/**
 * The surface H.264 is drawn on. When the platform makes it the decoder is told and the computer is asked for a keyframe; when
 * it loses it (the app went to the background) everything held is let go.
 */
@Composable
private fun ScreenSurface(model: ScreenWatchModel) {
    AndroidView(
        modifier = Modifier.fillMaxSize(),
        factory = { context ->
            SurfaceView(context).apply {
                holder.addCallback(object : SurfaceHolder.Callback {
                    override fun surfaceCreated(holder: SurfaceHolder) {
                        model.video.attach(holder.surface)
                        model.resume()
                    }
                    override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {}
                    override fun surfaceDestroyed(holder: SurfaceHolder) {
                        model.video.attach(null)
                        model.releaseHeld()
                    }
                })
            }
        },
    )
}

/** The computer's pointer, drawn from its shape at its hotspot, scaled with the picture. */
@Composable
private fun ScreenCursor(model: ScreenWatchModel) {
    Canvas(Modifier.fillMaxSize()) {
        val image = model.cursorShape?.image ?: return@Canvas
        val f = model.cursorFrame(Dim(size.width.toDouble(), size.height.toDouble())) ?: return@Canvas
        drawImage(
            image,
            dstOffset = IntOffset(f.left.roundToInt(), f.top.roundToInt()),
            dstSize = IntSize(max(1, f.width.roundToInt()), max(1, f.height.roundToInt())),
            filterQuality = FilterQuality.High,
        )
    }
}

@Composable
private fun ScreenStatus(model: ScreenWatchModel) {
    val c = MossTheme.colors
    when (val s = model.state) {
        ScreenWatchModel.State.Starting -> Text("Connecting to your environment…", style = MossType.footnote, color = c.secondary)
        ScreenWatchModel.State.Live -> Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(8.dp).background(c.secondary, CircleShape))
            Spacer(Modifier.width(6.dp))
            Text("Live", style = MossType.footnote, color = c.secondary)
        }
        is ScreenWatchModel.State.Ended -> ScreenEnded(model, s.words)
        is ScreenWatchModel.State.Failed -> ScreenEnded(model, s.words)
    }
}

@Composable
private fun ScreenEnded(model: ScreenWatchModel, words: String) {
    val c = MossTheme.colors
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (model.framesShown > 0) Text(words, style = MossType.footnote, color = c.secondary, textAlign = TextAlign.Center)
        OutlinedButton(onClick = { model.retry() }, modifier = Modifier.heightIn(min = 48.dp)) { Text("Watch again", color = c.text) }
    }
}

/** Direct touch, the keyboard and, over it, the keys a software keyboard lacks; a plain line says what the touches do. */
@Composable
private fun ScreenControls(model: ScreenWatchModel, typing: Boolean, setTyping: (Boolean) -> Unit) {
    val c = MossTheme.colors
    if (model.canControl) {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("Direct touch", style = MossType.body, color = c.text)
                Spacer(Modifier.width(8.dp))
                Switch(
                    checked = model.directTouch, onCheckedChange = { model.useDirectTouch(it) },
                    modifier = Modifier.testTag("screen-direct-touch").semantics { contentDescription = "Direct touch" },
                )
                Spacer(Modifier.weight(1f))
                OutlinedButton(onClick = { setTyping(!typing) }, modifier = Modifier.heightIn(min = 48.dp).testTag("screen-keyboard")) {
                    Text(if (typing) "Hide keyboard" else "Keyboard", color = c.text)
                }
            }
            if (typing) {
                // Hardware arrows always point in their physical directions.
                CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        for (k in ScreenKeys.Soft.entries) {
                            val symbol = when (k) {
                                ScreenKeys.Soft.escape, ScreenKeys.Soft.tab -> null
                                ScreenKeys.Soft.left -> MossIcon.ArrowLeft
                                ScreenKeys.Soft.up -> MossIcon.ArrowUp
                                ScreenKeys.Soft.down -> MossIcon.ArrowDown
                                ScreenKeys.Soft.right -> MossIcon.ArrowRight
                            }
                            OutlinedButton(
                                onClick = { model.press(k) },
                                modifier = Modifier.weight(1f).heightIn(min = 48.dp).semantics { contentDescription = k.accessibilityName },
                                contentPadding = PaddingValues(horizontal = 4.dp),
                            ) {
                                if (symbol == null) Text(k.label, color = c.text)
                                else Icon(symbol.vector, null, modifier = Modifier.size(18.dp), tint = c.text)
                            }
                        }
                    }
                }
            }
            Text(
                if (model.directTouch) "Touch where you want to click. Drag with two fingers to scroll."
                else "Drag to move the pointer, tap to click, tap with two fingers to right-click, drag with two fingers to scroll. Hold, then drag, to drag.",
                style = MossType.footnote, color = c.secondary, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth(),
            )
        }
    }
    model.controlNote?.let { Text(it, style = MossType.footnote, color = c.secondary, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth()) }
}

// Touches and the mouse

private fun Offset.pt() = Pt(x.toDouble(), y.toDouble())

private enum class TouchMode { Undecided, Pan, Press, Scroll }

/**
 * The touches and the mouse over the picture, as [ScreenGesture]s in the surface's own pixels: a one-finger tap, a two-finger
 * tap, a one-finger drag, a finger held and then dragged, a two-finger drag, and a mouse's or trackpad's pointer, buttons and
 * wheel. A gesture that is cancelled (the system took the touches, the screen went) is reported as cancelled, so every button
 * held is let go. While the screen can't be driven it takes none.
 */
@Composable
private fun ScreenTouchSurface(active: Boolean, modifier: Modifier, onGesture: (ScreenGesture, Dim) -> Unit) {
    val report by rememberUpdatedState(onGesture)
    Box(
        modifier
            .pointerInput(active) { if (active) watchTouches { g, s -> report(g, s) } }
            .pointerInput(active) { if (active) watchMouse { g, s -> report(g, s) } },
    )
}

private suspend fun PointerInputScope.watchTouches(report: (ScreenGesture, Dim) -> Unit) {
    val slop = viewConfiguration.touchSlop.toDouble()
    val holdMs = viewConfiguration.longPressTimeoutMillis
    fun surface() = Dim(size.width.toDouble(), size.height.toDouble())
    awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = false)
        // A mouse is the other handler's.
        if (down.type == PointerType.Mouse) return@awaitEachGesture
        val startedAt = System.currentTimeMillis()
        val downAt = down.position.pt()
        var mode = TouchMode.Undecided
        var cur = downAt
        var last = downAt
        var lastCentroid: Pt? = null
        var twoStart: Pt? = null
        var scrolled = false
        var twoFingers = false
        try {
            while (true) {
                val event = if (mode == TouchMode.Undecided && !twoFingers) {
                    val wait = startedAt + holdMs - System.currentTimeMillis()
                    val e = if (wait > 0) withTimeoutOrNull(wait) { awaitPointerEvent() } else null
                    if (e == null) {
                        // A finger held still: the next movement drags with the button down.
                        mode = TouchMode.Press
                        last = cur
                        report(ScreenGesture.Press(GesturePhase.began, cur, Pt.zero), surface())
                        continue
                    }
                    e
                } else {
                    awaitPointerEvent()
                }
                val pressed = event.changes.filter { it.pressed }
                if (pressed.isEmpty()) {
                    // Every finger is up.
                    val up = (event.changes.firstOrNull()?.position ?: Offset(cur.x.toFloat(), cur.y.toFloat())).pt()
                    when {
                        mode == TouchMode.Pan -> report(ScreenGesture.Pan(GesturePhase.ended, up, Pt(up.x - last.x, up.y - last.y)), surface())
                        mode == TouchMode.Press -> report(ScreenGesture.Press(GesturePhase.ended, up, Pt(up.x - last.x, up.y - last.y)), surface())
                        twoFingers -> { if (!scrolled && System.currentTimeMillis() - startedAt <= 2 * holdMs) report(ScreenGesture.TwoFingerTap(twoStart ?: up), surface()) }
                        else -> report(ScreenGesture.Tap(up), surface())
                    }
                    event.changes.forEach { it.consume() }
                    break
                }
                if (pressed.size >= 2) {
                    if (!twoFingers) {
                        // A second finger: a drag or a hold in progress ends where it was, and the two fingers scroll.
                        if (mode == TouchMode.Pan) report(ScreenGesture.Pan(GesturePhase.ended, last, Pt.zero), surface())
                        if (mode == TouchMode.Press) report(ScreenGesture.Press(GesturePhase.ended, last, Pt.zero), surface())
                        mode = TouchMode.Scroll
                        twoFingers = true
                        val start = centroid(pressed.map { it.position })
                        twoStart = start
                        lastCentroid = start
                    } else {
                        val now = centroid(pressed.map { it.position })
                        val start = twoStart ?: now
                        if (!scrolled && distance(now, start) > slop) scrolled = true
                        val before = lastCentroid
                        if (scrolled && before != null) {
                            report(ScreenGesture.Scroll(now, now.x - before.x, now.y - before.y), surface())
                            lastCentroid = now
                        }
                    }
                } else if (!twoFingers) {
                    val at = pressed[0].position.pt()
                    cur = at
                    if (mode == TouchMode.Undecided && distance(at, downAt) > slop) {
                        mode = TouchMode.Pan
                        report(ScreenGesture.Pan(GesturePhase.began, at, Pt(at.x - downAt.x, at.y - downAt.y)), surface())
                        last = at
                    } else if (mode == TouchMode.Pan) {
                        report(ScreenGesture.Pan(GesturePhase.changed, at, Pt(at.x - last.x, at.y - last.y)), surface())
                        last = at
                    } else if (mode == TouchMode.Press) {
                        report(ScreenGesture.Press(GesturePhase.changed, at, Pt(at.x - last.x, at.y - last.y)), surface())
                        last = at
                    }
                } else {
                    // One finger left after a two-finger drag: nothing more from this touch.
                    lastCentroid = null
                }
                event.changes.forEach { it.consume() }
            }
        } catch (e: CancellationException) {
            // The system took the touches away, or the screen went: whatever was held is let go.
            report(ScreenGesture.Cancelled, surface())
            throw e
        }
    }
}

private fun centroid(points: List<Offset>): Pt = Pt(points.map { it.x.toDouble() }.average(), points.map { it.y.toDouble() }.average())

private fun distance(a: Pt, b: Pt): Double = sqrt((a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y))

private suspend fun PointerInputScope.watchMouse(report: (ScreenGesture, Dim) -> Unit) {
    fun surface() = Dim(size.width.toDouble(), size.height.toDouble())
    val held = mutableSetOf<ScreenButton>()
    try {
        awaitPointerEventScope {
            while (true) {
                val event = awaitPointerEvent()
                val m = event.changes.firstOrNull { it.type == PointerType.Mouse } ?: continue
                val at = m.position.pt()
                if (event.type == PointerEventType.Scroll) {
                    report(ScreenGesture.Wheel(at, m.scrollDelta.x.toDouble(), m.scrollDelta.y.toDouble()), surface())
                    continue
                }
                val now = buildSet {
                    if (event.buttons.isPrimaryPressed) add(ScreenButton.left)
                    if (event.buttons.isSecondaryPressed) add(ScreenButton.right)
                    if (event.buttons.isTertiaryPressed) add(ScreenButton.middle)
                }
                for (b in ScreenButton.entries) {
                    if (b in now && b !in held) report(ScreenGesture.PointerDown(at, b), surface())
                    if (b in held && b !in now) report(ScreenGesture.PointerUp(at, b), surface())
                }
                // A move with the same buttons held (none: the pointer over the picture; one: a drag where it points).
                if (now == held && (event.type == PointerEventType.Move || event.type == PointerEventType.Enter)) report(ScreenGesture.Hover(at), surface())
                held.clear()
                held.addAll(now)
            }
        }
    } catch (e: CancellationException) {
        if (held.isNotEmpty()) report(ScreenGesture.Cancelled, surface())
        throw e
    }
}

// Keys

private fun handleKey(model: ScreenWatchModel, e: KeyEvent): Boolean {
    val down = when (e.type) {
        KeyEventType.KeyDown -> true
        KeyEventType.KeyUp -> false
        else -> return false
    }
    // A key with no code (Back, Home, the volume) goes to the system as usual.
    return model.hardwareKey(down, e.nativeKeyEvent.keyCode, e.nativeKeyEvent.metaState)
}

/**
 * An invisible view that takes a hardware keyboard's keys while the screen can be driven: each as the computer's virtual key
 * code with the modifiers held. It takes the focus without raising the soft keyboard. Losing the focus lets go of every key
 * held.
 */
@Composable
private fun HardwareKeys(model: ScreenWatchModel) {
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) {
        // After the view is laid out: asking for the focus sooner finds nothing to give it to.
        withFrameNanos { }
        try { focus.requestFocus() } catch (e: Exception) {}
    }
    Box(
        Modifier.size(1.dp).focusRequester(focus)
            .onFocusChanged { if (!it.isFocused) model.cancelKeys() }
            .onPreviewKeyEvent { handleKey(model, it) }
            .focusable(),
    )
}

/** What the zero-width character the hidden field always holds is; the keyboard's typing is read as changes to it. */
private const val KEY_SENTINEL = "\u200B"

/**
 * An invisible text field that takes the soft keyboard while the person asked for it, and hands what is typed to the model:
 * text as it is committed (an IME's included), Return and Backspace as keys. The field always holds one zero-width character,
 * so a Backspace on an "empty" field still shows as a change. A hardware keyboard's keys are still sent as keys.
 */
@Composable
private fun SoftKeys(model: ScreenWatchModel) {
    val focus = remember { FocusRequester() }
    val focusManager = LocalFocusManager.current
    var value by remember { mutableStateOf(TextFieldValue(KEY_SENTINEL, TextRange(KEY_SENTINEL.length))) }
    LaunchedEffect(Unit) {
        withFrameNanos { }
        try { focus.requestFocus() } catch (e: Exception) {}
    }
    DisposableEffect(Unit) { onDispose { focusManager.clearFocus() } }
    BasicTextField(
        value = value,
        onValueChange = { next ->
            val text = next.text
            if (text.length > KEY_SENTINEL.length && text.startsWith(KEY_SENTINEL)) model.type(text.substring(KEY_SENTINEL.length))
            else if (text.length < KEY_SENTINEL.length) model.deleteBackward()
            else if (text != KEY_SENTINEL) model.type(text.replace(KEY_SENTINEL, ""))
            value = TextFieldValue(KEY_SENTINEL, TextRange(KEY_SENTINEL.length))
        },
        singleLine = true,
        textStyle = TextStyle(color = Color.Transparent),
        cursorBrush = SolidColor(Color.Transparent),
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false, keyboardType = KeyboardType.Text, imeAction = ImeAction.Send),
        keyboardActions = KeyboardActions(onAny = { model.press(ScreenKeys.RETURN) }),
        modifier = Modifier.size(1.dp).focusRequester(focus)
            .onFocusChanged { if (!it.isFocused) model.cancelKeys() }
            .onPreviewKeyEvent { handleKey(model, it) },
    )
}
