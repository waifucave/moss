package com.waifucave.moss.phone.ui

import android.view.SurfaceHolder
import android.view.SurfaceView
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.waifucave.moss.phone.model.KeyedText
import com.waifucave.moss.phone.model.PageDevice
import com.waifucave.moss.phone.model.TabGesture
import com.waifucave.moss.phone.vm.TabWatchModel

/**
 * A tab a bot or a coding session works in on the person's computer, in its pictures. "Take over" shows it live and holds it (the bot waits): touches and
 * typing then go to the tab, and "Give back" (or leaving the screen) lets the bot go on and shows pictures again.
 */
@Composable
fun TabWatchScreen(model: TabWatchModel, onDone: () -> Unit) {
    val c = MossTheme.colors
    WhileShown(model)
    Column(Modifier.fillMaxSize().background(c.background).systemBarsPadding()) {
        Box(Modifier.fillMaxWidth().height(56.dp).padding(horizontal = 8.dp)) {
            Box(Modifier.align(Alignment.CenterStart)) { RoundButton(MossIcon.ArrowLeft.vector, phoneText("Back"), onClick = onDone) }
            Text(phoneText("Browser"), style = MossType.title, color = c.text, modifier = Modifier.align(Alignment.Center).semantics { heading() })
        }
        Column(Modifier.weight(1f).fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Column(Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}) {
                Text(model.tab.name, style = MossType.title, color = c.text, maxLines = 2, overflow = TextOverflow.Ellipsis)
                model.tab.host?.let { Text(it, style = MossType.footnote, color = c.secondary, maxLines = 1, overflow = TextOverflow.Ellipsis) }
            }
            TabWatchParts(model, onDone)
        }
    }
}

/** A tab on a page with a head of its own: watched while it is shown. [again]: asks its environment for it once more, where the watch ended. */
@Composable
internal fun TabWatchBody(model: TabWatchModel, again: () -> Unit) {
    WhileShown(model)
    Column(Modifier.fillMaxSize().padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) { TabWatchParts(model, {}, again) }
}

@Composable
private fun ColumnScope.TabWatchParts(model: TabWatchModel, onDone: () -> Unit, again: (() -> Unit)? = null) {
    val c = MossTheme.colors
    if (model.state != TabWatchModel.State.Live) {
        // (What is said of a stream is said of one.)
    } else if (model.relayed) {
        Text(phoneText(TabWatchModel.relayWords), style = MossType.footnote, color = c.secondary, modifier = Modifier.fillMaxWidth().testTag("tab-relay-note"))
    } else if (model.pictures) {
        Text(phoneText(TabWatchModel.picturesWords), style = MossType.footnote, color = c.secondary, modifier = Modifier.fillMaxWidth().testTag("tab-pictures-note"))
    }
    val size = model.size
    val aspect = if (size != null && size.width > 0f && size.height > 0f) size.width / size.height else 1280f / 800f
    Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
        Box(
            Modifier.aspectRatio(aspect).clip(RoundedCornerShape(10.dp))
                .background(if (model.videoSeen) Color.Transparent else c.softButton)
                .testTag("tab-picture"),
            contentAlignment = Alignment.Center,
        ) {
            TabPictureArea(model)
            // Touches and typing reach the tab only while the person holds it.
            TabTouchSurface(model.held && model.pointing == null, Modifier.fillMaxSize()) { g, surface -> model.handle(g, surface) }
            TabKeyboard(model.held && model.pointing == null, onText = { model.type(it) }, onReturn = { model.pressReturn() }, onBackspace = { model.pressBackspace() })
            model.pointing?.let { PagePointer(model, it) }
        }
    }
    if (model.pointing == null) TabStatus(model, again)
    // Back at the message, for the person's own words about it.
    TabControl(model, added = onDone)
    if (model.tab.heldByUser) {
        Text(phoneText("You are using this tab on your environment."), style = MossType.footnote, color = c.secondary)
    }
}

