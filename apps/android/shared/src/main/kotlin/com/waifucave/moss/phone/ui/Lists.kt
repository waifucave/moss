package com.waifucave.moss.phone.ui

import androidx.compose.foundation.gestures.awaitLongPressOrCancellation
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.onLongClick
import com.waifucave.moss.phone.vm.BotRow
import androidx.compose.foundation.background
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.unit.IntOffset
import kotlin.math.roundToInt
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.awaitTouchSlopOrCancellation
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.foundation.clickable
import com.waifucave.moss.phone.model.ChatMessage
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.CodeEnvironment
import com.waifucave.moss.phone.model.CodePage
import com.waifucave.moss.phone.model.projectGroups
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.selected
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitHorizontalTouchSlopOrCancellation
import androidx.compose.foundation.gestures.horizontalDrag
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.graphics.rememberGraphicsLayer
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.Bot
import com.waifucave.moss.phone.model.BotState
import com.waifucave.moss.phone.model.ConnectionState
import com.waifucave.moss.phone.model.SessionNest
import com.waifucave.moss.phone.model.SessionRow
import com.waifucave.moss.phone.vm.*
import kotlinx.coroutines.launch

private val SIDE = 20.dp

/** How far a list's content fades out at an edge it scrolls past (Android's own fading edge, as a View's `requiresFadingEdge`). */
internal val FADING_EDGE = 20.dp

/**
 * Android's fading edge for a lazy list: its content fades out over [top] at the top and [bottom] at the bottom (0 dp: none), only
 * while there is more to scroll that way. Nothing is drawn over the list: its own pixels are faded, so whatever sits under a bar of
 * that height softens there and nowhere else.
 */
internal fun Modifier.fadingEdges(state: LazyListState, top: Dp = FADING_EDGE, bottom: Dp = FADING_EDGE): Modifier =
    graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen).drawWithContent {
        drawContent()
        val h = size.height
        if (h <= 0f) return@drawWithContent
        val t = (top.toPx() / h).coerceIn(0f, 0.5f)
        val b = (bottom.toPx() / h).coerceIn(0f, 0.5f)
        if (t > 0f && state.canScrollBackward) drawRect(Brush.verticalGradient(0f to Color.Transparent, t to Color.Black, 1f to Color.Black), blendMode = BlendMode.DstIn)
        if (b > 0f && state.canScrollForward) drawRect(Brush.verticalGradient(0f to Color.Black, 1f - b to Color.Black, 1f to Color.Transparent), blendMode = BlendMode.DstIn)
    }

/**
 * A bot's conversation goes soft under what stands over it, Android's own scroll edge. [top] is the foot of the bot's name: beside it words
 * are blurred and pale, or where the phone can't blur gone already, so that no half words stand there; over the message box ([bottom]) they
 * pale. Only while there is more to scroll that way ([back], [forward]).
 */
@Composable
internal fun Modifier.softEdges(back: () -> Boolean, forward: () -> Boolean, top: Dp, bottom: Dp): Modifier {
    val whole = rememberGraphicsLayer(); val clear = rememberGraphicsLayer(); val soft = rememberGraphicsLayer()
    return drawWithContent {
        val t = if (back()) (top + EDGE_UNDER_NAME).toPx() else 0f
        val b = if (forward()) bottom.toPx().coerceAtMost(size.height) else 0f
        if (size.minDimension < 1f || t <= 0f && b <= 0f) { drawContent(); return@drawWithContent }
        whole.record { this@drawWithContent.drawContent() }
        clear.compositingStrategy = androidx.compose.ui.graphics.layer.CompositingStrategy.Offscreen
        clear.record {
            drawLayer(whole)
            if (t > 0f) drawRect(Brush.verticalGradient(0f to Color.Transparent, EDGE_CLEAR to Color.Transparent, (EDGE_CLEAR + 1f) / 2 to Color.Black.copy(alpha = 0.45f), 1f to Color.Black, startY = 0f, endY = t),
                size = Size(size.width, t), blendMode = BlendMode.DstIn)
            if (b > 0f) drawRect(Brush.verticalGradient(0f to Color.Black, 0.2f to Color.Black.copy(alpha = 0.7f), 0.5f to Color.Black.copy(alpha = 0.16f), 0.7f to Color.Transparent, 1f to Color.Transparent,
                startY = size.height - b, endY = size.height), topLeft = Offset(0f, size.height - b), size = Size(size.width, b), blendMode = BlendMode.DstIn)
        }
        if (t > 0f && android.os.Build.VERSION.SDK_INT >= 31) {
            val r = 5.dp.toPx()
            soft.compositingStrategy = androidx.compose.ui.graphics.layer.CompositingStrategy.Offscreen
            soft.renderEffect = androidx.compose.ui.graphics.BlurEffect(r, r, androidx.compose.ui.graphics.TileMode.Decal)
            soft.clip = true
            soft.record(size = androidx.compose.ui.unit.IntSize(size.width.toInt(), t.toInt())) {
                drawLayer(whole)
                drawRect(Brush.verticalGradient(0f to Color.Transparent, 0.3f to Color.Transparent, 0.62f to Color.Black.copy(alpha = 0.22f), 0.86f to Color.Black.copy(alpha = 0.5f), 1f to Color.Transparent, startY = 0f, endY = t),
                    blendMode = BlendMode.DstIn)
            }
            drawLayer(soft)
        }
        drawLayer(clear)
    }
}
/** What passes under a page's foot (its search, the tabs) pales there, as under the chat's message box. */
@Composable
internal fun Modifier.softFoot(bottom: Dp, more: () -> Boolean) = softEdges({ false }, more, 0.dp, bottom)

/** How far under the name what scrolls is whole again, and up to where of the way nothing sharp is left: a little under the name's foot. */
private val EDGE_UNDER_NAME = 22.dp
private const val EDGE_CLEAR = 0.8f

/**
 * The list scrolls between the fixed app bar and bottom search control.
 */
@Composable
private fun ListWithTop(bottom: @Composable () -> Unit, top: @Composable ColumnScope.() -> Unit, list: @Composable (PaddingValues, LazyListState) -> Unit) {
    val state = rememberLazyListState()
    Column(Modifier.fillMaxSize()) {
        Column(Modifier.fillMaxWidth().testTag("list-top").semantics { isTraversalGroup = true }, content = top)
        Box(Modifier.weight(1f).fillMaxWidth()) {
            list(PaddingValues(top = 4.dp, bottom = 24.dp), state)
        }
        bottom()
    }
}

@Composable
internal fun BottomSearch(query: String, prompt: String, /** The keys asked for it: the cursor goes in. */ asked: Int = 0, change: (String) -> Unit) {
    val field = remember { FocusRequester() }
    LaunchedEffect(asked) { if (asked > 0) { withFrameNanos { }; field.requestFocus() } }
    OutlinedTextField(query, change, singleLine = true, shape = CircleShape,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp).focusRequester(field).testTag("panel-search"),
        placeholder = { NameText(prompt, MossType.body, MossTheme.colors.secondary) },
        leadingIcon = { Icon(MossIcon.Search.vector, null) },
        trailingIcon = if (query.isBlank()) null else ({ IconButton(onClick = { change("") }) { Icon(MossIcon.Close.vector, phoneText("Clear search")) } }))
}

private val PanelCorners = RoundedCornerShape(24.dp)
/** The soft shadow and the thin border our floating lists have (a held message's menu). A closed panel lies just beside the screen: its shadow would show. */
@Composable
private fun Modifier.panelEdge(drawer: DrawerState) =
    if (drawer.isClosed && !drawer.isAnimationRunning) this else shadow(10.dp, PanelCorners).bubbleRim(PanelCorners)
@Composable
private fun panelColor() = MossTheme.colors.background

