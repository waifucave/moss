package com.waifucave.moss.phone.ui

import android.view.WindowManager
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitLongPressOrCancellation
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.layout.positionOnScreen
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.util.lerp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import com.waifucave.moss.phone.model.AnswerReport
import com.waifucave.moss.phone.model.ChatMessage
import com.waifucave.moss.phone.model.HeldBubble
import com.waifucave.moss.phone.vm.ConversationModel
import kotlin.math.roundToInt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/** A bot's conversation whose messages can be held, answered and reacted to, and its thread of replies. */
internal class Holding(val model: ConversationModel, val flight: ThreadFlight, private val scope: CoroutineScope) {
    /** In its thread, where the environment keeps threads; else with its words over the answer. */
    fun reply(message: ChatMessage, words: String = message.text, on: HeldBubble? = null) {
        if (model.keepsReplies(message.id)) scope.launch { model.openThread(message.id, answer = true, on = on) }
        else model.replyTo(message.copy(text = words))
    }
    fun react(message: ChatMessage, piece: String, emoji: String?, words: String) { scope.launch { model.react(emoji, message.id, piece, words) } }
}
/** One bubble of a message on the page: what it says, and which one it is for a reply. */
internal class HeldPlace(val words: String, val on: HeldBubble?, val place: LayoutCoordinates)
/** Where the bubbles of one message stand: a pull to the left answers the one the finger went down on. */
internal class HeldPlaces {
    var message: LayoutCoordinates? = null
    val all = HashMap<String, HeldPlace>()
    fun at(finger: Offset): HeldPlace? {
        val y = message?.takeIf { it.isAttached }?.localToRoot(finger)?.y ?: return null
        return all.values.firstOrNull { it.place.isAttached && y - it.place.positionInRoot().y in 0f..it.place.size.height.toFloat() }
    }
}
internal val LocalHeldPlaces = staticCompositionLocalOf<HeldPlaces?> { null }
/** In the open thread: the bubbles of this message that are answered there, and how far the thread is there. They stand as they are, its others are paler. */
internal class Answered(val pieces: Set<String>, val there: () -> Float)
internal val LocalAnswered = compositionLocalOf<Answered?> { null }
private const val PALER = 0.45f

/** Null where messages can't be held: a coding session, and the thread itself. */
internal val LocalHolding = staticCompositionLocalOf<Holding?> { null }
/** In the open thread a press beside the messages closes it, one on a message doesn't. */
internal val LocalInThread = staticCompositionLocalOf { false }

/**
 * One bubble, card or block of a message: a long press lifts it over the darkened page, with the reactions over it and Reply and Copy under
 * it. Under its outer corner stand the reactions it has. [name]: which piece of the message it is (`ChatMessage.reactions`).
 */