/** The tab on a page of its bot's: its picture as wide as the page, and what it is under it. */
@Composable
internal fun TabWatchInPlace(model: TabWatchModel) {
    val c = MossTheme.colors
    WhileShown(model)
    val size = model.size
    val shape = RoundedCornerShape(24.dp)
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Box(Modifier.fillMaxWidth().aspectRatio(if (size != null && size.width > 0f && size.height > 0f) size.width / size.height else 1280f / 800f).clip(shape)
            .background(if (model.videoSeen) Color.Transparent else c.softButton).bubbleRim(shape).testTag("tab-picture"), contentAlignment = Alignment.Center) {
            TabPictureArea(model)
            TabTouchSurface(model.held && model.pointing == null, Modifier.fillMaxSize()) { g, surface -> model.handle(g, surface) }
            TabKeyboard(model.held && model.pointing == null, onText = { model.type(it) }, onReturn = { model.pressReturn() }, onBackspace = { model.pressBackspace() })
            model.pointing?.let { PagePointer(model, it) }
        }
        Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp)) {
            Column(Modifier.weight(1f).semantics(mergeDescendants = true) {}, verticalArrangement = Arrangement.spacedBy(2.dp)) {
                FadingText(model.tab.name, MossType.chat, c.text, maxLines = 2)
                FadingText(listOfNotNull(phoneText("Browser"), model.tab.host).joinToString(" · "), MossType.footnote, c.quiet)
            }
            if (model.state == TabWatchModel.State.Live) {
                Spacer(Modifier.width(12.dp))
                Row(verticalAlignment = Alignment.CenterVertically) { Box(Modifier.size(7.dp).background(LIVE, CircleShape)); Spacer(Modifier.width(6.dp)); Text(phoneText("Live"), style = MossType.footnote, color = c.text) }
            }
        }
        if (model.state != TabWatchModel.State.Live) TabStatus(model)
        else if (model.relayed) Text(phoneText(TabWatchModel.relayWords), style = MossType.footnote, color = c.quiet) else if (model.pictures) Text(phoneText(TabWatchModel.picturesWords), style = MossType.footnote, color = c.quiet)
        // (Take over stands at the page's foot.)
        TabControl(model, barred = true)
        if (model.tab.heldByUser) Text(phoneText("You are using this tab on your environment."), style = MossType.footnote, color = c.quiet)
    }
}

@Composable
private fun TabPictureArea(model: TabWatchModel) {
    val c = MossTheme.colors
    @Composable fun said(words: String) {
        Text(phoneText(words), style = MossType.line, color = c.secondary, textAlign = TextAlign.Center, modifier = Modifier.padding(24.dp))
    }
    val s = model.state
    // A video is decoded onto its surface: that is there before the first picture, or none would ever come, and stays the same one when it has come.
    if (model.seen || model.showsVideo) TabPictureView(model)
    if (!model.seen) when (s) {
        is TabWatchModel.State.Failed -> said(s.words)
        is TabWatchModel.State.Ended -> said(s.words)
        TabWatchModel.State.Starting -> Box(Modifier.fillMaxSize().background(c.background), contentAlignment = Alignment.Center) { Connecting(loading = phoneText("Opening the tab"), retry = { model.retry() }) }
        // Its page can't be pictured now (a tab that draws nothing): its room.
        TabWatchModel.State.Pictures -> if (model.loading) said("The page is loading.") else Icon(MossIcon.Globe.vector, null, Modifier.size(40.dp), tint = c.quiet)
        TabWatchModel.State.Live -> {}
    }
}

/** The tab is watched while its page is shown, and asked for new pictures while the app is in front. */
@Composable
private fun WhileShown(model: TabWatchModel) {
    val front = inFront()
    LaunchedEffect(model, front) { model.inFront(front) }
    DisposableEffect(model) {
        model.start()
        onDispose {
            model.stop()
            model.video.release()
        }
    }
}

@Composable
private fun TabPictureView(model: TabWatchModel) {
    if (model.showsVideo) TabSurface(model)
    // The last picture stays until the video under it has its first.
    if (!(model.showsVideo && model.videoSeen)) model.picture?.image?.let { image ->
        val named = if (model.state == TabWatchModel.State.Live) phoneText("Live view of {0}", model.tab.name) else model.tab.name
        Image(bitmap = image, contentDescription = named, contentScale = ContentScale.Fit, modifier = Modifier.fillMaxSize())
    }
}