/** MOSS's side panel: a touch greyer than the page it lies over. */
@Composable
internal fun drawerColor() = MossTheme.colors.text.copy(alpha = 0.035f).compositeOver(MossTheme.colors.background)

/** A bot in the person's hand: the list as it stood, the finger, and where the bot would land. Pixels down the panel's list. */
private data class HeldBot(val id: String, val from: Int, val places: RailPlaces, val ids: List<String>, val grip: Float, val start: Float,
                           val finger: Float, val landing: RailPlaces.Landing, val moved: Boolean = false, val settling: Boolean = false)

@Composable
private fun BotRail(model: BotsListModel, cards: CardsModel, current: String?, botLook: (Bot) -> Unit, botSettings: (Bot) -> Unit,
                    onSettings: () -> Unit, onNew: () -> Unit, pick: (Bot) -> Unit) {
    val c = MossTheme.colors
    val rows = model.pinned + model.others
    val rail = rememberLazyListState()
    val scope = rememberCoroutineScope()
    val still = LocalStill.current || animationsOff()
    val haptic = LocalHapticFeedback.current
    val density = LocalDensity.current
    // Read from the model at the moment it is asked, not from the composition that drew the list.
    fun places() = with(density) { RailPlaces(model.pinned.size + model.others.size, model.pinned.size, 56.dp.toPx(), 8.dp.toPx(), 1.dp.toPx()) }
    var held by remember { mutableStateOf<HeldBot?>(null) }
    /** The bot whose menu is open. */
    var menu by remember { mutableStateOf<String?>(null) }
    /** Where the bot in the hand is drawn once it is let go. */
    val settle = remember { Animatable(0f) }

    // While one is held its open place stands where it would land, and nothing else changes.
    val hand = held
    val pinnedCount = hand?.let(::pinnedCountOf) ?: model.pinned.size
    val lined = (hand?.places ?: places()).lined
    val shown = if (hand == null) rows else hand.ids.filter { it != hand.id }.toMutableList().apply { add(hand.landing.at.coerceAtMost(size), hand.id) }
        .mapNotNull { id -> rows.firstOrNull { it.id == id } }
    val lines: List<BotRow?> = if (lined) shown.take(pinnedCount) + null + shown.drop(pinnedCount) else shown

    /** The list's own start, down the panel: it goes up as the list scrolls. */
    fun listTop(places: RailPlaces, pinned: Int): Float {
        val info = rail.layoutInfo
        val first = info.visibleItemsInfo.firstOrNull() ?: return 0f
        val above = first.index - if (places.lined && first.index > pinned) 1 else 0
        val start = above * (places.row + places.gap) + if (places.lined && first.index > pinned) places.line + places.gap else 0f
        return first.offset + info.beforeContentPadding - start
    }
    fun lift(y: Float): Boolean {
        val p = places(); val rows = model.pinned + model.others
        val i = p.run { val at = y - listTop(this, pinned); (0 until count).firstOrNull { at in middle(it) - row / 2..middle(it) + row / 2 } } ?: return false
        val middle = listTop(p, p.pinned) + p.middle(i)
        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
        held = HeldBot(rows[i].id, i, p, rows.map { it.id }, middle - y, y, y, p.landing(i, p.middle(i)))
        return true
    }
    fun follow(y: Float) {
        val now = held?.takeIf { !it.settling } ?: return
        val moved = now.moved || kotlin.math.abs(y - now.start) > with(density) { 6.dp.toPx() }
        if (!moved) return
        val landing = now.places.landing(now.from, y + now.grip - listTop(now.places, pinnedCountOf(now)))
        if (landing != now.landing) {
            haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
            // The list stays where it is, not with the row that was first in it.
            rail.requestScrollToItem(rail.firstVisibleItemIndex, rail.firstVisibleItemScrollOffset)
        }
        held = now.copy(finger = y, landing = landing, moved = true)
    }
    fun drop(cancelled: Boolean) {
        val now = held?.takeIf { !it.settling } ?: return
        if (!now.moved) { held = null; if (!cancelled) menu = now.id; return }
        val home = now.places.landing(now.from, now.places.middle(now.from))
        val back = cancelled || now.landing == home
        val last = now.copy(landing = if (back) home else now.landing, settling = true)
        scope.launch {
            settle.snapTo(now.finger + now.grip)
            held = last
            if (!still) settle.animateTo(listTop(last.places, pinnedCountOf(last)) + last.places.middle(last.landing.at, pinnedCountOf(last)), tween(160))
            held = null
            if (!back) model.place(last.id, last.landing.place)
        }
    }
    LaunchedEffect(held?.id) {
        val reach = with(density) { 48.dp.toPx() }; val most = with(density) { 540.dp.toPx() }
        var last = withFrameNanos { it }
        while (held != null) {
            val time = withFrameNanos { it }
            val seconds = ((time - last) / 1e9f).coerceIn(0f, 0.1f)
            last = time
            val now = held ?: break
            if (!now.moved || now.settling) continue
            val by = RailPlaces.drift(now.finger, rail.layoutInfo.viewportSize.height.toFloat(), reach, most) * seconds
            if (by != 0f && rail.scrollBy(by) != 0f) follow(held?.finger ?: break)
        }
    }

    val selectedIndex = rows.indexOfFirst { it.id == current }
    val marker = remember(current, selectedIndex) { Animatable(selectedIndex.toFloat()) }
    var selectedId by remember(current) { mutableStateOf(current) }
    val chosen = rows.firstOrNull { it.id == selectedId }
    val accent = chosen?.let { CardPalette.botAccent(it.bot.name, it.bot.face) }
    val color = accent?.let { CardPalette.colour(it, c.dark) } ?: c.text
    fun select(bot: Bot) {
        val target = rows.indexOfFirst { it.id == bot.id }
        if (still || selectedIndex < 0 || target == selectedIndex) { pick(bot); return }
        selectedId = bot.id
        scope.launch {
            marker.animateTo(target.toFloat(), tween(220))
            pick(bot)
        }
    }
    val lifting by rememberUpdatedState<(Float) -> Boolean> { lift(it) }
    val following by rememberUpdatedState<(Float) -> Unit> { follow(it) }
    val dropping by rememberUpdatedState<(Boolean) -> Unit> { drop(it) }
    Box(Modifier.fillMaxSize().systemBarsPadding().padding(vertical = 8.dp).clipToBounds()) {
        val ground = drawerColor()
        // The faces fade out at both ends instead of being cut off.
        Box(Modifier.fillMaxSize().padding(vertical = 52.dp).clipToBounds().drawWithContent {
            drawContent()
            val fade = 22.dp.toPx()
            if (rail.canScrollBackward) drawRect(Brush.verticalGradient(listOf(ground, ground.copy(alpha = 0f)), 0f, fade), size = Size(size.width, fade))
            if (rail.canScrollForward) drawRect(Brush.verticalGradient(listOf(ground.copy(alpha = 0f), ground), size.height - fade, size.height),
                Offset(0f, size.height - fade), Size(size.width, fade))
        }) {
            // Held for a moment a bot is lifted, and from then on the finger is this list's: no tap, no scroll. A finger that moves
            // sooner scrolls the list or swipes the panel, as ever.
            LazyColumn(Modifier.fillMaxSize().testTag("bot-rail").pointerInput(Unit) {
                awaitEachGesture {
                    val down = awaitFirstDown(requireUnconsumed = false)
                    val hold = awaitLongPressOrCancellation(down.id) ?: return@awaitEachGesture
                    if (!lifting(hold.position.y)) return@awaitEachGesture
                    var lifted = false
                    try {
                        while (true) {
                            val change = awaitPointerEvent(PointerEventPass.Initial).changes.firstOrNull { it.id == down.id } ?: break
                            change.consume()
                            if (!change.pressed) { lifted = true; break }
                            following(change.position.y)
                        }
                    } finally { dropping(!lifted) }
                }
            }, state = rail, horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp),
                contentPadding = PaddingValues(vertical = 4.dp)) {
                items(lines, key = { it?.id ?: " line" }) { row ->
                    val moves = if (still) Modifier else Modifier.animateItem(fadeInSpec = null, fadeOutSpec = null)
                    if (row == null) { Box(moves.size(24.dp, 1.dp).background(c.text.copy(alpha = 0.14f), CircleShape).testTag("rail-line")); return@items }
                    val privateEntry = LocalPrivateRequests.current?.pending?.any { it.bot == row.id } == true
                    val waiting = privateEntry || cards.cards.any { (it.bot == row.id || it.session == row.bot.mainSession) && cards.note(it) == null }
                    val active = row.id == selectedId
                    val mood = moodOf(row, waiting)
                    Box(moves.size(56.dp).graphicsLayer { alpha = if (held?.id == row.id) 0f else 1f }.pointerInput(row.id) {
                        awaitEachGesture {
                            val down = awaitFirstDown(requireUnconsumed = false)
                            val drag = awaitHorizontalTouchSlopOrCancellation(down.id) { change, dx ->
                                if (dx < 0) change.consume()
                            } ?: return@awaitEachGesture
                            var end = drag.position.x
                            if (horizontalDrag(drag.id) { change -> end = change.position.x; change.consume() }
                                && down.position.x - end >= 24.dp.toPx()) menu = row.id
                        }
                    }.clip(CircleShape)
                        .clickable { select(row.bot) }
                        .semantics {
                            contentDescription = row.bot.name + ", " + mood.name + if (privateEntry) phoneText(", Private entry requested") else ""; selected = active
                            onLongClick(phoneText("Options")) { menu = row.id; true }
                            customActions = listOf(phoneText("Move up") to -1, phoneText("Move down") to 1).filter { model.canStep(row.id, it.second) }
                                .map { (label, by) -> CustomAccessibilityAction(label) { model.step(row.id, by); true } }
                        }
                        .testTag("rail-" + row.id), contentAlignment = Alignment.Center) {
                        BotInPanel(row.bot, mood)
                        if (waiting) WaitingDot(10.dp, Modifier.align(Alignment.TopEnd).padding(7.dp))
                        if (row.unread) UnreadDot(10.dp, Modifier.align(Alignment.BottomEnd).padding(7.dp))
                        DropdownMenu(menu == row.id, { menu = null }) {
                            DropdownMenuItem({ Text(phoneText("Customize")) }, onClick = { menu = null; botLook(row.bot) })
                            DropdownMenuItem({ Text(phoneText("Bot settings")) }, onClick = { menu = null; botSettings(row.bot) })
                            DropdownMenuItem({ Text(if (model.isPinned(row.id)) phoneText("Unpin") else phoneText("Pin")) },
                                onClick = { menu = null; model.togglePin(row.id) })
                        }
                    }
                }
            }
            // The marker is a single sibling of the scrolling faces. It follows their measured position.
            if (chosen != null && held?.id != chosen.id) Box(Modifier.offset {
                val p = held?.places ?: places()
                val pinned = held?.let(::pinnedCountOf) ?: p.pinned
                val at = if (held != null) shown.indexOfFirst { it.id == chosen.id }.toFloat() else marker.value
                val low = kotlin.math.floor(at).toInt()
                val middle = p.middle(low, pinned) + (p.middle(low + 1, pinned) - p.middle(low, pinned)) * (at - low)
                val y = if (rail.layoutInfo.visibleItemsInfo.isEmpty()) -30.dp.toPx() else listTop(p, pinned) + middle - 15.dp.toPx()
                IntOffset(0, y.roundToInt())
            }.size(4.dp, 30.dp).background(color, RoundedCornerShape(topEnd = 3.dp, bottomEnd = 3.dp))
                .testTag("selected-bot-edge"))
            held?.let { now -> rows.firstOrNull { it.id == now.id } }?.let { row ->
                Box(Modifier.align(Alignment.TopCenter).size(56.dp).graphicsLayer {
                    val now = held ?: return@graphicsLayer
                    translationY = (if (now.settling) settle.value else now.finger + now.grip) - size.height / 2
                    val scale = if (now.settling) 1f else 1.16f
                    scaleX = scale; scaleY = scale
                }.testTag("bot-in-hand"), contentAlignment = Alignment.Center) { BotInPanel(row.bot, moodOf(row, false)) }
            }
        }
        IconButton(onClick = onNew, modifier = Modifier.align(Alignment.TopCenter).background(drawerColor(), CircleShape)) {
            Icon(MossIcon.Plus.vector, phoneText("New bot"), tint = c.text)
        }
        Box(Modifier.align(Alignment.BottomCenter)) { ProfileButton(onSettings) }
    }
}

