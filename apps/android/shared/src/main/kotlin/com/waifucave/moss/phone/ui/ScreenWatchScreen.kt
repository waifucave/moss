package com.waifucave.moss.phone.ui

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.content.pm.ActivityInfo
import android.graphics.BitmapFactory
import android.provider.Settings
import android.view.OrientationEventListener
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.View
import androidx.activity.compose.BackHandler
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedIconToggleButton
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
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
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.ScreenDisplaysModel
import com.waifucave.moss.phone.vm.ScreenFanAct
import com.waifucave.moss.phone.vm.ScreenWatchModel
import com.waifucave.moss.phone.vm.TabWatchModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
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

/** How the person wants touches to point, kept on this phone; null: they never chose. */
internal object ScreenTouch {
    private const val KEY = "directTouch"
    private fun kept(context: Context) = context.applicationContext.getSharedPreferences("moss.screen", Context.MODE_PRIVATE)
    fun chosen(context: Context): Boolean? = kept(context).let { if (it.contains(KEY)) it.getBoolean(KEY, true) else null }
    fun choose(context: Context, direct: Boolean) = kept(context).edit().putBoolean(KEY, direct).apply()
}

/** A computer's screen, a page of its own: the main display at once. Another one is chosen there, and leaving it leaves in one go. */
@Composable
fun ScreenFlow(client: EngineClient, computerName: String, on: String? = null, onDone: () -> Unit) = ScreenFlow(remember(client, on) { ScreenDisplaysModel(client, on) }, computerName, onDone = onDone)

/** [title]: what the page is called, where it isn't the computer's name; [leave]: what leaving it says, where it isn't a cross. */
@Composable
internal fun ScreenFlow(displays: ScreenDisplaysModel, computerName: String, title: String = computerName, leave: String? = null, onDone: () -> Unit) {
    if (LocalDemoExamples.current != null) return DemoConnection(onDone)
    var watching by remember(displays) { mutableStateOf<ScreenWatchModel?>(null) }
    var attempt by remember(displays) { mutableIntStateOf(0) }
    val context = LocalContext.current
    val kept = LocalOpenScreens.current
    Stands(kept, displays, put = {}, gone = { display = null })
    LaunchedEffect(displays, attempt) {
        displays.load()
        (displays.displays.firstOrNull { it.id == kept?.display } ?: displays.displays.firstOrNull())?.let { shown -> watching = displays.watchModel(shown).also { it.useDirectTouch(ScreenTouch.chosen(context) ?: it.directTouch) } }
    }
    // The displays may be others by now: it begins again from the start.
    val again = { watching = null; attempt += 1 }
    BackHandler(onBack = onDone)
    val open = watching
    if (open == null) ScreenOpening(title, displays.words, leave, again, onDone)
    else ScreenWatchScreen(open, computerName, displays.displays, displays.away, onShow = { next ->
        kept?.display = next.id
        watching = displays.watchModel(next).also { it.useDirectTouch(open.directTouch); it.soundSource = open.soundSource; it.wantsSound = open.hears }
    }, onAgain = again, title = title, leave = leave, onDone = onDone)
}

/** Until the first picture: the screen is opening, or [words], the one line that says why it can't be had, and the way to ask again. */
@Composable
private fun ScreenOpening(title: String, words: String?, leave: String?, onAgain: () -> Unit, onDone: () -> Unit) {
    val c = MossTheme.colors
    Column(Modifier.fillMaxSize().background(c.background).systemBarsPadding().pointerInput(Unit) { awaitPointerEventScope { while (true) awaitPointerEvent() } }) {
        ScreenHeader(title, onDone, leave)
        Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
            if (words == null) Connecting(compact = true, loading = phoneText("Opening the screen"), retry = { onAgain() })
            else ScreenNotHad(words, phoneText("Try again"), "screen-again", onAgain)
        }
    }
}

/** One line and one button. */
@Composable
internal fun ScreenNotHad(words: String, button: String, tag: String, press: () -> Unit) {
    val c = MossTheme.colors
    Column(Modifier.fillMaxSize().padding(32.dp), verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(phoneText(words), style = MossType.body, color = c.text, textAlign = TextAlign.Center)
        OutlinedButton(onClick = press, modifier = Modifier.heightIn(min = 48.dp).testTag(tag)) { Text(button, color = c.text) }
    }
}

/** The page's name in the middle, and the cross that leaves it at its right, or the words that do; a long name stands beside them, not under them. */
@Composable
internal fun ScreenHeader(title: String, onDone: () -> Unit, leave: String? = null) {
    val c = MossTheme.colors
    Layout({
        if (leave == null) RoundButton(MossIcon.Close.vector, phoneText("Done"), onClick = onDone)
        else TextButton(onClick = onDone, modifier = Modifier.heightIn(min = 48.dp).testTag("screen-done")) { FadingText(leave, style = MossType.body, color = c.text, maxLines = 1) }
        Box(Modifier.semantics { heading() }) { NameText(title, MossType.title, c.text) }
    }, Modifier.fillMaxWidth().height(56.dp).padding(horizontal = 8.dp)) { (way, name), room ->
        val loose = room.copy(minWidth = 0, minHeight = 0)
        val done = way.measure(loose)
        val free = (room.maxWidth - done.width - 8.dp.roundToPx()).coerceAtLeast(0)
        val words = name.measure(loose.copy(maxWidth = free))
        layout(room.maxWidth, room.maxHeight) {
            done.place(room.maxWidth - done.width, (room.maxHeight - done.height) / 2)
            words.place(minOf((room.maxWidth - words.width) / 2, free - words.width), (room.maxHeight - words.height) / 2)
        }
    }
}

/**
 * The live view of a display of the person's computer, with the person's touches and keys going to it: upright with its controls below, and on its side with
 * the picture over the whole phone. [displays] are all the computer's displays, and [onShow] shows another one in the same place; [away] is what can't be done
 * from here while no one is there. [onAgain] begins again from the displays, when no picture ever came.
 */