/** The surface H.264 is drawn on. When the platform makes or loses it the decoder is told, and the computer is asked for a keyframe. */
@Composable
private fun TabSurface(model: TabWatchModel) {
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
                    override fun surfaceDestroyed(holder: SurfaceHolder) { model.video.attach(null) }
                })
            }
        },
    )
}

@Composable
private fun TabStatus(model: TabWatchModel, again: (() -> Unit)? = null) {
    val c = MossTheme.colors
    when (val s = model.state) {
        TabWatchModel.State.Starting -> Text(phoneText("Connecting to your environment…"), style = MossType.footnote, color = c.secondary)
        TabWatchModel.State.Pictures -> {}
        TabWatchModel.State.Live -> Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(8.dp).background(c.secondary, CircleShape))
            Spacer(Modifier.width(6.dp))
            Text(phoneText("Live"), style = MossType.footnote, color = c.secondary)
        }
        is TabWatchModel.State.Ended -> EndedRow(model, s.words, again)
        is TabWatchModel.State.Failed -> EndedRow(model, s.words, again)
    }
}

@Composable
private fun EndedRow(model: TabWatchModel, words: String, again: (() -> Unit)? = null) {
    val c = MossTheme.colors
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (model.seen) Text(phoneText(words), style = MossType.footnote, color = c.secondary)
        OutlinedButton(onClick = { again?.invoke() ?: model.retry() }, modifier = Modifier.heightIn(min = 48.dp)) { Text(phoneText("Watch again"), color = c.text) }
    }
}

/** Take over, and while it is held the line that says so and Give back. */
@Composable
private fun TabControl(model: TabWatchModel, barred: Boolean = false, added: () -> Unit = {}) {
    val c = MossTheme.colors
    model.pointing?.let { PointControls(model, it, added); return }
    var sizes by remember { mutableStateOf(false) }
    if (sizes) PageSizeSheet(model) { sizes = false }
    // (Read here, so that the buttons come once the environment said what it offers.)
    val offered by model.offers.collectAsState()
    val points = "browserPoint" in offered.features && model.canPoint
    val sized = "browserDevice" in offered.features && model.canResize
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (model.held) {
            Text(phoneText(TabWatchModel.holdingWords), style = MossType.footnote, color = c.secondary, textAlign = TextAlign.Center, modifier = Modifier.testTag("tab-holding-note"))
        }
        Row(Modifier.widthIn(max = 420.dp), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
            if (points) RoundButton(MossIcon.Pointer.vector, phoneText("Point at a part of the page")) { model.startPointing() }
            if (model.held) OutlinedButton(onClick = { model.giveBackNow() }, modifier = Modifier.heightIn(min = 48.dp).testTag("tab-give-back")) { Text(phoneText("Give back"), color = c.text) }
            else if (model.canTakeOver && !barred) TakeOver(Modifier.weight(1f), "tab-take-over") { model.takeOverNow() }
            if (sized) RoundButton((if (model.device?.kind == PageDevice.Kind.tablet) MossIcon.Tablet else MossIcon.Phone).vector, phoneText("Device")) { sizes = true }
        }
        model.pointNote?.let { Text(phoneText(it), style = MossType.footnote, color = c.secondary, textAlign = TextAlign.Center, modifier = Modifier.testTag("point-note")) }
        model.inputNote?.let { Text(phoneText(it), style = MossType.footnote, color = c.secondary, textAlign = TextAlign.Center, modifier = Modifier.testTag("tab-input-note")) }
        model.controlNote?.let { Text(phoneText(it), style = MossType.footnote, color = c.secondary, textAlign = TextAlign.Center) }
    }
}

/**
 * The touches over the picture of a tab the person holds: a tap, a one-finger drag and a two-finger pan, reported as
 * [TabGesture]s in the surface's own pixels (the model scales them to the tab). While the tab isn't held it takes none.
 */