/** How many stand above the line while a bot is held. */
private fun pinnedCountOf(held: HeldBot) = held.places.pinned - (if (held.from < held.places.pinned) 1 else 0) + (if (held.landing.place.pinned) 1 else 0)

@Composable
internal fun BotDrawer(model: BotsListModel, cards: CardsModel, current: String?, botLook: (Bot) -> Unit, botSettings: (Bot) -> Unit,
                       onSettings: () -> Unit, onNew: () -> Unit, pick: (Bot) -> Unit, enabled: Boolean = true,
                       content: @Composable (() -> Unit) -> Unit) {
    val drawer = rememberDrawerState(DrawerValue.Closed)
    val scope = rememberCoroutineScope()
    androidx.activity.compose.BackHandler(drawer.isOpen) { scope.launch { drawer.close() } }
    DrawerFeedback(drawer)
    ModalNavigationDrawer(drawerState = drawer, gesturesEnabled = enabled && drawer.isOpen,
        modifier = Modifier.fillMaxSize(), drawerContent = {
        ModalDrawerSheet(Modifier.padding(bottom = LocalTabSpace.current).width(76.dp).panelEdge(drawer).clip(PanelCorners), drawerShape = PanelCorners,
            drawerContainerColor = drawerColor(), windowInsets = WindowInsets(0,0,0,0)) {
            if (enabled) CompositionLocalProvider(LocalStill provides (LocalStill.current || drawer.isClosed)) {
                BotRail(model, cards, current, botLook, botSettings, onSettings, {
                    scope.launch { drawer.close() }
                    onNew()
                }) { bot ->
                    scope.launch { drawer.close() }
                    pick(bot)
                }
            }
        }
    }) {
        Box(Modifier.fillMaxSize().then(if (enabled) Modifier.openPanel(drawer) { scope.launch { drawer.open() } } else Modifier)) {
            CompositionLocalProvider(LocalEntryCovered provides (drawer.isOpen || drawer.isAnimationRunning)) {
                content { scope.launch { drawer.open() } }
            }
        }
    }
}

@Composable
private fun ProfileButton(open: () -> Unit) {
    val c = MossTheme.colors
    FilledTonalIconButton(onClick = open, modifier = Modifier.size(48.dp),
        colors = IconButtonDefaults.filledTonalIconButtonColors(containerColor = if (c.dark) Color(0xff393939) else Color(0xffd9d9d9))) {
        Icon(MossIcon.Account.vector, phoneText("Settings"), tint = c.text)
    }
}

@Composable
private fun DrawerFeedback(drawer: DrawerState) {
    val haptic = LocalHapticFeedback.current
    LaunchedEffect(drawer) {
        var last = drawer.currentValue
        snapshotFlow { drawer.currentValue }.collect { next ->
            if (next != last) {
                last = next
                haptic.performHapticFeedback(if (next == DrawerValue.Open) HapticFeedbackType.LongPress else HapticFeedbackType.TextHandleMove)
            }
        }
    }
}