@Composable
fun ScreenWatchScreen(model: ScreenWatchModel, computerName: String, displays: List<ComputerDisplay> = emptyList(), away: List<String> = emptyList(), onShow: (ComputerDisplay) -> Unit = {}, onAgain: () -> Unit = {}, title: String = computerName, leave: String? = null, onDone: () -> Unit) {
    var typing by remember { mutableStateOf(false) }
    var searching by remember(model) { mutableStateOf(false) }
    val actions = model.fanActions
    // The picture and the session details arrive independently. Learning that Copy is available
    // must not dismiss a menu just opened on the first frame.
    val fan = remember(model, actions.isNotEmpty(), model.session?.locked == true) { mutableStateOf(ScreenFanPull()) }
    val edge = remember(model) { ScreenEdge() }
    val scope = rememberCoroutineScope()
    val paste = pastes(model)
    // A picture came: until then the page is only opening.
    var shown by remember { mutableStateOf(false) }
    if (model.framesShown > 0) SideEffect { shown = true }
    val opening = !shown && model.framesShown == 0
    val c = MossTheme.colors
    val app = LocalContext.current.applicationContext
    DisposableEffect(model) {
        if (model.makeSpeaker == null) model.makeSpeaker = { ScreenSpeaker(app, it) }
        if (model.putOnClipboard == null) model.putOnClipboard = { ScreenClipboard.put(app, it) }
        model.start()
        // Leaving the screen lets go of every button and key held, then stops the watch.
        onDispose {
            model.stop()
            model.video.release()
        }
    }
    // The sound goes with the app, and comes back with it.
    val context = LocalContext.current
    val lifecycle = remember(context) { context.lifecycleOwner() }?.lifecycle
    DisposableEffect(model, lifecycle) {
        val o = LifecycleEventObserver { _, e -> if (e == Lifecycle.Event.ON_STOP) model.rest() else if (e == Lifecycle.Event.ON_START) model.back() }
        lifecycle?.addObserver(o)
        onDispose { lifecycle?.removeObserver(o) }
    }
    // The phone doesn't lock itself while this is in front and pictures come; once the watch has ended, or the page is left, it does as ever.
    val page = LocalView.current
    val live = model.state == ScreenWatchModel.State.Live
    DisposableEffect(page, live) {
        page.keepScreenOn = live
        onDispose { page.keepScreenOn = false }
    }
    val activity = LocalContext.current.activity()
    // Leaving the page leaves the phone as the person holds it.
    DisposableEffect(activity) { onDispose { activity?.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED } }
    // The page as the turn button asked for it; null: as the phone is held.
    var turned by remember { mutableStateOf<Boolean?>(null) }
    val choose: (ScreenFanAct) -> Unit = { action ->
        if (action in model.fanActions) when (action) {
            ScreenFanAct.keyboard -> { searching = false; typing = !typing }
            ScreenFanAct.search -> { model.shortcut(action); searching = true; typing = true }
            ScreenFanAct.windows, ScreenFanAct.undo -> model.shortcut(action)
            ScreenFanAct.copy -> model.copy()
            ScreenFanAct.paste -> paste()
            ScreenFanAct.screenshot -> scope.launch { shareScreen(context, model) }
        }
    }
    // The drawing surface has to be there for a video's first picture: the page is under the opening one, neither read out nor touched.
    BoxWithConstraints(Modifier.screenEdge(edge, if (opening) emptyList() else actions, fan, choose)
        .then(if (opening || fan.value.middle != null) Modifier.clearAndSetSemantics {} else Modifier).fillMaxSize().background(c.background)) {
        val wide = maxWidth > maxHeight + 80.dp
        // Turns the page itself, for a phone whose rotation is locked.
        val turn = {
            turned = !wide
            activity?.requestedOrientation = if (wide) ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT else ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        }
        if (turned == wide) UntilHeldSo { turned = null; activity?.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED }
        WholePhone(wide && !opening)
        // The picture keeps its place in the page when the phone is turned, so its surface and the keyboard stay.
        val scale = remember(model) { mutableDoubleStateOf(1.0) }
        val underOpening by rememberUpdatedState(opening)
        val room = remember(model) { movableContentOf<Boolean, Color, () -> Unit> { keys, ground, onWork -> ScreenRoom(model, computerName, edge, underOpening, keys, searching, ground, onWork) { scale.doubleValue = it } } }
        val display = model.display.size
        if (wide) MossTheme(dark = true) {
            // The buttons that lie over the picture's edge are there.
            var over by remember { mutableStateOf(true) }
            val d = LocalDensity.current
            val cut = WindowInsets.displayCutout
            val side = with(d) {
                ScreenSide.of(
                    Dim(maxWidth.value.toDouble(), maxHeight.value.toDouble()), cut.getLeft(d, LayoutDirection.Ltr).toDp().value.toDouble(), cut.getRight(d, LayoutDirection.Ltr).toDp().value.toDouble(), display,
                    cutAtAnEnd = cameraAtAnEnd(page, with(d) { COLUMN_END.toPx() }),
                )
            }
            // The cross on top. The middle stays free, where the camera is when the phone lies the other way round, and the ends keep off the phone's round
            // corners. What has no room there is under More.
            val column: @Composable (Modifier) -> Unit = { at ->
                Column(at.fillMaxHeight().padding(top = 22.dp, bottom = if (typing) 0.dp else 22.dp), Arrangement.spacedBy(8.dp), Alignment.CenterHorizontally) {
                    if (leave == null) RoundButton(MossIcon.Close.vector, phoneText("Done"), onClick = onDone) else LeaveWords(leave, onDone)
                    if (model.canControl) {
                        KeyboardButton(typing) { searching = false; typing = it }
                        // While he types only what the little height needs.
                        if (!typing) {
                            Spacer(Modifier.weight(1f))
                            MoreButton(model, displays, onShow, turn, holdsAll = true)
                        }
                    }
                }
            }
            CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
                Column(Modifier.fillMaxSize().background(Color.Black).imePadding()) {
                    Row(Modifier.weight(1f).fillMaxWidth()) {
                        Spacer(Modifier.width(side.left.dp))
                        Box(Modifier.weight(1f).fillMaxHeight()) {
                            room(typing, Color.Black) { over = false }
                            if (!side.beside) {
                                val edge = Alignment.CenterEnd
                                androidx.compose.animation.AnimatedVisibility(over, Modifier.align(edge), enter = fadeIn(), exit = fadeOut()) { column(Modifier.padding(horizontal = 8.dp)) }
                                if (!over) EdgeTap(Modifier.align(edge)) { over = true }
                            }
                            Column(Modifier.align(Alignment.BottomCenter).padding(8.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                                ScreenSaid(model)
                                if (model.state != ScreenWatchModel.State.Live) ScreenStatus(model)
                                ScreenNote(model)
                            }
                        }
                        if (side.beside) column(Modifier.width(side.right.dp).padding(end = side.off.dp)) else Spacer(Modifier.width(side.right.dp))
                    }
                    if (model.canControl && typing) ScreenKeyRow(model)
                }
            }
        } else Column(Modifier.fillMaxSize().systemBarsPadding().imePadding()) {
            ScreenHeader(title, onDone, leave)
            // As it fits, what stands under the picture may be longer than the page; made larger, the picture takes what height there is.
            val fits = !typing && scale.doubleValue <= 1.0
            Column(Modifier.weight(1f).fillMaxWidth().then(if (fits) Modifier.verticalScroll(rememberScrollState()) else Modifier).padding(horizontal = 12.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(12.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                if (model.relayed) {
                    Text(phoneText(ScreenWatchModel.relayWords), style = MossType.footnote, color = c.secondary, modifier = Modifier.fillMaxWidth().testTag("screen-relay-note"))
                } else if (model.pictures) {
                    Text(phoneText(TabWatchModel.picturesWords), style = MossType.footnote, color = c.secondary, modifier = Modifier.fillMaxWidth().testTag("screen-pictures-note"))
                }
                model.computerNotice?.let {
                    Text(phoneText(it), style = MossType.footnote, color = c.secondary, modifier = Modifier.fillMaxWidth().testTag("screen-notice"))
                }
                model.session?.words?.let {
                    Text(phoneText(it), style = MossType.footnote, color = c.secondary, modifier = Modifier.fillMaxWidth().testTag("screen-session"))
                }
                // The picture alone near the top, as high as it is, with its buttons under it; made larger it takes what height there is.
                Box((if (fits) Modifier else Modifier.weight(1f, fill = false)).fillMaxWidth().pictureHeight(display) { scale.doubleValue }.clip(RoundedCornerShape(8.dp))) {
                    room(typing, Color.Transparent) {}
                    Box(Modifier.align(Alignment.BottomCenter).padding(8.dp)) { ScreenSaid(model) }
                }
                val inControl = live && model.canControl
                if (!inControl) ScreenStatus(model)
                if (model.canControl) {
                    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        KeyboardButton(typing) { searching = false; typing = it }
                        ScreenButtons(model, displays, onShow, turn)
                    }
                    if (inControl) ScreenStatus(model)
                    if (!typing) ScreenHelp(model)
                }
                ScreenNote(model)
                if (fits && live && away.isNotEmpty()) ScreenAwayLines(away)
            }
            if (model.canControl && typing) Box(Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) { ScreenKeyRow(model) }
        }
    }
    if (!opening && actions.isNotEmpty()) ScreenFan(actions, typing, fan, edge, choose)
    if (opening) ScreenOpening(title, when (val s = model.state) {
        is ScreenWatchModel.State.Failed -> s.words
        is ScreenWatchModel.State.Ended -> s.words
        else -> null
    }, leave, onAgain, onDone)
}

/** The words that leave the page, in two lines as the column beside the picture is narrow. They grow a little with the person's letters. */
@Composable
private fun LeaveWords(words: String, onDone: () -> Unit) {
    val c = MossTheme.colors
    val d = LocalDensity.current
    CompositionLocalProvider(LocalDensity provides androidx.compose.ui.unit.Density(d.density, min(d.fontScale, 1.15f))) {
        Box(Modifier.width(56.dp).heightIn(min = 48.dp).clip(RoundedCornerShape(18.dp)).background(c.softButton).clickable(role = androidx.compose.ui.semantics.Role.Button, onClick = onDone).testTag("screen-done").padding(horizontal = 2.dp, vertical = 6.dp), contentAlignment = Alignment.Center) {
            FadingText(words, style = MossType.footnote.copy(fontWeight = FontWeight.SemiBold), color = c.text, textAlign = TextAlign.Center, maxLines = 3)
        }
    }
}

/** As high as the display's shape makes it at this width, times how much larger the person made it, and never higher than there is room. */
private fun Modifier.pictureHeight(display: Dim, scale: () -> Double) = layout { measurable, c ->
    val wanted = if (display.width > 0) c.maxWidth * display.height / display.width * scale() else c.maxHeight.toDouble()
    val high = min(c.maxHeight.toDouble(), max(1.0, wanted)).roundToInt()
    val p = measurable.measure(Constraints.fixed(c.maxWidth, high))
    layout(p.width, p.height) { p.place(0, 0) }
}

/** Where the buttons were: a tap at the edge brings them back. */
@Composable
private fun EdgeTap(modifier: Modifier, onTap: () -> Unit) {
    Box(
        modifier.fillMaxHeight().width(16.dp).clickable(interactionSource = null, indication = null, onClickLabel = null, onClick = onTap)
            .testTag("screen-edge").semantics { contentDescription = phoneText("Show the buttons") },
        contentAlignment = Alignment.Center,
    ) { Box(Modifier.size(4.dp, 40.dp).background(Color.White.copy(alpha = 0.45f), CircleShape)) }
}

// The phone on its side

/** The window goes only to come again, as Android has it after a change of the phone the app doesn't take by itself. */
internal fun Context.startsAgain(): Boolean = activity()?.isChangingConfigurations == true

private tailrec fun Context.activity(): Activity? = this as? Activity ?: (this as? ContextWrapper)?.baseContext?.activity()

/** How far from an end of the phone's side its two buttons there go. */
private val COLUMN_END = 126.dp

private fun cameraAtAnEnd(view: View, end: Float): Boolean {
    val cuts = ViewCompat.getRootWindowInsets(view)?.displayCutout?.boundingRects.orEmpty()
    return ScreenSide.cutAtAnEnd(cuts.map { Place(it.left.toDouble(), it.top.toDouble(), it.width().toDouble(), it.height().toDouble()) }, Dim(view.rootView.width.toDouble(), view.rootView.height.toDouble()), end.toDouble())
}

/** Whether a phone held at [degrees] (0 as it is made, clockwise) is held as its page is shown at [rotation] (`Surface.ROTATION_*`). */
internal fun heldAsShown(degrees: Int, rotation: Int): Boolean {
    if (degrees < 0) return false
    val away = abs(degrees - (360 - rotation * 90) % 360) % 360
    return min(away, 360 - away) <= 30
}

/** The button turned the page. Once the phone is held that way too, the page turns with the hand again, where the person lets it. */
@Composable
private fun UntilHeldSo(onHeld: () -> Unit) {
    val context = LocalContext.current
    val view = LocalView.current
    val held by rememberUpdatedState(onHeld)
    DisposableEffect(context, view) {
        val hand = object : OrientationEventListener(context) {
            override fun onOrientationChanged(degrees: Int) {
                val turns = Settings.System.getInt(context.contentResolver, Settings.System.ACCELEROMETER_ROTATION, 0) == 1
                if (turns && heldAsShown(degrees, view.display?.rotation ?: return)) held()
            }
        }
        if (hand.canDetectOrientation()) hand.enable()
        onDispose { hand.disable() }
    }
}

/** On its side the picture has the whole phone: the bars go away and come back with a swipe from the edge. */
@Composable
private fun WholePhone(on: Boolean) {
    val view = LocalView.current
    val window = LocalContext.current.activity()?.window ?: return
    DisposableEffect(on, window) {
        val bars = WindowCompat.getInsetsController(window, view)
        if (on) {
            bars.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            bars.hide(WindowInsetsCompat.Type.systemBars())
        }
        onDispose { if (on) bars.show(WindowInsetsCompat.Type.systemBars()) }
    }
}

// The picture

/**
 * The room for the picture, and in it the picture as large as the person made it. The whole room takes touches, beside the picture too; [onWork] hears of each,
 * and [onScale] of how much larger the picture is than it fits. [opening]: the page that only opens lies over it and says so.
 */
@Composable
private fun ScreenRoom(model: ScreenWatchModel, computerName: String, edge: ScreenEdge, opening: Boolean, typing: Boolean, searching: Boolean, ground: Color, onWork: () -> Unit, onScale: (Double) -> Unit) {
    var zoom by remember { mutableStateOf(ScreenZoom()) }
    val types by rememberUpdatedState(typing)
    val search by rememberUpdatedState(searching)
    val margin = with(LocalDensity.current) { 80.dp.toPx() }.toDouble()
    val display = model.display.size
    Box(Modifier.fillMaxSize().clipToBounds().background(ground).onGloballyPositioned { edge.room = it }.onSizeChanged {
        val laid = zoom.lay(Dim(it.width.toDouble(), it.height.toDouble()), display)
        // The keyboard took its room: the last place he clicked, where he writes, stays in sight.
        zoom = if (types) laid.follow(if (search) Pt(display.width / 2, display.height * 0.2) else model.pointer.position, display, margin) else laid
    }) {
        Box(
            Modifier.layout { measurable, room ->
                val picture = measurable.measure(Constraints.fixed(max(1, zoom.size.width.roundToInt()), max(1, zoom.size.height.roundToInt())))
                layout(room.maxWidth, room.maxHeight) { picture.place(zoom.origin.x.roundToInt(), zoom.origin.y.roundToInt()) }
            }.onGloballyPositioned { edge.picture = it }.background(Color.Black).testTag("screen-picture"),
            contentAlignment = Alignment.Center,
        ) {
            ScreenPictureArea(model, computerName, opening)
            ScreenCursor(model)
        }
        ScreenTouchSurface(model.canControl, model.framesShown > 0, Modifier.fillMaxSize().testTag("screen-touches"), { factor, at, by ->
            onWork()
            zoom = zoom.pinch(factor, at, by)
            onScale(zoom.scale)
        }) { g, _ ->
            onWork()
            model.handle(zoom.onPicture(g), zoom.size)
            if (!model.directTouch) zoom = zoom.follow(model.pointer.position, display, margin)
        }
        if (model.canControl) {
            if (typing) SoftKeys(model) else HardwareKeys(model)
        }
    }
}

@Composable
private fun ScreenPictureArea(model: ScreenWatchModel, computerName: String, opening: Boolean) {
    @Composable fun said(words: String) {
        Text(phoneText(words), style = MossType.line, color = Color.White, textAlign = TextAlign.Center, modifier = Modifier.padding(24.dp))
    }
    val s = model.state
    // A video is decoded onto its surface: that is there before the first picture, or none would ever come, and stays the same one when it has come.
    if (model.framesShown > 0 || s == ScreenWatchModel.State.Live || s == ScreenWatchModel.State.Starting && model.showsVideo) ScreenPicture(model, computerName)
    if (model.framesShown == 0) when (s) {
        is ScreenWatchModel.State.Failed -> said(s.words)
        is ScreenWatchModel.State.Ended -> said(s.words)
        ScreenWatchModel.State.Starting -> if (!opening) MossTheme(dark = true) {
            Box(Modifier.fillMaxSize().background(Color.Black), contentAlignment = Alignment.Center) { Connecting(loading = phoneText("Opening the screen"), retry = { model.retry() }) }
        }
        ScreenWatchModel.State.Live -> {}
    }
}

@Composable
private fun ScreenPicture(model: ScreenWatchModel, computerName: String) {
    if (model.showsVideo) {
        // (A video says nothing of itself: read out as the still pictures are.)
        val named = phoneText("Live view of {0}'s screen", computerName)
        ScreenSurface(model, Modifier.semantics { contentDescription = named })
    } else {
        model.picture?.image?.let { image ->
            Image(bitmap = image, contentDescription = phoneText("Live view of {0}'s screen", computerName), contentScale = ContentScale.Fit, modifier = Modifier.fillMaxSize())
        }
    }
}

/**
 * The surface H.264 is drawn on. When the platform makes it the decoder is told and the computer is asked for a keyframe; when
 * it loses it (the app went to the background) everything held is let go.
 */
@Composable
private fun ScreenSurface(model: ScreenWatchModel, named: Modifier) {
    AndroidView(
        modifier = named.fillMaxSize(),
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

/** The least a point of the pointer's picture is on the phone, in dp: an arrow then stands about 14 dp high. */
private const val POINTER_LEAST = 0.75

/** The computer's pointer, drawn from its shape at its hotspot, scaled with the picture. */
@Composable
private fun ScreenCursor(model: ScreenWatchModel) {
    Canvas(Modifier.fillMaxSize()) {
        val image = model.cursorShape?.image ?: return@Canvas
        val f = model.cursorFrame(Dim(size.width.toDouble(), size.height.toDouble()), POINTER_LEAST * density) ?: return@Canvas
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
        ScreenWatchModel.State.Starting -> Text(phoneText("Connecting to your environment…"), style = MossType.footnote, color = c.secondary)
        ScreenWatchModel.State.Live -> Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(8.dp).background(c.secondary, CircleShape))
            Spacer(Modifier.width(6.dp))
            Text(if (model.canControl) phoneText(ScreenWatchModel.inControlWords) else phoneText("Live"), style = MossType.footnote, color = c.secondary)
        }
        is ScreenWatchModel.State.Ended -> ScreenEnded(model, s.words)
        is ScreenWatchModel.State.Failed -> ScreenEnded(model, s.words)
    }
}

@Composable
private fun ScreenEnded(model: ScreenWatchModel, words: String) {
    val c = MossTheme.colors
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (model.framesShown > 0) Text(phoneText(words), style = MossType.footnote, color = c.secondary, textAlign = TextAlign.Center)
        OutlinedButton(onClick = { model.retry() }, modifier = Modifier.heightIn(min = 48.dp)) { Text(phoneText("Watch again"), color = c.text) }
    }
}