@Composable
internal fun Held(message: ChatMessage, name: String, words: String, modifier: Modifier = Modifier, outgoing: Boolean = false, theirs: String? = null, can: Boolean = true,
    /** What a reply says it answers; none where the message is one bubble. */ inReply: String? = null, content: @Composable () -> Unit) {
    val holding = LocalHolding.current
    if (LocalInThread.current) {
        // The reactions it has stand there too, as they do in the chat; nothing in the thread is pressed.
        val answered = LocalAnswered.current?.takeIf { name !in it.pieces }
        val stands = if (answered == null) modifier else modifier.graphicsLayer { alpha = 1f - PALER * answered.there(); compositingStrategy = CompositingStrategy.ModulateAlpha }
        val seen = LocalHeldPlaces.current
        Marked(message.reactions[name], theirs, outgoing, stands) { Box((if (modifier === Modifier) Modifier else Modifier.fillMaxWidth()).onGloballyPositioned { seen?.all?.set(name, HeldPlace(words, null, it)) }.pointerInput(Unit) { detectTapGestures { } }) { content() } }
        return
    }
    if (holding == null || !can || words.isBlank()) { if (modifier === Modifier) content() else Box(modifier) { content() }; return }
    val own = message.reactions[name]
    val haptic = LocalHapticFeedback.current
    val context = LocalContext.current
    val place = remember { arrayOfNulls<LayoutCoordinates>(1) }
    var held by remember { mutableStateOf<Pair<Offset, IntSize>?>(null) }
    /** The link that was under the finger: then it is about the link. */
    var link by remember { mutableStateOf<String?>(null) }
    val links = remember { LinkPlaces() }
    /** The room its place gives it: a bubble takes a part of that. */
    val room = remember { arrayOf(Constraints()) }
    val current by rememberUpdatedState(message)
    val places = LocalHeldPlaces.current
    val on = remember(name, inReply) { inReply?.let { HeldBubble(name, it) } }
    Marked(own, theirs, outgoing, modifier, away = held != null, press = { holding.react(message, name, null, words) }) {
        // Lifted, it is drawn over the page; its place stays.
        Box((if (modifier === Modifier) Modifier else Modifier.fillMaxWidth())
            .layout { m, given -> room[0] = given; val p = m.measure(given); layout(p.width, p.height) { p.place(0, 0) } }
            .alpha(if (held == null) 1f else 0f).onGloballyPositioned { place[0] = it; places?.all?.set(name, HeldPlace(words, on, it)) }
            .pointerInput(message.id, name) {
                awaitEachGesture {
                    val down = awaitFirstDown(requireUnconsumed = false)
                    awaitLongPressOrCancellation(down.id) ?: return@awaitEachGesture
                    val at = place[0]?.takeIf { it.isAttached } ?: return@awaitEachGesture
                    haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                    link = links.at(down.position, at)
                    held = at.positionOnScreen() to at.size
                    // The finger that held it presses nothing in it as it lets go.
                    do { val e = awaitPointerEvent(PointerEventPass.Initial); e.changes.forEach { it.consume() } } while (e.changes.any { it.pressed })
                }
            }) { CompositionLocalProvider(LocalLinkPlaces provides links) { content() } }
    }
    val report = LocalReportAnswer.current?.takeIf { !outgoing }
    held?.let { (at, size) ->
        HeldOver(at, size, room[0], outgoing, link == null && holding.model.keepsReplies(message.id), own, link,
            react = { e -> holding.react(current, name, e.takeIf { it != own }, words) },
            reply = { by -> holding.flight.lifted = message.id to by; holding.reply(current, words, on) },
            copy = { copyMessage(context, words, outgoing) }, report = report?.let { { it(words) } }, gone = { held = null }, piece = content)
    }
}

/** A piece with the reactions it has under its outer corner, and the room they take. [away]: it is lifted, and they went with it. */
@Composable
private fun Marked(own: String?, theirs: String?, outgoing: Boolean, modifier: Modifier, away: Boolean = false, press: (() -> Unit)? = null, content: @Composable () -> Unit) {
    Box(modifier.padding(bottom = if (own == null && theirs == null) 0.dp else 16.dp)) {
        content()
        if (!away && (own != null || theirs != null)) Box(Modifier.matchParentSize()) {
            Row(Modifier.align(if (outgoing) Alignment.BottomStart else Alignment.BottomEnd).offset(x = if (outgoing) (-8).dp else 8.dp, y = 14.dp), horizontalArrangement = Arrangement.spacedBy((-4).dp)) {
                theirs?.let { ReactionMark(it, phoneText("Its reaction: {0}", it)) }
                own?.let { ReactionMark(it, phoneText("Your reaction: {0}", it), press) }
            }
        }
    }
}

/** The reaction a message has, cut out of its lower outer corner. */
@Composable
private fun ReactionMark(emoji: String, said: String, press: (() -> Unit)? = null) {
    val c = MossTheme.colors
    Box(Modifier.background(c.background, CircleShape).padding(2.dp).size(30.dp, 26.dp).clip(CircleShape).background(c.cardGround).bubbleRim(CircleShape)
        .then(if (press != null) Modifier.clickable(role = Role.Button, onClickLabel = phoneText("Take it away"), onClick = press) else Modifier).semantics { contentDescription = said }.testTag("reaction"), contentAlignment = Alignment.Center) {
        Text(emoji, fontSize = with(LocalDensity.current) { 15.dp.toSp() }, modifier = Modifier.clearAndSetSemantics { })
    }
}