/** Children see motion first. A horizontal scroller or selection that has claimed it keeps it. */
private fun Modifier.openPanel(drawer: DrawerState, open: () -> Unit) = pointerInput(drawer) {
    awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = false)
        if (!drawer.isClosed) return@awaitEachGesture
        var horizontal = false
        val drag = awaitTouchSlopOrCancellation(down.id) { change, _ ->
            val d = change.position - down.position
            if (d.x > kotlin.math.abs(d.y) * 1.5f && change.uptimeMillis - down.uptimeMillis < viewConfiguration.longPressTimeoutMillis) {
                horizontal = true
                change.consume()
            }
        } ?: return@awaitEachGesture
        if (!horizontal) return@awaitEachGesture
        var x = drag.position.x
        if (horizontalDrag(drag.id) { change -> x = change.position.x; change.consume() } &&
            x - down.position.x >= 48.dp.toPx()) open()
    }
}

/** Bot search and the empty-host fallback. The face rail remains accessible from both. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BotsScreen(
    model: BotsListModel, cards: CardsModel, computer: String?,
    onSettings: () -> Unit, onBell: () -> Unit, onNew: () -> Unit, onOpen: (Bot) -> Unit,
    onMatch: (Bot, String) -> Unit = { bot, _ -> onOpen(bot) },
    dismiss: (() -> Unit)? = null,
    notices: NoticesModel? = null, onNotices: () -> Unit = {},
    botLook: (Bot) -> Unit = {}, botSettings: (Bot) -> Unit = {},
) {
    val c = MossTheme.colors
    val now = nowMs()
    val scope = rememberCoroutineScope()
    val large = largeText()
    var query by remember { mutableStateOf("") }
    val searching = query.isNotBlank()

    val privatePrompts = LocalPrivateRequests.current?.pending.orEmpty()
    val waiting = buildSet {
        privatePrompts.forEach { add(it.bot) }
        for (card in cards.cards) if (cards.note(card) == null) {
            val b = card.bot
            if (b != null) add(b) else model.rows.firstOrNull { it.bot.mainSession == card.session }?.let { add(it.id) }
        }
    }
    val q = query.trim().lowercase()
    val found = model.rows.filter { q.isEmpty() || it.bot.name.contains(q, true) }
    val matches = remember(q) { mutableStateMapOf<Pair<String, String>, Pair<Bot, ChatMessage>>() }
    var reading by remember(q) { mutableStateOf(q.isNotEmpty()) }
    var incomplete by remember(q) { mutableStateOf(false) }
    LaunchedEffect(q, model.rows.map { it.id }) {
        if (q.isEmpty()) return@LaunchedEffect
        reading = true
        kotlinx.coroutines.delay(300)
        matches.clear()
        incomplete = !model.search(q) { bot, message -> matches[bot.id to message.id] = bot to message }
        reading = false
    }
    val since = (model.connection as? ConnectionState.Unreachable)?.since
    val reconnecting = LocalReconnecting.current

    BotDrawer(model, cards, null, botLook, botSettings, onSettings, onNew, onOpen) { open ->
        Box(Modifier.fillMaxSize().background(c.background).systemBarsPadding().imePadding()) {
            ListWithTop(bottom = {
                BottomSearch(query, phoneText("Search bots and what was said")) { query = it }
            }, top = {
                if (dismiss == null) TopBar(cards.waitingCount, phoneText("New bot"), open, onBell, onNew, rail = true)
                else CenterAlignedTopAppBar(title = { Text(phoneText("Search"), style = MossType.title) },
                    windowInsets = WindowInsets(0, 0, 0, 0),
                    actions = { TextButton(onClick = dismiss) { Text(phoneText("Done")) } })
            }) { padding, state ->
                LazyColumn(Modifier.fillMaxSize().testTag("bots-list"), state = state, contentPadding = padding) {
                    if (notices != null && notices.notices.isNotEmpty() && !searching) item("notices") { NoticesRow(notices, onNotices) }
                    if (model.loadFailed || model.connection != ConnectionState.Connected) {
                        if (reconnecting) item("reconnecting") { ReconnectingLine() }
                        else item("unreachable") { UnreachableNotice(computer, since, { scope.launch { model.load() } }, Modifier.padding(horizontal = SIDE, vertical = 8.dp)) }
                    }
                    if (!searching && model.pinned.isNotEmpty()) item("pinned") {
                        val perRow = if (large) 1 else 3
                        Column(Modifier.padding(start = SIDE, end = SIDE, top = 18.dp, bottom = 8.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                            model.pinned.chunked(perRow).forEach { line ->
                                Row(Modifier.fillMaxWidth()) {
                                    line.forEach { row -> PinnedFace(row, row.id in waiting, { onOpen(row.bot) }, { model.togglePin(row.id) }, Modifier.weight(1f)) }
                                    repeat(perRow - line.size) { Spacer(Modifier.weight(1f)) }
                                }
                            }
                        }
                    }
                    items(if (searching) found else model.others, key = { it.id }) { row ->
                        BotListRow(row, now, row.id in waiting, model.isPinned(row.id), { onOpen(row.bot) }, { model.togglePin(row.id) })
                    }
                    if (searching) {
                        items(matches.values.sortedByDescending { it.second.at }, key = { "hit-${it.first.id}-${it.second.id}" }) { (bot, message) ->
                            Column(Modifier.fillMaxWidth().clickable { onMatch(bot, message.id) }.padding(horizontal = SIDE, vertical = 10.dp)) {
                                NameText(bot.name, MossType.name, c.text)
                                FadingText(message.text, MossType.line, c.secondary, maxLines = 3)
                            }
                        }
                        if (reading) item { LinearProgressIndicator(Modifier.fillMaxWidth()) }
                        if (incomplete) item { Text(phoneText("Some messages couldn’t be searched."), Modifier.padding(SIDE)) }
                    }
                }
            }
            when {
                !model.loaded -> Loading(Modifier.align(Alignment.Center)) { model.load() }
                model.rows.isEmpty() && !model.loadFailed -> EmptyState(MossIcon.Smile.vector, phoneText("No bots yet"), phoneText("Make a bot on your environment and it shows here."),
                    modifier = Modifier.align(Alignment.Center))
                searching && !reading && !incomplete && found.isEmpty() && matches.isEmpty() -> EmptyState(MossIcon.SearchOff.vector, phoneText("No results for “{0}”", query), phoneText("Check the spelling or try a new search."),
                    modifier = Modifier.align(Alignment.Center))
            }
        }
    }
}

internal fun moodOf(row: BotRow, waiting: Boolean): FaceMood = row.activity ?: when {
    row.bot.state == BotState.asleep || row.bot.state == BotState.paused -> FaceMood.asleep
    waiting -> FaceMood.asking
    row.bot.state == BotState.thinking -> FaceMood.thinking
    row.statusLine != null -> FaceMood.working
    else -> (row.bot.state ?: BotState.idle).faceMood
}

@Composable
private fun PinnedFace(row: BotRow, waiting: Boolean, onOpen: () -> Unit, onUnpin: () -> Unit, modifier: Modifier) {
    val c = MossTheme.colors
    var menu by remember { mutableStateOf(false) }
    val label = row.bot.name + (if (waiting) phoneText(", needs you") else "") + (if (row.unread) phoneText(", unread") else "") + (row.statusLine?.let { ", $it" } ?: "")
    Box(modifier) {
        Column(
            Modifier.fillMaxWidth().combinedClickable(onClick = onOpen, onLongClick = { menu = true })
                .clearAndSetSemantics {
                    contentDescription = label; role = Role.Button
                    customActions = listOf(CustomAccessibilityAction(phoneText("Unpin")) { onUnpin(); true })
                },
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Box {
                BotPicture(row.bot, moodOf(row, waiting), 76.dp)
                if (row.unread) UnreadDot(12.dp, Modifier.align(Alignment.BottomEnd))
                if (waiting) WaitingDot(12.dp, Modifier.align(Alignment.TopEnd))
            }
            Spacer(Modifier.height(8.dp))
            NameText(row.bot.name, MossType.footnote, c.secondary, Modifier.testTag("name"))
        }
        DropdownMenu(menu, { menu = false }) { DropdownMenuItem({ Text(phoneText("Unpin")) }, onClick = { menu = false; onUnpin() }) }
    }
}

@Composable
private fun BotListRow(row: BotRow, now: Long, waiting: Boolean, pinned: Boolean, onOpen: () -> Unit, onPin: () -> Unit) {
    val c = MossTheme.colors
    val large = largeText()
    var menu by remember { mutableStateOf(false) }
    val line = row.statusLine ?: when (row.bot.state) {
        BotState.asleep -> row.summary?.last?.text ?: phoneText("Asleep: no environment is available to run it.")
        BotState.paused -> phoneText("Paused")
        else -> row.summary?.last?.text ?: phoneText("No messages yet")
    }
    val pinLabel = if (pinned) phoneText("Unpin") else phoneText("Pin to the top")
    var revealed by remember(row.id) { mutableStateOf(false) }
    Box(Modifier.pointerInput(row.id, revealed) {
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false)
            if (down.position.x < 24.dp.toPx()) return@awaitEachGesture
            var distance = 0f
            val drag = awaitHorizontalTouchSlopOrCancellation(down.id) { change, dx ->
                if (dx < 0 || revealed) {
                    distance = dx
                    change.consume()
                }
            } ?: return@awaitEachGesture
            val finished = horizontalDrag(drag.id) { change ->
                distance += change.position.x - change.previousPosition.x
                change.consume()
            }
            if (finished && distance < -32.dp.toPx()) revealed = true
            if (finished && distance > 32.dp.toPx()) revealed = false
        }
    }) {
        if (revealed) IconButton(modifier = Modifier.align(Alignment.CenterEnd), onClick = { revealed = false; onPin() }) {
            Icon(MossIcon.Pin.vector, pinLabel, tint = c.text)
        }
        Row(
            Modifier.fillMaxWidth().padding(end = if (revealed) 56.dp else 0.dp).combinedClickable(onClick = onOpen, onLongClick = { menu = true })
                .clearAndSetSemantics {
                    contentDescription = "${row.bot.name}. ${if (waiting) "Needs you. " else ""}$line${if (row.unread) ". Unread" else ""}"
                    role = Role.Button
                    customActions = listOf(CustomAccessibilityAction(pinLabel) { onPin(); true })
                }
                .padding(horizontal = SIDE, vertical = 13.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box {
                BotPicture(row.bot, moodOf(row, waiting), if (large) 40.dp else 48.dp)
                if (row.unread) UnreadDot(11.dp, Modifier.align(Alignment.BottomEnd))
            }
            Spacer(Modifier.width(13.dp))
            Column(Modifier.weight(1f)) {
                if (large) {
                    Text(row.bot.name, style = MossType.name, color = c.text)
                    if (row.lastAt > 0) Text(TimeText.stamp(row.lastAt, now), style = MossType.line, color = c.secondary)
                } else Row(verticalAlignment = Alignment.CenterVertically) {
                    NameText(row.bot.name, MossType.name, c.text, Modifier.weight(1f).testTag("name"))
                    if (row.lastAt > 0) Text(TimeText.stamp(row.lastAt, now), style = MossType.line, color = c.secondary)
                }
                Spacer(Modifier.height(2.dp))
                if (large) {
                    if (waiting) NeedsYouTag()
                    FadingText(line, style = MossType.line, color = c.secondary, maxLines = 3)
                } else Row(verticalAlignment = Alignment.CenterVertically) {
                    if (waiting) { NeedsYouTag(); Spacer(Modifier.width(6.dp)) }
                    FadingText(line, style = MossType.line, color = c.secondary, maxLines = 1)
                }
            }
        }
        DropdownMenu(menu, { menu = false }) { DropdownMenuItem({ Text(pinLabel) }, onClick = { menu = false; onPin() }) }
    }
}

/** The session list's menu, and the two parts of it that stand behind one of its rows. */
private enum class ListMenu { Whole, View, More }