@Composable
private fun ScreenNote(model: ScreenWatchModel) {
    model.controlNote?.let { Text(phoneText(it), style = MossType.footnote, color = MossTheme.colors.secondary, textAlign = TextAlign.Center) }
}

/** About what he just did, over the picture's lower edge for a moment. */
@Composable
private fun ScreenSaid(model: ScreenWatchModel) {
    val c = MossTheme.colors
    model.said?.let {
        Text(
            phoneText(it), style = MossType.footnote, color = c.text, textAlign = TextAlign.Center,
            modifier = Modifier.background(c.card, RoundedCornerShape(16.dp)).padding(horizontal = 14.dp, vertical = 8.dp).testTag("screen-said").semantics { liveRegion = LiveRegionMode.Polite },
        )
    }
}

/** The computer's own sentences, said before he relies on it. */
@Composable
private fun ScreenAwayLines(lines: List<String>) {
    val c = MossTheme.colors
    Column(Modifier.fillMaxWidth().padding(top = 8.dp).testTag("screen-away"), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(phoneText("When no one is there"), style = MossType.footnote, fontWeight = FontWeight.SemiBold, color = c.text, modifier = Modifier.semantics { heading() })
        for (l in lines) Text(l, style = MossType.footnote, color = c.secondary)
    }
}