/** What can be chosen at once, and what the smile brings into the same bar. */
private val FIRST = listOf("❤️", "👍", "👎", "😂", "‼️", "✅")
private val MORE = listOf("😀", "😄", "😅", "🥹", "😊", "😍", "😘", "😎", "🤔", "🙄", "😴", "😢", "😭", "😡", "🤯", "🥳", "🙏", "👏", "👌", "🤝", "💪", "👀", "🎉", "🔥", "✨", "💡", "⭐️", "💯", "🚀", "🤷")

/** The page darkened, the piece over it where it stood (moved only as far as the rest needs room), the reactions over it and its menu under it. */
@Composable
private fun HeldOver(at: Offset, size: IntSize, room: Constraints, outgoing: Boolean, kept: Boolean, chosen: String?, link: String?, react: (String) -> Unit, reply: (Float) -> Unit, copy: () -> Unit, report: (() -> Unit)?, gone: () -> Unit, piece: @Composable () -> Unit) {
    val c = MossTheme.colors
    val still = LocalStill.current || animationsOff()
    val scope = rememberCoroutineScope()
    val up = remember { Animatable(if (still) 1f else 0f) }
    var more by remember { mutableStateOf(false) }
    // The thread has it now.
    var over by remember { mutableStateOf(false) }
    var closing by remember { mutableStateOf(false) }
    fun close() { if (closing) return; closing = true; scope.launch { if (!still) up.animateTo(0f, tween(200)); gone() } }
    LaunchedEffect(Unit) { if (!still) up.animateTo(1f, spring(dampingRatio = 0.78f, stiffness = 300f)) }
    Dialog(onDismissRequest = ::close, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        val view = LocalView.current
        SideEffect {
            (view.parent as? DialogWindowProvider)?.window?.apply {
                setDimAmount(0f); setWindowAnimations(0)
                // The keyboard stays with the message box.
                addFlags(WindowManager.LayoutParams.FLAG_ALT_FOCUSABLE_IM)
            }
        }
        var origin by remember { mutableStateOf(Offset.Zero) }
        val insets = WindowInsets.systemBars
        BoxWithConstraints(Modifier.fillMaxSize().onGloballyPositioned { origin = it.positionOnScreen() }.testTag("held-message")) {
            val density = LocalDensity.current
            val wide = constraints.maxWidth; val high = constraints.maxHeight
            fun px(d: Dp) = with(density) { d.toPx() }
            val gap = px(10.dp); val barHigh = if (kept) px(if (more) 218.dp else 50.dp) else -gap; val menuHigh = px(if (link != null) 148.dp else if (report != null) 160.dp else 112.dp)
            val menuWide = if (link == null && report != null) 264.dp else 230.dp
            val top = insets.getTop(density) + px(8.dp); val foot = high - insets.getBottom(density) - px(8.dp)
            val scale = ((foot - top - barHigh - menuHigh - 2 * gap) / size.height.coerceAtLeast(1)).coerceIn(0.2f, 1f)
            val w = size.width * scale; val h = size.height * scale
            val from = at - origin
            val least = top + barHigh + gap
            val y = from.y.coerceIn(least, maxOf(least, foot - menuHigh - gap - h))
            val x = if (outgoing) from.x + size.width - w else from.x
            fun side(width: Float) = (if (outgoing) from.x + size.width - width else from.x).coerceIn(px(8.dp), maxOf(px(8.dp), wide - width - px(8.dp)))
            val u = up.value
            val quiet = remember { MutableInteractionSource() }
            Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = ((if (c.dark) 0.48f else 0.28f) * u).coerceIn(0f, 1f)))
                .clickable(quiet, null, onClick = ::close).semantics { contentDescription = phoneText("Close") })
            Box(Modifier.offset { IntOffset(lerp(from.x, x, u).roundToInt(), lerp(from.y, y, u).roundToInt()) }
                .graphicsLayer { transformOrigin = TransformOrigin(0f, 0f); scaleX = lerp(1f, scale, u); scaleY = scaleX; alpha = if (over) 0f else 1f }
                // In the room it had, so that every line breaks where it did; taller than the page too.
                .layout { m, _ -> val p = m.measure(room); layout(minOf(p.width, wide), minOf(p.height, high)) { p.place(0, 0) } }
                .clearAndSetSemantics { }) {
                CompositionLocalProvider(LocalHolding provides null) { piece() }
                Box(Modifier.matchParentSize().clickable(quiet, null, onClick = ::close))
            }
            fun Modifier.comes(foot: Boolean) = graphicsLayer {
                transformOrigin = TransformOrigin(if (outgoing) 1f else 0f, if (foot) 1f else 0f); alpha = u.coerceIn(0f, 1f); scaleX = 0.5f + 0.5f * u; scaleY = scaleX
            }
            if (kept) Reactions(more, chosen, { more = true }, { e -> react(e); close() },
                Modifier.offset { IntOffset(side(px(308.dp)).roundToInt(), (lerp(from.y, y, u) - gap - barHigh).roundToInt()) }.comes(foot = true))
            Column(Modifier.offset { IntOffset(side(px(menuWide)).roundToInt(), (lerp(from.y, y, u) + h + gap).roundToInt()) }.comes(foot = false).width(menuWide)
                .shadow(10.dp, RoundedCornerShape(26.dp)).background(c.cardGround, RoundedCornerShape(26.dp)).bubbleRim(RoundedCornerShape(26.dp)).padding(vertical = 8.dp).testTag("message-menu")) {
                if (link != null) {
                    val context = LocalContext.current; val web = androidx.compose.ui.platform.LocalUriHandler.current
                    FadingText(link.replace(Regex("^https?://"), ""), MossType.footnote, c.quiet, Modifier.fillMaxWidth().padding(horizontal = 22.dp, vertical = 9.dp).testTag("held-address"))
                    HeldAction(phoneText("Open in browser"), MossIcon.Browser) { MarkdownParser.safeLink(link)?.let { runCatching { web.openUri(it) } }; close() }
                    HeldAction(phoneText("Copy link"), MossIcon.Copy) { copyMessage(context, link, mine = true); close() }
                } else {
                    HeldAction(phoneText("Reply"), MossIcon.Reply) {
                        reply(y - from.y)
                        if (kept) scope.launch { repeat(3) { withFrameNanos { } }; over = true; close() } else close()
                    }
                    HeldAction(phoneText("Copy"), MossIcon.Copy) { copy(); close() }
                    if (report != null) HeldAction(phoneText(AnswerReport.TITLE), MossIcon.Flag) { close(); report() }
                }
            }
        }
    }
}