/**
 * MOSS Code's first screen: the same top row and plain rows as MOSS, with a session's mark where a bot's face is, grouped by
 * project folder under small grey headings.
 */
@Composable
fun SessionsScreen(
    model: SessionsListModel, cards: CardsModel, computer: String?,
    onSettings: () -> Unit, onBell: () -> Unit, onNew: () -> Unit, onOpen: (SessionRow) -> Unit,
    notices: NoticesModel? = null, onNotices: () -> Unit = {},
    /** MOSS Code's tab bar: a long press on a session offers Add to bar (or Remove from bar). */
    bar: TabBarModel? = null,
    startOpen: Boolean = false,
    /** Another number: the list comes with its search open. */
    searchAsked: Int = 0,
    /** Another number: the list goes away. */
    closeAsked: Int = 0,
    /** Another number: the library opens. */
    libraryAsked: Int = 0,
    selectedSession: String? = null,
    returnTo: ((com.waifucave.moss.phone.model.CodeVisit) -> Unit)? = null,
    client: EngineClient? = null, onProject: (SessionRow) -> Unit = {},
    onNewProject: (() -> Unit)? = null,
    /** The setup guide, for somebody who starts here. */
    onSetup: (() -> Unit)? = null,
    shortcuts: (@Composable (() -> Unit) -> Unit)? = null,
    conversation: (@Composable (() -> Unit) -> Unit)? = null,
) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    var query by remember { mutableStateOf("") }
    val searching = query.isNotBlank()
    if (bar == null) LaunchedEffect(model) { model.run() }
    val waiting = cards.cards.filter { cards.note(it) == null }.mapNotNull { it.session }.toSet()
    val q = query.trim().lowercase()
    var environment by remember { mutableStateOf<String?>(null) }
    var hosts by remember { mutableStateOf(emptyList<CodeEnvironment>()) }
    var details by remember(model) { mutableStateOf(emptyMap<String, com.waifucave.moss.phone.model.SessionDetail>()) }
    var foldedFolders by remember(model) { mutableStateOf(emptySet<Pair<String, String?>>()) }
    fun rowDetail(s: SessionRow) = listOfNotNull(details[s.id]?.turn?.label,
        details[s.id]?.prs?.takeIf { it.isNotEmpty() }?.let { phoneText("PR #{0} · {1}", it.first().number, it.first().status) + if (it.size > 1) " · +${it.size - 1}" else "" }, phoneText("Unread").takeIf { details[s.id]?.turn?.unread == true },
        phoneText("Offline").takeIf { hosts.any { h -> h.name == s.computer && h.state == "offline" } }).joinToString(" · ")
    var order by remember { mutableStateOf("By folder") }
    var newest by remember { mutableStateOf(true) }
    var showSearch by remember { mutableStateOf(false) }
    var more by remember { mutableStateOf(false) }
    var part by remember { mutableStateOf(ListMenu.Whole) }
    var archived by remember { mutableStateOf(false) }
    var restoreFailed by remember { mutableStateOf(false) }
    var restoring by remember { mutableStateOf(false) }
    val drawer = rememberDrawerState(if (startOpen || conversation == null) DrawerValue.Open else DrawerValue.Closed)
    LaunchedEffect(closeAsked) { if (closeAsked > 0) drawer.close() }
    LaunchedEffect(searchAsked) { if (searchAsked > 0) { archived = false; showSearch = true; drawer.open() } }
    var library by remember { mutableStateOf(false) }
    LaunchedEffect(libraryAsked) { if (libraryAsked > 0) library = true }
    var workspace by remember { mutableStateOf<CodePage?>(null) }
    var selectedRoutine by remember { mutableStateOf<com.waifucave.moss.phone.model.CodingRoutine?>(null) }
    if (library && client != null) androidx.compose.ui.window.Dialog({ library = false }, androidx.compose.ui.window.DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        // A dialog has its own window. Its pictures open and close within that window.
        ZoomsFiles {
            LibraryPage(client, emptyList(), LibraryWays({ id ->
                model.sessions.firstOrNull { it.id == id && it.archived != true }?.let {
                    library = false
                    scope.launch { drawer.close() }
                    onOpen(it)
                    true
                } ?: false
            }), nav = { RoundButton(MossIcon.ArrowLeft.vector, phoneText("Back")) { library = false } },
                computers = (hosts.map { it.name } + model.sessions.map { it.computer }).distinct())
        }
    }
    val rows = (if (archived) model.rows.filter { it.isListed && it.archived == true } else model.inLists).filter { row ->
        (environment == null || row.computer == environment) && (q.isEmpty() || listOf(row.title.orEmpty(), row.project, row.branch.orEmpty(), row.codingProject?.name.orEmpty(), details[row.id]?.turn?.label.orEmpty()).any { it.contains(q, true) })
    }.sortedWith(compareByDescending<SessionRow> { it.pinned }.thenBy {
        when {
            order != "Priority" -> 0
            it.id in waiting || it.badge == SessionBadge.needsYou -> 0
            it.badge == SessionBadge.failed -> 1
            it.badge == SessionBadge.running || it.badge == SessionBadge.waiting -> 2
            else -> 3
        }
    }.thenBy { if (newest) -it.updatedAt else it.updatedAt }.thenBy { it.id })
    val byFolder = order == "By folder" && !archived
    val projects = if (archived) emptyList() else projectGroups(rows)
    val nest = SessionNest(if (archived) emptyList() else rows.filter { it.codingProject == null })
    val rest = if (archived) rows else nest.tops
    val pinned = if (byFolder) rest.filter { it.pinned } else emptyList()
    val chats = if (byFolder) rest.filter { it.chat && !it.pinned } else emptyList()
    val byLabel = order == "By label" && !archived
    val groups = if (byLabel) rest.groupBy { details[it.id]?.turn?.label ?: "No label" }.toSortedMap().values.toList()
        else if (byFolder) rest.filterNot { it.pinned || it.chat }.groupBy { it.computer to it.root }.values.toList() else listOf(rest)
    val duplicates = groups.mapNotNull { it.firstOrNull()?.project }.groupingBy { it }.eachCount()
    val since = (model.connection as? ConnectionState.Unreachable)?.since
    val reconnecting = LocalReconnecting.current

    workspace?.let { destination ->
        BottomSheet(phoneText(destination.title), "workspace-" + destination.name, { workspace = null; selectedRoutine = null }) {
            WorkspacePage(destination, model, null, { id ->
                model.rows.firstOrNull { it.id == id }?.let { row ->
                    workspace = null
                    selectedRoutine = null
                    scope.launch { drawer.close() }
                    onOpen(row)
                }
            }, null, selectedRoutine) { workspace = null; selectedRoutine = null }
        }
    }
    LaunchedEffect(drawer.isOpen, client, model.connection) {
        if (drawer.isOpen && client != null) try { val directory = client.codeDirectory(); hosts = directory.environments; details = directory.details }
        catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { hosts = emptyList() }
    }
    fun back() {
        if (archived) { archived = false; query = ""; restoreFailed = false } else scope.launch { drawer.close() }
    }
    androidx.activity.compose.BackHandler(drawer.isOpen) { back() }
    DrawerFeedback(drawer)
    ModalNavigationDrawer(drawerState = drawer, gesturesEnabled = drawer.isOpen,
        modifier = Modifier.fillMaxSize(), drawerContent = {
        ModalDrawerSheet(modifier = Modifier.padding(bottom = LocalTabSpace.current).fillMaxWidth().panelEdge(drawer).clip(PanelCorners), drawerShape = PanelCorners, drawerContainerColor = panelColor(), windowInsets = WindowInsets(0, 0, 0, 0)) {

            CompositionLocalProvider(LocalStill provides (LocalStill.current || drawer.isClosed)) {
                Box(Modifier.fillMaxSize().background(panelColor()).systemBarsPadding().imePadding()) {
                    ListWithTop(bottom = {
                        if (showSearch) BottomSearch(query, phoneText("Search sessions"), asked = searchAsked) { query = it }
                        if (drawer.isOpen) shortcuts?.invoke { scope.launch { drawer.close() } }
                        Row(Modifier.fillMaxWidth().padding(start = SIDE, end = SIDE, bottom = 8.dp).testTag("list-account"), verticalAlignment = Alignment.CenterVertically) {
                            ProfileButton(onSettings)
                            AccountActions(model, drawer.isOpen, { workspace = CodePage.Usage }, onSettings)
                        }
                    }, top = {
                        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                            RoundButton(MossIcon.ArrowLeft.vector, phoneText("Back")) { back() }
                            Box(Modifier.weight(1f), contentAlignment = Alignment.Center) { Text(if (archived) phoneText("Archived") else "MOSS Code", style = MossType.title) }
                            Box {
                                RoundButton(MossIcon.More.vector, phoneText("Session list actions")) { part = ListMenu.Whole; more = true }
                                // As on the iPhone: what is needed often in sight at once, the rest behind View and More.
                                DropdownMenu(more, { more = false }) {
                                    @Composable fun entry(title: String, tag: String = "", chosen: Boolean = false, go: () -> Unit) =
                                        DropdownMenuItem({ Text(title) }, { more = false; go() }, modifier = if (tag.isEmpty()) Modifier else Modifier.testTag(tag),
                                            trailingIcon = if (chosen) ({ Icon(MossIcon.Check.vector, phoneText("Chosen")) }) else null)
                                    @Composable fun within(title: String, to: ListMenu, tag: String) =
                                        DropdownMenuItem({ Text(title) }, { part = to }, modifier = Modifier.testTag(tag), trailingIcon = { Icon(MossIcon.ChevronRight.vector, null) })
                                    @Composable fun back(title: String) {
                                        DropdownMenuItem({ Text(title) }, { part = ListMenu.Whole }, leadingIcon = { Icon(MossIcon.ChevronLeft.vector, phoneText("Back")) })
                                        HorizontalDivider()
                                    }
                                    when (part) {
                                        ListMenu.View -> {
                                            back(phoneText("View"))
                                            listOf("Priority", "By folder", "By time", "By label").forEach { sort -> entry(phoneText(sort), chosen = order == sort) { order = sort } }
                                            HorizontalDivider()
                                            entry(phoneText("Newest first"), chosen = newest) { newest = !newest }
                                            HorizontalDivider()
                                            entry(if (archived) phoneText("Sessions") else phoneText("Archived")) { archived = !archived; query = ""; environment = null; restoreFailed = false }
                                        }
                                        ListMenu.More -> {
                                            back(phoneText("More"))
                                            val features = model.client.code.controls.collectAsState().value.features
                                            if (client != null && !archived) entry(phoneText("Library")) { library = true }
                                            // (Usage is under Account, as on the iPhone; Account stands at the foot of this list.)
                                            if (LocalDemoExamples.current == null) listOf(CodePage.Projects, CodePage.Routines, CodePage.Memory).forEach { page -> entry(phoneText(page.title)) { workspace = page } }
                                            val old = listOfNotNull(CodePage.Older.takeIf { "archive" in features }, CodePage.Import.takeIf { "outside" in features })
                                            if (old.isNotEmpty()) HorizontalDivider()
                                            old.forEach { page -> entry(phoneText(page.title)) { workspace = page } }
                                        }
                                        ListMenu.Whole -> {
                                            entry(phoneText("New session")) { scope.launch { drawer.close() }; onNew() }
                                            if (LocalDemoExamples.current == null && onNewProject != null) entry(phoneText("New project")) { onNewProject() }
                                            entry(if (showSearch) phoneText("Close search") else phoneText("Search")) { showSearch = !showSearch; query = "" }
                                            if (cards.waitingCount > 0) entry(phoneText("Needs you ({0})", cards.waitingCount)) { onBell() }
                                            HorizontalDivider()
                                            if (returnTo != null) listOf(-1 to phoneText("Go back"), 1 to phoneText("Go forward")).forEach { (delta, title) ->
                                                if (model.neighbour(delta) != null) entry(title, if (delta == -1) "go-back" else "go-forward") {
                                                    model.travel(delta)?.let { scope.launch { drawer.close() }; returnTo(it) }
                                                }
                                            }
                                            within(phoneText("View"), ListMenu.View, "list-menu-view")
                                            within(phoneText("More"), ListMenu.More, "list-menu-more")
                                            entry(phoneText("Settings")) { onSettings() }
                                        }
                                    }
                                }
                            }
                        }
                        LazyRow(contentPadding = PaddingValues(horizontal = SIDE), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            item { FilterChip(environment == null, { environment = null }, label = { Text(phoneText("All")) }, shape = CircleShape, border = null) }
                            items((hosts + model.sessions.map { CodeEnvironment(it.computer, null) }).distinctBy { it.name }) { host ->
                                FilterChip(environment == host.name, { environment = host.name }, label = { Text(host.name) },
                                    leadingIcon = { StatusDot(host.state ?: "Unknown") }, shape = CircleShape, border = null)
                            }
                        }
                    }) { padding, state ->
                        LazyColumn(Modifier.fillMaxSize().testTag("sessions-list").fadingEdges(state, bottom = 0.dp), state = state, contentPadding = padding) {
                            if (notices != null && notices.notices.isNotEmpty() && !searching) item("notices") { NoticesRow(notices, onNotices) }
                            if (model.loadFailed || model.connection != ConnectionState.Connected) {
                                if (reconnecting) item("reconnecting") { ReconnectingLine() }
                                else item("unreachable") { UnreachableNotice(computer, since, { scope.launch { model.load() } }, Modifier.padding(horizontal = SIDE, vertical = 8.dp)) }
                            }
                            if (searching && !archived && client != null) item("message-hits") {
                                SearchAcross(model, q, environment, { s, seq ->
                                    scope.launch { drawer.close() }
                                    if (seq != null) bar?.conversation(s)?.targetSeq = seq
                                    onOpen(s)
                                }, { selectedRoutine = null; workspace = it }, { library = true }, onSettings, onNew) {
                                    selectedRoutine = it
                                    workspace = CodePage.Routines
                                }
                            }
                            if (restoreFailed) item { Text(phoneText("Couldn’t restore the session. Try again."), color = c.destructive, modifier = Modifier.padding(SIDE)) }
                            if (pinned.isNotEmpty()) {
                                item { GroupHeading(phoneText("Pinned"), Modifier.padding(start = SIDE, top = 12.dp)) }
                                items(nest.opened(pinned), key = { it.id }) { s -> SessionListRow(s, false, s.id in waiting, bar, s.id == selectedSession, nest.depth(s), rowDetail(s), model = model) { scope.launch { drawer.close() }; onOpen(s) } }
                            }
                            if (byFolder && q.isEmpty() && client != null) item("library") {
                                Row(Modifier.fillMaxWidth().clickable { library = true }.testTag("open-library").padding(horizontal = SIDE).heightIn(min = 50.dp), verticalAlignment = Alignment.CenterVertically) {
                                    Icon(MossIcon.Library.vector, null)
                                    Spacer(Modifier.width(10.dp))
                                    NameText(phoneText("Library"), MossType.name, c.text)
                                }
                            }
                            if (projects.isNotEmpty()) item { GroupHeading(phoneText("Projects"), Modifier.padding(start = SIDE, top = 12.dp)) }
                            for (group in projects) {
                                item("project/" + group.project.id) {
                                    val lead = group.lead
                                    Row(Modifier.fillMaxWidth().clickable(enabled = lead != null) {
                                        if (lead != null) { scope.launch { drawer.close() }; onOpen(lead) }
                                    }.testTag("project-" + group.project.id).padding(horizontal = SIDE).heightIn(min = 50.dp),
                                        verticalAlignment = Alignment.CenterVertically) {
                                        Icon(MossIcon.People.vector, null)
                                        Spacer(Modifier.width(10.dp))
                                        NameText(group.project.name, MossType.name, c.text, Modifier.weight(1f))
                                    }
                                }
                                items(group.rows, key = { it.id }) { row ->
                                    SessionListRow(row, true, row.id in waiting, bar, row.id == selectedSession, detail = rowDetail(row), model = model) {
                                        scope.launch { drawer.close() }
                                        onOpen(row)
                                    }
                                }
                            }
                            if (chats.isNotEmpty()) {
                                item { Row(Modifier.fillMaxWidth().padding(start = SIDE, end = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                                    GroupHeading(phoneText("Chats"), Modifier.weight(1f))
                                    IconButton(onClick = { scope.launch { drawer.close() }; onProject(chats.first()) }) { Icon(MossIcon.Edit.vector, phoneText("New chat"), tint = c.secondary, modifier = Modifier.size(22.dp)) }
                                } }
                                items(chats, key = { it.id }) { s -> SessionListRow(s, false, s.id in waiting, bar, s.id == selectedSession, detail = rowDetail(s), model = model) { scope.launch { drawer.close() }; onOpen(s) } }
                            }
                            if (byFolder && groups.isNotEmpty()) item { GroupHeading(phoneText("Folders"), Modifier.padding(start = SIDE, top = 12.dp)) }
                            for (group in groups) {
                                if (byLabel) item { GroupHeading(details[group.first().id]?.turn?.label ?: phoneText("No label"), Modifier.padding(start = SIDE, top = 12.dp)) }
                                val folderKey = group.firstOrNull()?.let { it.computer to it.root }
                                val folded = byFolder && folderKey != null && folderKey in foldedFolders && !searching
                                if (byFolder) item {
                                    val first = group.first()
                                    Row(Modifier.fillMaxWidth().padding(start = SIDE, end = 12.dp).heightIn(min = 50.dp), verticalAlignment = Alignment.CenterVertically) {
                                        IconButton(onClick = {
                                            val key = first.computer to first.root
                                            foldedFolders = if (folded) foldedFolders - key else foldedFolders + key
                                        }) { Icon((if (folded) MossIcon.Folder else MossIcon.FolderOpen).vector, if (folded) phoneText("Expand folder") else phoneText("Collapse folder")) }
                                        StatusDot(hosts.firstOrNull { it.name == first.computer }?.state ?: "Unknown")
                                        // As far from its name as an environment's in the head.
                                        Spacer(Modifier.width(8.dp))
                                        Column(Modifier.weight(1f)) {
                                            NameText(first.project.ifBlank { phoneText("No folder") }, MossType.name, c.text)
                                            if ((duplicates[first.project] ?: 0) > 1) NameText(first.computer, MossType.footnote, c.secondary)
                                        }
                                        if (!first.root.isNullOrBlank()) IconButton(onClick = { scope.launch { drawer.close() }; onProject(first) }) {
                                            Icon(MossIcon.Edit.vector, phoneText("New session in ") + first.project, tint = c.secondary, modifier = Modifier.size(22.dp))
                                        }
                                    }
                                }
                                if (!folded) items(if (archived) group else nest.opened(group), key = { it.id }) { s ->
                                    SessionListRow(s, byFolder, s.id in waiting, if (archived) null else bar, s.id == selectedSession, nest.depth(s), rowDetail(s), model = model) {
                                        if (!archived) { scope.launch { drawer.close() }; onOpen(s) }
                                        else if (!restoring) scope.launch {
                                            restoring = true
                                            try {
                                                model.organize(s.id, com.waifucave.moss.phone.model.SessionEdit.Archived(false))
                                                archived = false; query = ""; restoreFailed = false
                                            } catch (e: kotlinx.coroutines.CancellationException) { throw e }
                                            catch (_: Exception) { restoreFailed = true }
                                            finally { restoring = false }
                                        }
                                    }
                                }
                            }
                        }
                    }
                    when {
                        !model.loaded -> Loading(Modifier.align(Alignment.Center)) { model.load() }
                        archived && rows.isEmpty() && !restoreFailed -> Text(phoneText("No archived sessions"), modifier = Modifier.align(Alignment.Center))
                        !archived && model.groups.isEmpty() && !model.loadFailed -> EmptyState(MossIcon.Terminal.vector, phoneText("No sessions"), phoneText("Start one here, or on your environment."),
                            phoneText("New session") to { scope.launch { drawer.close() }; onNew() }, Modifier.align(Alignment.Center),
                            more = onSetup?.takeIf { "account" in model.client.code.controls.collectAsState().value.features }?.let { phoneText("Setup guide") to it })
                        searching && q.isNotEmpty() && rows.isEmpty() -> EmptyState(MossIcon.SearchOff.vector, phoneText("No results for “{0}”", query), phoneText("Check the spelling or try a new search."),
                            modifier = Modifier.align(Alignment.Center))
                    }
                }
            }
        }
    }) {
        if (conversation != null) Box(Modifier.fillMaxSize().openPanel(drawer) { scope.launch { drawer.open() } }) {
            conversation { scope.launch { drawer.open() } }
        }
        else Box(Modifier.fillMaxSize().background(c.background).systemBarsPadding()) {
            if (drawer.isClosed) TopBar(cards.waitingCount, phoneText("New session"), { scope.launch { drawer.open() } }, onBell, onNew)
            EmptyState(MossIcon.Terminal.vector, phoneText("No session open"), phoneText("Start one, or pick one from your sessions."),
                phoneText("Sessions") to { scope.launch { drawer.open() } }, Modifier.align(Alignment.Center))
        }
    }
}