@Composable
private fun TabTouchSurface(active: Boolean, modifier: Modifier, onGesture: (TabGesture, Size) -> Unit) {
    val report by rememberUpdatedState(onGesture)
    Box(
        modifier.pointerInput(active) {
            if (!active) return@pointerInput
            val slop = viewConfiguration.touchSlop
            fun surface() = Size(size.width.toFloat(), size.height.toFloat())
            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false)
                var last = down.position
                var dragging = false
                var scrolling = false
                var moved = false
                var lastCentroid: Offset? = null
                while (true) {
                    val event = awaitPointerEvent()
                    val pressed = event.changes.filter { it.pressed }
                    if (pressed.isEmpty()) {
                        // Every finger is up: a drag ends where it was lifted; a touch that never moved is a tap.
                        val up = event.changes.firstOrNull()?.position ?: last
                        if (dragging) report(TabGesture.DragEnded(up), surface())
                        else if (!moved) report(TabGesture.Tap(up), surface())
                        event.changes.forEach { it.consume() }
                        break
                    }
                    if (pressed.size >= 2) {
                        if (dragging) {
                            report(TabGesture.DragEnded(last), surface())
                            dragging = false
                        }
                        scrolling = true
                        moved = true
                        val centroid = Offset(pressed.map { it.position.x }.average().toFloat(), pressed.map { it.position.y }.average().toFloat())
                        val before = lastCentroid
                        if (before != null) report(TabGesture.Scroll(centroid, centroid.x - before.x, centroid.y - before.y), surface())
                        lastCentroid = centroid
                    } else if (!scrolling) {
                        val at = pressed[0].position
                        if (!dragging && (at - down.position).getDistance() > slop) {
                            dragging = true
                            moved = true
                            report(TabGesture.DragBegan(down.position), surface())
                        }
                        if (dragging) report(TabGesture.DragMoved(at), surface())
                        last = at
                    } else {
                        // One finger left after a two-finger pan: nothing more from this touch.
                        lastCentroid = null
                    }
                    event.changes.forEach { it.consume() }
                }
            }
        },
    )
}

/**
 * An invisible text field that takes the system keyboard while the tab is held and hands what is typed to the model: text as it
 * is committed (a keyboard's IME included), Return and Backspace as keys. How its changes are read: [KeyedText].
 */
@Composable
private fun TabKeyboard(active: Boolean, onText: (String) -> Unit, onReturn: () -> Unit, onBackspace: () -> Unit) {
    if (active) HeldKeyboard(onText, onReturn, onBackspace)
}

@Composable
private fun HeldKeyboard(onText: (String) -> Unit, onReturn: () -> Unit, onBackspace: () -> Unit) {
    val focus = remember { FocusRequester() }
    val focusManager = LocalFocusManager.current
    val keyed = remember { KeyedText() }
    var value by remember { mutableStateOf(TextFieldValue(keyed.seen, TextRange(keyed.seen.length))) }
    LaunchedEffect(Unit) {
        // After the field is laid out: asking for the focus sooner finds no field to give it to.
        withFrameNanos { }
        try { focus.requestFocus() } catch (e: Exception) {}
    }
    DisposableEffect(Unit) { onDispose { focusManager.clearFocus() } }
    BasicTextField(
        value = value,
        onValueChange = { next ->
            val change = keyed.changed(next.text)
            repeat(change.back) { onBackspace() }
            if (change.typed.isNotEmpty()) onText(change.typed)
            value = keyed.after(next)
        },
        singleLine = true,
        textStyle = TextStyle(color = Color.Transparent),
        cursorBrush = SolidColor(Color.Transparent),
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false, keyboardType = KeyboardType.Text, imeAction = ImeAction.Send),
        keyboardActions = KeyboardActions(onAny = { onReturn() }),
        modifier = Modifier.size(1.dp).focusRequester(focus).onPreviewKeyEvent { e ->
            when (e.key) {
                Key.Enter, Key.NumPadEnter -> { if (e.type == KeyEventType.KeyDown) onReturn(); true }
                Key.Backspace -> { if (e.type == KeyEventType.KeyDown) onBackspace(); true }
                else -> false
            }
        },
    )
}