/** What the touches do, in a plain line. */
@Composable
private fun ScreenHelp(model: ScreenWatchModel) {
    Text(
        if (model.directTouch) phoneText("Tap to click, tap with two fingers to right-click, drag to drag. Drag with two fingers to scroll, pinch to zoom.")
        else phoneText("Drag to move the pointer, tap to click, tap with two fingers to right-click. Drag with two fingers to scroll, pinch to zoom. Hold, then drag, to drag."),
        style = MossType.footnote, color = MossTheme.colors.secondary, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth(),
    )
}

@Composable
private fun KeyboardButton(typing: Boolean, setTyping: (Boolean) -> Unit) {
    Box(Modifier.testTag("screen-keyboard")) { RoundButton((if (typing) MossIcon.HideKeyboard else MossIcon.Keyboard).vector, if (typing) phoneText("Hide keyboard") else phoneText("Keyboard")) { setTyping(!typing) } }
}

/** Upright, in a row under the picture: copy and paste, the computer's sound, its other displays, and what is there to choose and to know beside them. */
@Composable
private fun ScreenButtons(model: ScreenWatchModel, displays: List<ComputerDisplay>, onShow: (ComputerDisplay) -> Unit, turn: () -> Unit) {
    if (model.canShareClipboard) Box {
        var open by remember { mutableStateOf(false) }
        val paste = pastes(model)
        RoundButton(MossIcon.Clipboard.vector, phoneText("Clipboard")) { open = true }
        DropdownMenu(open, { open = false }) { ClipboardItems(model, paste) { open = false } }
    }
    if (model.canChooseSound) Box {
        var open by remember { mutableStateOf(false) }
        ScreenSoundButton(model) { open = true }
        DropdownMenu(open, { open = false }) { SoundItems(model) { open = false } }
    } else if (model.canHear) Box(Modifier.testTag("screen-sound").semantics { stateDescription = if (model.hears) phoneText("On") else phoneText("Off") }) {
        RoundButton((if (model.hears) MossIcon.Volume else MossIcon.Mute).vector, phoneText("Sound")) { model.turnSound(!model.hears) }
    }
    if (displays.size > 1) Box {
        var open by remember { mutableStateOf(false) }
        RoundButton(MossIcon.Monitor.vector, phoneText("Display")) { open = true }
        DropdownMenu(open, { open = false }) { DisplayItems(model, displays) { open = false; if (it.id != model.display.id) onShow(it) } }
    }
    MoreButton(model, displays, onShow, turn, holdsAll = false)
}