/** What a session that ended wears, the iPhone's: a cross in a ring when it failed, a square in one when it was stopped. */
internal val SessionBadge.ring: MossIcon? get() = when (this) {
    SessionBadge.failed -> MossIcon.Dismiss
    SessionBadge.stopped -> MossIcon.StopCircle
    else -> null
}

/** Red says that the person is needed, and nothing else; every mark stands on one middle. */
@Composable
internal fun SessionMark(badge: SessionBadge) {
    if (badge == SessionBadge.none) return
    val c = MossTheme.colors
    Box(Modifier.width(20.dp), contentAlignment = Alignment.Center) { when (badge) {
        // A whole red disc, its mark in the page's own colour, as on the iPhone.
        SessionBadge.needsYou -> Box(Modifier.size(18.dp).semantics { contentDescription = phoneText(badge.text) }.drawBehind {
            drawCircle(c.destructive)
            drawLine(c.background, Offset(center.x, 5.dp.toPx()), Offset(center.x, 9.6.dp.toPx()), 2.2.dp.toPx(), StrokeCap.Round)
            drawCircle(c.background, 1.25.dp.toPx(), Offset(center.x, 13.1.dp.toPx()))
        })
        SessionBadge.running, SessionBadge.waiting -> StatusDot(badge.text)
        else -> badge.ring?.let { Icon(it.vector, phoneText(badge.text), tint = c.secondary, modifier = Modifier.size(20.dp)) }
    } }
}

