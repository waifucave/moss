package com.waifucave.moss.phone.ui

import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.BlurEffect
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.TileMode
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.ChatMessage
import com.waifucave.moss.phone.model.HeldBubble
import com.waifucave.moss.phone.model.MessageRole
import com.waifucave.moss.phone.model.QuestionAnswer
import com.waifucave.moss.phone.model.ReplyLink
import com.waifucave.moss.phone.vm.ConversationModel
import kotlin.math.ceil

/** What a message says in a line, for the reply that stands under it. */
internal val ChatMessage.inALine: String
    get() {
        if (takenBack) return phoneText("A message that was taken back")
        question?.let { return it.parts.firstOrNull()?.text ?: it.text }
        val said = MarkdownParser.plainText(MarkdownParser.parse(text)).lineSequence().map { it.trim() }.firstOrNull { it.isNotEmpty() }
        return said ?: file?.name ?: files.firstOrNull()?.name ?: phoneText("A message")
    }
/** The line of a reply to one bubble: its first line. */
internal val HeldBubble.line: String? get() = words?.lineSequence()?.map { it.trim() }?.firstOrNull { it.isNotEmpty() }
/** The same for one that isn't loaded here, as the environment says how it begins. */
internal val ReplyLink.Said.inALine: String
    get() = if (text.isEmpty() && !takenBack && files.isNotEmpty()) files.first() else ChatMessage("", if (mine) MessageRole.user else MessageRole.bot, text, 0, takenBack = takenBack).inALine

/** The line over a reply: the message it answers. A press opens their thread. */
@Composable
internal fun ReplyLine(words: String, modifier: Modifier = Modifier, open: (() -> Unit)?) {
    val c = MossTheme.colors
    val ink = c.quiet
    Row(modifier.clickable(enabled = open != null, role = Role.Button, onClickLabel = phoneText("Show the whole thread")) { open?.invoke() }.semantics(mergeDescendants = true) { contentDescription = phoneText("Reply to: {0}", words) }
        .padding(start = 18.dp, end = 18.dp, top = 10.dp, bottom = 2.dp).testTag("reply-line"), verticalAlignment = Alignment.CenterVertically) {
        // Down, then to the right.
        Box(Modifier.size(14.dp, 18.dp).drawBehind {
            val p = Path().apply { moveTo(1.5f, 4.5f); lineTo(1.5f, 8f); quadraticTo(1.5f, 10.5f, 4f, 10.5f); lineTo(12.5f, 10.5f); moveTo(9.5f, 7.5f); lineTo(12.5f, 10.5f); lineTo(9.5f, 13.5f) }
            scale(density, density, androidx.compose.ui.geometry.Offset.Zero) { drawPath(p, ink, style = Stroke(1.6f, cap = StrokeCap.Round, join = StrokeJoin.Round)) }
        })
        Spacer(Modifier.width(8.dp))
        FadingText(words, MossType.footnote.copy(fontWeight = FontWeight.Medium), ink, Modifier.weight(1f, fill = false))
    }
}

/** Under a message its sender corrected. */
@Composable
internal fun EditedMark(modifier: Modifier = Modifier) = Text(phoneText("Edited"), style = MossType.caption, color = MossTheme.colors.quiet, modifier = modifier.padding(horizontal = BubbleSize.horizontal))

/** In the place of a message its sender took back: its outline alone. */
@Composable
internal fun TakenBack(who: String) = Text(phoneText("{0} took this message back", who), style = MossType.line, color = MossTheme.colors.quiet,
    modifier = Modifier.border(1.dp, rimColour(), BUBBLE_SHAPE).padding(horizontal = BubbleSize.horizontal, vertical = BubbleSize.vertical).testTag("taken-back"))

/**
 * The chat's messages and the thread's are the same ones: where each stands in the chat, and which are in the thread now (their places in the
 * chat stay, empty).
 */
internal class ThreadFlight {
    var inThread by mutableStateOf(emptySet<String>())
    /** The lines over them fade as the thread comes, and come back while it goes. */
    var linesAway by mutableStateOf(emptySet<String>())
    /** How far the thread is there: the chat behind it goes soft. */
    var here by mutableFloatStateOf(0f)
    private val places = HashMap<String, LayoutCoordinates>()
    /** The held message, and how far down it was moved. */
    var lifted: Pair<String, Float>? = null
    fun stands(id: String, at: LayoutCoordinates) { places[id] = at }
    fun top(id: String): Float? = places[id]?.takeIf { it.isAttached }?.positionInRoot()?.y
}
/** Tells where a message stands in the chat, and leaves its place empty while the thread has it. */
internal fun Modifier.seatOf(id: String, flight: ThreadFlight?): Modifier =
    if (flight == null) this else onGloballyPositioned { flight.stands(id, it) }.graphicsLayer { alpha = if (id in flight.inThread) 0f else 1f }