/** Whose sound is heard: the sign, and where it isn't everything or nothing, the app's name beside it. */
@Composable
private fun ScreenSoundButton(model: ScreenWatchModel, onClick: () -> Unit) {
    val sign = (if (model.hears && !model.soundGone) MossIcon.Volume else MossIcon.Mute).vector
    val said = Modifier.testTag("screen-sound").semantics { stateDescription = model.soundWords }
    if (!model.hears || model.soundSource == ScreenSoundSource.All) Box(said) { RoundButton(sign, phoneText("Sound"), onClick = onClick) }
    else {
        val c = MossTheme.colors
        val name = phoneText("Sound")
        FilledTonalButton(
            onClick, said.height(48.dp).semantics { contentDescription = name }, contentPadding = PaddingValues(start = 12.dp, end = 16.dp),
            colors = ButtonDefaults.filledTonalButtonColors(containerColor = c.softButton, contentColor = c.text),
        ) {
            Icon(sign, null, tint = c.text)
            Spacer(Modifier.width(8.dp))
            Box(Modifier.widthIn(max = 104.dp)) { NameText(model.soundWords, MossType.footnote, c.text) }
        }
    }
}

/** Everything, whichever app is in front there, one of the apps that play something now, or none; the choice marked. */
@Composable
private fun SoundItems(model: ScreenWatchModel, close: () -> Unit) {
    val c = MossTheme.colors
    @Composable fun row(words: String, chosen: Boolean, tag: String, more: String? = null, source: ScreenSoundSource?) = DropdownMenuItem(
        text = {
            Column(Modifier.widthIn(max = 220.dp)) {
                NameText(words, MossType.body, c.text)
                more?.let { Text(it, style = MossType.footnote, color = c.secondary) }
            }
        },
        trailingIcon = { RadioButton(selected = chosen, onClick = null) },
        onClick = { close(); model.chooseSound(source) }, modifier = Modifier.testTag(tag),
    )
    val now = if (model.hears) model.soundSource else null
    row(phoneText("All sound"), now == ScreenSoundSource.All, "screen-sound-all", source = ScreenSoundSource.All)
    row(phoneText("Only the app in front"), now == ScreenSoundSource.Front, "screen-sound-front", source = ScreenSoundSource.Front)
    val apps = model.soundApps
    if (apps.isNotEmpty()) {
        HorizontalDivider(color = c.stroke)
        Text(phoneText("Only one app"), style = MossType.footnote, color = c.secondary, modifier = Modifier.padding(start = 12.dp, end = 12.dp, top = 10.dp, bottom = 2.dp).semantics { heading() })
        for (a in apps) {
            val mine = (now as? ScreenSoundSource.App)?.app?.id == a.id
            row(a.name, mine, "screen-sound-${a.id}", if (mine && model.soundGone) phoneText("Not open there now") else null, ScreenSoundSource.App(a))
        }
        HorizontalDivider(color = c.stroke)
    }
    row(phoneText("No sound"), now == null, "screen-sound-none", source = null)
}