@Composable
private fun SessionListRow(s: SessionRow, grouped: Boolean, waiting: Boolean, bar: TabBarModel?, current: Boolean, depth: Int = 0, detail: String = "", model: SessionsListModel, onOpen: () -> Unit) {
    val controls by model.client.code.controls.collectAsState()
    val canDelete = "deleteSession" in controls.features && model.offersDeletion(s)
    var asking by remember(s.id) { mutableStateOf(false) }
    if (asking) DeleteSessionDialog(s, model) { asking = false }
    if (canDelete) {
        SwipeSessionRow(s, model, { asking = true }) {
            SessionRowContent(s, grouped, waiting, bar, current, depth, detail, onOpen) { asking = true }
        }
    } else SessionRowContent(s, grouped, waiting, bar, current, depth, detail, onOpen, null)
}

@Composable
private fun SessionRowContent(s: SessionRow, grouped: Boolean, waiting: Boolean, bar: TabBarModel?, current: Boolean, depth: Int, detail: String, onOpen: () -> Unit, remove: (() -> Unit)?) {
    val c = MossTheme.colors
    var menu by remember { mutableStateOf(false) }
    val onBar = bar?.isOnBar(s.id) == true
    val barLabel = if (onBar) phoneText("Remove from bar") else phoneText("Add to bar")
    val barToggle = { if (onBar) bar?.remove(s.id) else bar?.add(s.id); Unit }
    val title = if (s.isProjectLead && grouped) phoneText("Main agent") else s.title ?: phoneText(s.untitled)
    val needs = waiting || s.badge == SessionBadge.needsYou
    val look = AgentLook.of(s.backend)
    Box {
    if (current) Box(Modifier.align(Alignment.CenterStart).size(4.dp, 30.dp)
        .background(c.text, RoundedCornerShape(topEnd = 3.dp, bottomEnd = 3.dp)).testTag("selected-session-edge"))
    Row(
        Modifier.fillMaxWidth().combinedClickable(onClick = onOpen, onLongClick = if (bar != null || remove != null) ({ menu = true }) else null)
            .clearAndSetSemantics {
                selected = current
                contentDescription = (if (s.archived == true) phoneText("Restore ") else if (s.pinned) phoneText("Pinned. ") else "") + "$title. ${s.computer}. ${look.name}${s.model?.let { ", $it" } ?: ""}. ${if (needs) phoneText("Needs you") else phoneText(s.badge.text)}" + if (detail.isEmpty()) "" else ". $detail"
                role = Role.Button
                customActions = buildList {
                    if (bar != null && (onBar || !bar.isFull)) add(CustomAccessibilityAction(barLabel) { barToggle(); true })
                    if (remove != null) add(CustomAccessibilityAction(phoneText("Delete")) { remove(); true })
                }
            }
            .heightIn(min = 50.dp).padding(start = (if (grouped) 56.dp else SIDE) + 20.dp * depth.coerceAtMost(4), end = SIDE, top = 10.dp, bottom = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            FadingText(title, MossType.body, c.text, maxLines = if (largeText()) 3 else 1, modifier = Modifier.testTag("name"))
            if (detail.isNotEmpty()) Text(detail, style = MossType.footnote, color = c.secondary)
        }
        Spacer(Modifier.width(12.dp))
        if (s.archived == true) Text(phoneText("Restore"), color = c.text) else {
            if (s.pinned) Icon(MossIcon.Pin.vector, null, tint = c.secondary, modifier = Modifier.size(18.dp))
            SessionMark(if (needs) SessionBadge.needsYou else s.badge)
        }
    }
    if (bar != null || remove != null) DropdownMenu(menu, { menu = false }) {
        if (bar != null) DropdownMenuItem({ Text(barLabel) }, enabled = onBar || !bar.isFull, onClick = { menu = false; barToggle() })
        if (remove != null) DropdownMenuItem({ Text(phoneText("Delete"), color = c.destructive) }, onClick = { menu = false; remove() })
    }
    }
}


/**
 * Whether the link is coming back now (the root's [com.waifucave.moss.phone.vm.LinkKeeper]): the lists keep what they showed with
 * a quiet line in place of the "Can't reach" notice.
 */
val LocalReconnecting = compositionLocalOf { false }

/** The quiet line a list shows while the link comes back: the status line's own style, no new chrome. */
@Composable
fun ReconnectingLine() {
    StatusLine(com.waifucave.moss.phone.vm.RECONNECTING_TEXT, Modifier.padding(horizontal = SIDE + 4.dp, vertical = 10.dp))
}