/** The chat behind the thread goes soft, where the phone can. */
internal fun Modifier.behindThread(flight: ThreadFlight): Modifier = if (Build.VERSION.SDK_INT < 31) this else graphicsLayer {
    val r = 14.dp.toPx() * flight.here.coerceIn(0f, 1f)
    renderEffect = if (r > 0.5f) BlurEffect(r, r, TileMode.Clamp) else null
}

/**
 * One thread over the conversation, its messages back to back over the message box, which answers in it. They come from where they stand in the
 * chat, the ones out of sight from beyond the edge, and go back there. A press beside them closes it, and so does a message of the bot's that
 * isn't in it.
 */
@Composable
internal fun ThreadOver(model: ConversationModel, flight: ThreadFlight, speaker: String, accent: String?, step: String?, top: Dp, bottom: Dp) {
    val c = MossTheme.colors
    val still = LocalStill.current || animationsOff()
    val thread = model.thread
    val messages = thread.messages
    val answered = model.answered
    val ids = messages.map { it.id }
    val t = remember { Animatable(if (still) 1f else 0f) }
    var ready by remember { mutableStateOf(false) }
    var ways by remember { mutableStateOf(emptyMap<String, Float>()) }
    val seats = remember { HashMap<String, LayoutCoordinates>() }
    var page by remember { mutableIntStateOf(0) }
    val scroll = rememberScrollState()
    val frame = remember { arrayOfNulls<LayoutCoordinates>(1) }
    val held = remember { HeldPlaces() }
    val free = with(LocalDensity.current) { (top + 8.dp).toPx() }
    /** The bubble that is held to be answered stays in sight, however long its message is. */
    suspend fun sight() {
        val on = model.answeringOn ?: return
        val at = held.all[on.piece]?.place?.takeIf { it.isAttached } ?: return
        val over = free - (frame[0]?.takeIf { it.isAttached } ?: return).localPositionOf(at, Offset.Zero).y
        if (over > 0) scroll.scrollTo(scroll.value + ceil(over).toInt())
    }
    /** From each message's place here to its place in the chat. */
    fun waysBack(): Map<String, Float> {
        val all = model.messages.map { it.id }
        val firstSeen = all.indexOfFirst { flight.top(it) != null }.let { if (it < 0) all.size else it }
        return messages.mapNotNull { m ->
            val seat = seats[m.id]?.takeIf { it.isAttached } ?: return@mapNotNull null
            val above = -seat.size.height - 72f; val below = page + 72f; val to = seat.positionInRoot().y
            // One the chat doesn't draw is far away: it comes from beyond the edge it is behind.
            val from = flight.top(m.id) ?: if (all.indexOf(m.id) < firstSeen) above else below
            m.id to from.coerceIn(above, below) - to
        }.toMap()
    }
    LaunchedEffect(Unit) {
        withFrameNanos { }
        if (model.answeringOn != null) { sight(); withFrameNanos { } }
        if (!still) { ways = waysBack(); flight.lifted?.let { (id, by) -> ways[id]?.let { ways = ways + (id to it + by) } } }
        flight.lifted = null
        ready = true
        flight.inThread = ids.toSet(); flight.linesAway = ids.toSet()
        if (still) t.snapTo(1f) else t.animateTo(1f, spring(dampingRatio = 0.88f, stiffness = 158f)) { flight.here = value }
        flight.here = 1f
    }
    // The keys took a part of the page.
    LaunchedEffect(page, bottom) { if (ready) { withFrameNanos { }; sight() } }
    val wasHeld = remember { mutableStateOf(model.answeringOn != null) }
    LaunchedEffect(ids) { if (ready && wasHeld.value) { wasHeld.value = false; scroll.scrollTo(0) }; if (ready && !model.threadCloses) { flight.inThread = ids.toSet(); flight.linesAway = ids.toSet() } }
    // Only what comes while it is open: the newest message may stand beside an older one's thread from the start.
    val newest = model.messages.lastOrNull()?.id
    val before = remember(model.openThread) { newest }
    LaunchedEffect(newest) { if (newest != before && model.saidBeside) model.closeThread() }
    LaunchedEffect(model.threadCloses) {
        if (!model.threadCloses) return@LaunchedEffect
        flight.linesAway = emptySet()
        if (!still) { ways = waysBack(); t.animateTo(0f, tween(380)) { flight.here = value } }
        model.threadGone()
    }
    DisposableEffect(flight) { onDispose { flight.inThread = emptySet(); flight.linesAway = emptySet(); flight.here = 0f } }
    BackHandler { model.closeThread() }
    BoxWithConstraints(Modifier.fillMaxSize().onGloballyPositioned { page = it.size.height; frame[0] = it }.testTag("reply-thread")) {
        Box(Modifier.fillMaxSize().graphicsLayer { alpha = t.value.coerceIn(0f, 1f) }.background(c.background.copy(alpha = if (Build.VERSION.SDK_INT < 31) 0.94f else 0.78f)))
        val least = maxHeight
        Box(Modifier.fillMaxSize().softEdges({ scroll.canScrollForward }, { scroll.canScrollBackward }, top, bottom).verticalScroll(scroll, reverseScrolling = true)) {
            Box(Modifier.matchParentSize().clickable(remember { MutableInteractionSource() }, null, role = Role.Button) { model.closeThread() }
                .semantics { contentDescription = phoneText("Close the thread") })
            Column(Modifier.fillMaxWidth().heightIn(min = least).padding(start = 22.dp, end = 22.dp, top = top + 8.dp, bottom = bottom + 16.dp).alpha(if (ready) 1f else 0f),
                verticalArrangement = Arrangement.spacedBy(4.dp, Alignment.Bottom)) {
                messages.firstOrNull()?.let { Text(TimeText.chatDivider(it.at, nowMs()), style = MossType.caption, color = c.quiet, textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                    modifier = Modifier.fillMaxWidth().padding(bottom = 12.dp).graphicsLayer { alpha = t.value.coerceIn(0f, 1f) }) }
                CompositionLocalProvider(LocalHolding provides null, LocalInThread provides true) {
                    messages.forEachIndexed { i, m ->
                        key(m.id) {
                            Column(Modifier.padding(top = if (i > 0 && (messages[i - 1].role == MessageRole.user) != (m.role == MessageRole.user)) 12.dp else 0.dp)
                                .onGloballyPositioned { seats[m.id] = it }.graphicsLayer { translationY = (ways[m.id] ?: 0f) * (1f - t.value) }) {
                                CompositionLocalProvider(LocalAnswered provides answered[m.id]?.let { on -> remember(on) { Answered(on) { t.value.coerceIn(0f, 1f) } } }, LocalHeldPlaces provides held.takeIf { m.id == model.answering }) { ConversationMessage(m, speaker, accent, thread.given) }
                            }
                        }
                    }
                }
                if (step != null) ThinkingBubble(step, null, Modifier.padding(top = if (messages.lastOrNull()?.role == MessageRole.user) 12.dp else 0.dp).graphicsLayer { alpha = t.value.coerceIn(0f, 1f) })
            }
        }
    }
}