/** The computer's displays, the shown one marked. */
@Composable
private fun DisplayItems(model: ScreenWatchModel, displays: List<ComputerDisplay>, onShow: (ComputerDisplay) -> Unit) {
    val c = MossTheme.colors
    displays.forEachIndexed { i, d ->
        DropdownMenuItem(
            text = { Text(if (d.main) phoneText("Main display") else phoneText("Display {0}", i + 1), style = MossType.body, color = c.text) },
            trailingIcon = { RadioButton(selected = d.id == model.display.id, onClick = null) },
            onClick = { onShow(d) },
            modifier = Modifier.testTag("screen-show-${d.id}"),
        )
    }
}

@Composable
private fun ClipboardItems(model: ScreenWatchModel, /** Its scope is not the menu's: a paste goes on when the menu has closed. */ paste: () -> Unit, close: () -> Unit) {
    val c = MossTheme.colors
    DropdownMenuItem(
        text = { Text(phoneText("Copy"), style = MossType.body, color = c.text) }, leadingIcon = { Icon(MossIcon.Copy.vector, null, tint = c.text) },
        onClick = { close(); model.copy() }, modifier = Modifier.testTag("screen-copy"),
    )
    DropdownMenuItem(
        text = { Text(phoneText("Paste"), style = MossType.body, color = c.text) }, leadingIcon = { Icon(MossIcon.Paste.vector, null, tint = c.text) },
        // The one place the phone's clipboard is read: this press.
        onClick = { close(); paste() }, modifier = Modifier.testTag("screen-paste"),
    )
}