@Composable
private fun HeldAction(words: String, icon: MossIcon, act: () -> Unit) {
    val c = MossTheme.colors
    Row(Modifier.fillMaxWidth().height(48.dp).clickable(role = Role.Button, onClick = act).padding(horizontal = 22.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(icon.vector, null, Modifier.size(22.dp), tint = c.text)
        Spacer(Modifier.width(15.dp))
        Text(words, style = MossType.chat, color = c.text)
    }
}

@Composable
private fun Reactions(more: Boolean, chosen: String?, showMore: () -> Unit, react: (String) -> Unit, modifier: Modifier) {
    val c = MossTheme.colors
    val shape = RoundedCornerShape(25.dp)
    // (An older phone hasn't the newest of them.)
    val known = remember { val paint = android.graphics.Paint(); FIRST + MORE.filter(paint::hasGlyph) }
    val size = with(LocalDensity.current) { 27.dp.toSp() }
    FlowRow(modifier.width(308.dp).height(if (more) 218.dp else 50.dp).shadow(10.dp, shape).background(c.cardGround, shape).bubbleRim(shape).padding(horizontal = 7.dp, vertical = 4.dp).testTag("reactions"), maxItemsInEachRow = 7) {
        for (e in if (more) known else FIRST) Box(Modifier.size(42.dp).clip(CircleShape).background(if (chosen == e) c.text.copy(alpha = 0.14f) else Color.Transparent)
            .clickable(role = Role.Button) { react(e) }.semantics { contentDescription = phoneText("React with {0}", e); selected = chosen == e }, contentAlignment = Alignment.Center) {
            Text(e, fontSize = size, lineHeight = 30.sp, modifier = Modifier.clearAndSetSemantics { })
        }
        if (!more) Box(Modifier.size(42.dp).clip(CircleShape).clickable(role = Role.Button, onClick = showMore).semantics { contentDescription = phoneText("Another reaction") }, contentAlignment = Alignment.Center) {
            Icon(MossIcon.Smile.vector, null, Modifier.size(24.dp), tint = c.quiet)
        }
    }
}