/** A message as a bot's conversation has it, wherever it stands: its bubbles, the question it was, or that it was taken back; and "Edited" under it. */
@Composable
internal fun ConversationMessage(m: ChatMessage, speaker: String, accent: String?, given: Map<String, List<QuestionAnswer>>, seat: Modifier = Modifier, mark: Modifier = Modifier, row: @Composable () -> Unit = { MessageRow(m, speaker, ReplyStyle.Bubbles, accent = accent) }) {
    val mine = m.role == MessageRole.user
    Column(Modifier.fillMaxWidth(), horizontalAlignment = if (mine) Alignment.End else Alignment.Start) {
        Box(seat) {
            val q = m.question
            if (m.takenBack) TakenBack(if (mine) phoneText("You") else speaker)
            else if (q != null) AnsweredQuestion(q, given[q.callId].orEmpty(), accent)
            else row()
        }
        if (m.edited && !m.takenBack) EditedMark(mark.padding(top = 3.dp))
    }
}

/** How much of a line over a reply is there: they fade as the thread comes, and come back while it goes. */
@Composable
internal fun lineAlpha(id: String, flight: ThreadFlight): Float {
    val away = id in flight.linesAway
    val still = LocalStill.current || animationsOff()
    return animateFloatAsState(if (away) 0f else 1f, if (still) snap() else if (away) tween(180) else tween(260, delayMillis = 120), label = "reply-line").value
}