/** Turning, how touches point and how the watch runs; [holdsAll]: also what has no button of its own where there is little room. */
@Composable
private fun MoreButton(model: ScreenWatchModel, displays: List<ComputerDisplay>, onShow: (ComputerDisplay) -> Unit, turn: () -> Unit, holdsAll: Boolean) {
    val c = MossTheme.colors
    var more by remember { mutableStateOf(false) }
    var sounds by remember { mutableStateOf(false) }
    val paste = pastes(model)
    val context = LocalContext.current
    Box {
        RoundButton(MossIcon.More.vector, phoneText("More")) { more = true }
        DropdownMenu(sounds, { sounds = false }) { SoundItems(model) { sounds = false } }
        DropdownMenu(more, { more = false }) {
            DropdownMenuItem(
                text = { Text(phoneText("Turn the picture"), style = MossType.body, color = c.text) }, leadingIcon = { Icon(MossIcon.RotateDevice.vector, null, tint = c.text) },
                onClick = { more = false; turn() }, modifier = Modifier.testTag("screen-turn"),
            )
            if (holdsAll && displays.size > 1) {
                DisplayItems(model, displays) { more = false; if (it.id != model.display.id) onShow(it) }
                HorizontalDivider(color = c.stroke)
            }
            if (holdsAll && model.canShareClipboard) ClipboardItems(model, paste) { more = false }
            if (holdsAll && model.canChooseSound) DropdownMenuItem(
                text = { Column { Text(phoneText("Sound"), style = MossType.body, color = c.text); Text(model.soundWords, style = MossType.footnote, color = c.secondary) } },
                leadingIcon = { Icon((if (model.hears && !model.soundGone) MossIcon.Volume else MossIcon.Mute).vector, null, tint = c.text) },
                trailingIcon = { Icon(MossIcon.ChevronRight.vector, null, tint = c.text) },
                onClick = { more = false; sounds = true }, modifier = Modifier.testTag("screen-sound"),
            ) else if (holdsAll && model.canHear) DropdownMenuItem(
                text = { Text(phoneText("Sound"), style = MossType.body, color = c.text) }, leadingIcon = { Icon((if (model.hears) MossIcon.Volume else MossIcon.Mute).vector, null, tint = c.text) },
                trailingIcon = { Checkbox(checked = model.hears, onCheckedChange = null) },
                onClick = { model.turnSound(!model.hears); more = false }, modifier = Modifier.testTag("screen-sound"),
            )
            // A menu's heading: to be read, not pressed.
            model.numbers?.let { n ->
                Column(Modifier.padding(start = 12.dp, end = 12.dp, top = 10.dp, bottom = 2.dp).testTag("screen-numbers").semantics(mergeDescendants = true) { heading() }) {
                    Text(n.line, style = MossType.footnote, color = c.secondary)
                    n.why?.let { Text(it, style = MossType.footnote, color = c.secondary) }
                }
            }
            DropdownMenuItem(
                text = { Text(phoneText("Direct touch"), style = MossType.body, color = c.text) },
                trailingIcon = { Checkbox(checked = model.directTouch, onCheckedChange = null) },
                onClick = { model.useDirectTouch(!model.directTouch); ScreenTouch.choose(context, model.directTouch); more = false },
                modifier = Modifier.testTag("screen-direct-touch"),
            )
        }
    }
}

/** The keys the phone's keyboard lacks, in one row that scrolls. A modifier is held for the next key. */
@Composable
private fun ScreenKeyRow(model: ScreenWatchModel) {
    val c = MossTheme.colors
    @Composable fun key(k: ScreenKeys.Soft) {
        val symbol = when (k) {
            ScreenKeys.Soft.left -> MossIcon.ArrowLeft
            ScreenKeys.Soft.up -> MossIcon.ArrowUp
            ScreenKeys.Soft.down -> MossIcon.ArrowDown
            ScreenKeys.Soft.right -> MossIcon.ArrowRight
            else -> null
        }
        OutlinedButton(
            onClick = { model.press(k) }, contentPadding = PaddingValues(horizontal = 12.dp),
            modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp).semantics { contentDescription = k.accessibilityName },
        ) {
            if (symbol == null) NameText(k.label, androidx.compose.material3.LocalTextStyle.current, c.text)
            else Icon(symbol.vector, null, modifier = Modifier.size(18.dp), tint = c.text)
        }
    }
    // Hardware arrows always point in their physical directions.
    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).testTag("screen-keys"), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
            key(ScreenKeys.Soft.escape)
            key(ScreenKeys.Soft.tab)
            for (m in ScreenKeys.modifiers(model.display.os)) OutlinedIconToggleButton(
                checked = m.modifier in model.heldForNext, onCheckedChange = { model.toggle(m.modifier) },
                colors = IconButtonDefaults.outlinedIconToggleButtonColors(contentColor = c.text, checkedContainerColor = c.inverse, checkedContentColor = c.onInverse),
                border = ButtonDefaults.outlinedButtonBorder(),
                modifier = Modifier.width(56.dp).height(48.dp).testTag("screen-key-${m.modifier.name}").semantics { contentDescription = m.name },
            ) { NameText(m.label, androidx.compose.material3.LocalTextStyle.current, androidx.compose.material3.LocalContentColor.current) }
            ScreenKeys.Soft.entries.drop(2).forEach { key(it) }
        }
    }
}

// Touches and the mouse

private fun Offset.pt() = Pt(x.toDouble(), y.toDouble())

private enum class TouchMode { Undecided, Pan, Press, Scroll, Zoom }

/**
 * The touches and the mouse over the picture, as [ScreenGesture]s in the surface's own pixels: a one-finger tap, a two-finger
 * tap, a one-finger drag, a finger held and then dragged, a two-finger drag, and a mouse's or trackpad's pointer, buttons and
 * wheel. A gesture that is cancelled (the system took the touches, the screen went) is reported as cancelled, so every button
 * held is let go. While the screen can't be driven ([active]) it takes none of these. Two fingers apart or together make the picture larger or smaller while
 * there is one ([zooms]): [onPinch] gets the factor since the last report, where, and how far both moved.
 */
@Composable
private fun ScreenTouchSurface(active: Boolean, zooms: Boolean, modifier: Modifier, onPinch: (Double, Pt, Pt) -> Unit, onGesture: (ScreenGesture, Dim) -> Unit) {
    val report by rememberUpdatedState(onGesture)
    val pinch by rememberUpdatedState(onPinch)
    Box(
        modifier
            .pointerInput(active, zooms) { if (active || zooms) watchTouches({ factor, at, by -> if (zooms) pinch(factor, at, by) }) { g, s -> if (active) report(g, s) } }
            .pointerInput(active) { if (active) watchMouse { g, s -> report(g, s) } },
    )
}

private suspend fun PointerInputScope.watchTouches(pinch: (Double, Pt, Pt) -> Unit, report: (ScreenGesture, Dim) -> Unit) {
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
        var apart = 0.0
        var lastApart = 0.0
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
                // The menu at the page's edge sees each touch first, and took this one: the computer gets nothing more of it.
                if (event.changes.any { it.isConsumed }) {
                    if (mode == TouchMode.Pan || mode == TouchMode.Press) report(ScreenGesture.Cancelled, surface())
                    break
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
                        apart = distance(pressed[0].position.pt(), pressed[1].position.pt())
                        lastApart = apart
                        twoStart = start
                        lastCentroid = start
                    } else {
                        val now = centroid(pressed.map { it.position })
                        val start = twoStart ?: now
                        val before = lastCentroid
                        val nowApart = distance(pressed[0].position.pt(), pressed[1].position.pt())
                        // Which of the two it is, is decided by what passes its limit first, and stays.
                        if (!scrolled && mode == TouchMode.Scroll && abs(nowApart - apart) > slop) {
                            mode = TouchMode.Zoom
                            scrolled = true
                        } else if (!scrolled && distance(now, start) > slop) scrolled = true
                        if (mode == TouchMode.Zoom) {
                            if (before != null && lastApart > 0 && nowApart > 0) pinch(nowApart / lastApart, now, Pt(now.x - before.x, now.y - before.y))
                            lastApart = nowApart
                            lastCentroid = now
                        } else if (scrolled && before != null) {
                            report(ScreenGesture.Scroll(now, now.x - before.x, now.y - before.y), surface())
                            lastCentroid = now
                        }
                    }
                } else if (!twoFingers) {
                    val at = pressed[0].position.pt()
                    cur = at
                    if (mode == TouchMode.Undecided && distance(at, downAt) > slop) {
                        mode = TouchMode.Pan
                        // It begins where the finger was put down, not where it was known to be a drag.
                        report(ScreenGesture.Pan(GesturePhase.began, downAt, Pt(at.x - downAt.x, at.y - downAt.y)), surface())
                        report(ScreenGesture.Pan(GesturePhase.changed, at, Pt.zero), surface())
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
                // Its click on the menu's handle is the menu's.
                if (m.isConsumed) continue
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

private fun handleKey(model: ScreenWatchModel, e: KeyEvent, paste: () -> Unit): Boolean {
    val down = when (e.type) {
        KeyEventType.KeyDown -> true
        KeyEventType.KeyUp -> false
        else -> return false
    }
    // Ctrl+V on a keyboard attached to the phone pastes what is on the phone, as on a computer.
    val k = e.nativeKeyEvent
    if (k.keyCode == android.view.KeyEvent.KEYCODE_V && k.isCtrlPressed && !k.isShiftPressed && !k.isAltPressed && !k.isMetaPressed && model.canShareClipboard) {
        if (down && k.repeatCount == 0) paste()
        return true
    }
    // A key with no code (Back, Home, the volume) goes to the system as usual.
    return model.hardwareKey(down, e.nativeKeyEvent.keyCode, e.nativeKeyEvent.metaState)
}

/** What the paste keys do: the phone's clipboard, read at that press. */
@Composable
private fun pastes(model: ScreenWatchModel): () -> Unit {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    return { val now = ScreenClipboard.now(context); scope.launch { model.paste(ScreenClipboard.clip(context, now)) } }
}

/**
 * An invisible view that takes a hardware keyboard's keys while the screen can be driven: each as the computer's virtual key
 * code with the modifiers held. It takes the focus without raising the soft keyboard. Losing the focus lets go of every key
 * held.
 */
@Composable
private fun HardwareKeys(model: ScreenWatchModel) {
    val paste = pastes(model)
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) {
        // After the view is laid out: asking for the focus sooner finds nothing to give it to.
        withFrameNanos { }
        try { focus.requestFocus() } catch (e: Exception) {}
    }
    Box(
        Modifier.size(1.dp).focusRequester(focus)
            .onFocusChanged { if (!it.isFocused) model.cancelKeys() }
            .onPreviewKeyEvent { handleKey(model, it, paste) }
            .focusable(),
    )
}

/** The field goes on with what it holds, its caret at the end; now and then it begins anew. */
internal fun KeyedText.after(next: TextFieldValue): TextFieldValue =
    if (spent) begin().let { TextFieldValue(it, TextRange(it.length)) }
    else if (next.selection == TextRange(next.text.length)) next
    else next.copy(selection = TextRange(next.text.length))

/**
 * An invisible text field that takes the soft keyboard while the person asked for it, and hands what is typed to the model:
 * text as it is committed (an IME's included), Return and Backspace as keys. How its changes are read: [KeyedText]. A hardware
 * keyboard's keys are still sent as keys.
 */
@Composable
private fun SoftKeys(model: ScreenWatchModel) {
    val paste = pastes(model)
    val focus = remember { FocusRequester() }
    val focusManager = LocalFocusManager.current
    val keyed = remember { KeyedText() }
    var value by remember { mutableStateOf(TextFieldValue(keyed.seen, TextRange(keyed.seen.length))) }
    LaunchedEffect(Unit) {
        withFrameNanos { }
        try { focus.requestFocus() } catch (e: Exception) {}
    }
    DisposableEffect(Unit) { onDispose { focusManager.clearFocus() } }
    BasicTextField(
        value = value,
        onValueChange = { next ->
            val change = keyed.changed(next.text)
            repeat(change.back) { model.deleteBackward() }
            if (change.typed.isNotEmpty()) model.type(change.typed)
            value = keyed.after(next)
        },
        singleLine = true,
        textStyle = TextStyle(color = Color.Transparent),
        cursorBrush = SolidColor(Color.Transparent),
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false, keyboardType = KeyboardType.Text, imeAction = ImeAction.Send),
        keyboardActions = KeyboardActions(onAny = { model.press(ScreenKeys.RETURN) }),
        modifier = Modifier.size(1.dp).focusRequester(focus)
            .onFocusChanged { if (!it.isFocused) model.cancelKeys() }
            .onPreviewKeyEvent { handleKey(model, it, paste) },
    )
}
