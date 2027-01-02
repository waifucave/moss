package com.waifucave.moss.phone.ui

import com.waifucave.moss.phone.model.PermissionLevel
import androidx.compose.ui.draw.clipToBounds
import com.waifucave.moss.phone.vm.RECONNECTING_TEXT
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.Density
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.graphics.rememberGraphicsLayer
import androidx.compose.ui.platform.testTag
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.layout.SubcomposeLayout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.foundation.Image
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.FileProvider
import android.content.Intent
import android.graphics.BitmapFactory
import android.util.Base64
import android.webkit.MimeTypeMap
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.CardNote
import com.waifucave.moss.phone.vm.CardsModel
import com.waifucave.moss.phone.vm.ConversationModel
import com.waifucave.moss.phone.vm.BotFigureModel
import com.waifucave.moss.phone.vm.LocalKeptFiles
import com.waifucave.moss.phone.ui.openui.LocalReplyInterface
import com.waifucave.moss.phone.ui.openui.ReplyInterface
import com.waifucave.moss.phone.ui.openui.VisualBlock
import com.waifucave.moss.phone.ui.openui.VisualWidth
import com.waifucave.moss.phone.ui.openui.VisualLibrary
import com.waifucave.moss.phone.vm.TabWatchModel
import com.waifucave.moss.phone.vm.Uptime
import kotlinx.coroutines.launch

/** For pictures: what the composer starts with (real runs pass none). */
data class ComposerPreset(
    val draft: String? = null, val focus: Boolean = false, val picker: Boolean = false,
    /** A sample file staged at the start; [bigFile] one over the limit, for the refusal (the fake build's pictures). */
    val file: PresetFile? = null, val bigFile: PresetFile? = null,
    /** A control open at the start ([Controls]): the effort slider, the model sheet, the level sheet or the confirmation (the fake build's pictures). */
    val controls: String? = null,
)

/** A file a picture stages: a name and a size; its bytes are zeros (never read from anywhere). */
data class PresetFile(val name: String, val size: Long)

/**
 * Bot answers leave room for the person's side. Coding answers use the full column.
 * Both use the same bubble shape and inner padding.
 * blocks (a table, chart, form, card) sit in the same column as the words.
 */
enum class ReplyStyle {
    Bubbles, FullWidth;

    val hasBubble: Boolean get() = true
    fun proseWidth(page: Dp, wide: Boolean): Dp =
        if (this == FullWidth || wide) page - 44.dp else minOf(page - 44.dp, page * .70f)

    companion object {
        /** MOSS Code's sessions run full width; a bot's conversation keeps its bubbles. */
        fun of(kind: ConversationKind): ReplyStyle = if (kind == ConversationKind.codingSession) FullWidth else Bubbles
    }
}

private sealed class Item {
    data class Divider(val key: String, val text: String) : Item()
    data class Msg(val m: ChatMessage, val gapAbove: Dp) : Item()
    data class CardItem(val card: Card) : Item()
    data class Private(val prompt: SecretPrompt) : Item()
    /** Its card is answered on that environment. */
    data class There(val environment: String) : Item()
    data object Status : Item()
    /** A bot's open question whose message isn't among the loaded ones. */
    data class Question(val asked: AskQuestion) : Item()
    /** Before the first thing that came since the person last saw the session's end. */
    data object New : Item()
}

/** What a row is called in the list: the same from one drawing to the next. */
private fun rowKey(item: Item): String = when (item) {
    is Item.Divider -> item.key
    is Item.Msg -> "m-" + item.m.rowId
    is Item.CardItem -> "c-" + item.card.id
    is Item.Private -> "private-" + item.prompt.request
    Item.Status -> "status"
    is Item.Question -> "question-" + item.asked.callId
    Item.New -> "new-line"
    is Item.There -> "there"
}

/** Where a message on the screen stands while earlier ones go in above it (`at` right before, `put` with the rows that hold them). The second one on the screen: the first
 *  of all has nothing above it, and gets the gap to the one before it inside its own row once there is one, so its words would move although its row stayed. */
private class KeptPlace {
    private var row: Pair<Any, Int>? = null

    fun at(list: LazyListState) {
        val shown = list.layoutInfo.visibleItemsInfo.filter { (it.key as? String)?.startsWith("m-") == true }
        row = (shown.getOrNull(1) ?: shown.firstOrNull())?.let { it.key to it.offset }
    }

    fun put(list: LazyListState, rows: List<Item>, before: Int) {
        val (key, offset) = row ?: return
        row = null
        val index = rows.indexOfFirst { rowKey(it) == key }
        if (index >= 0) list.requestScrollToItem(index + before, -offset)
    }
}

/**
 * How far under [prev] the next thing in a bot's chat stands, beside the list's own 4. [m]: none is the bot's next, whatever it is (its bubble, a question, what it
 * asks for). A question answered in its card had the person's last word: the bubble and the bot's message after it stand as under a message of theirs.
 */
private fun gapUnder(prev: ChatMessage?, m: ChatMessage?, bot: Boolean): Dp = when {
    prev == null -> 0.dp
    bot && (m == null || m.isCard || m.role == MessageRole.bot || m.question != null) && prev.leftToBot -> 12.dp
    bot && m?.isCard == true && prev.isCard -> 0.dp
    prev.role == MessageRole.note || m?.role == MessageRole.note -> 4.dp
    (prev.role == MessageRole.user) != (m?.role == MessageRole.user) -> 12.dp
    else -> 0.dp
}

/** Whether a card with live buttons is on screen. */
private fun liveCard(list: LazyListState, cards: CardsModel): Boolean = list.layoutInfo.visibleItemsInfo.any { info ->
    (info.key as? String)?.takeIf { it.startsWith("c-") }?.removePrefix("c-")
        ?.let { id -> cards.cards.firstOrNull { it.id == id }?.let { cards.note(it) == null } } == true
}

/**
 * A conversation: messages, the turn's one status line, the cards that wait in it, and the composer. It serves a bot's
 * conversation and a coding session alike; the header is the bot's face and name, or the session's title, agent and mark.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ConversationScreen(
    model: ConversationModel, cards: CardsModel, onBack: () -> Unit, preset: ComposerPreset = ComposerPreset(), startsAtTop: Boolean = false, scrollTo: String? = null,
    /** For pictures and tests: after the opening scroll, move the content up by this many dp (negative: down). */
    scrollBy: Int = 0,
    /** The Browser button was pressed: the watching of this conversation's tab, to show. */
    onBrowser: (TabWatchModel) -> Unit = {},
    botRow: com.waifucave.moss.phone.vm.BotRow? = null,
    keyboardInsets: WindowInsets = WindowInsets.ime,
    hosted: Boolean = false,
    onBotSettings: (Bot) -> Unit = {},
    /** A press on the bot's name: its look and its name; holding it opens the settings. */
    onBotLook: (Bot) -> Unit = onBotSettings,
    /** A side chat's name is changed where it was opened from. */
    onRename: (() -> Unit)? = null,
    onDelete: (() -> Unit)? = null,
    onBell: (() -> Unit)? = null,
    onNewSession: (() -> Unit)? = null,
    onOpenSession: (SessionRow) -> Unit = {},
    onOpenVersion: (BoxPanel.Version) -> Unit = {},
    sessions: com.waifucave.moss.phone.vm.SessionsListModel? = null,
    onArchived: () -> Unit = {},
    privateClient: com.waifucave.moss.phone.client.EngineClient? = null,
) {
    val c = MossTheme.colors
    val now = nowMs()
    val focusManager = androidx.compose.ui.platform.LocalFocusManager.current
    val keyboard = androidx.compose.ui.platform.LocalSoftwareKeyboardController.current
    val scope = rememberCoroutineScope()
    var closeRequest by remember(model) { mutableIntStateOf(0) }
    var pickerOpen by remember { mutableStateOf(preset.picker) }
    var controlsOpen by remember { mutableStateOf(preset.controls) }
    androidx.activity.compose.BackHandler(enabled = controlsOpen != null || pickerOpen) {
        if (controlsOpen == Controls.CONFIRM) controlsOpen = Controls.LEVEL
        else { controlsOpen = null; pickerOpen = false }
    }
    val density = LocalDensity.current
    if (!hosted) LaunchedEffect(model) { model.run() }
    var presetApplied by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(preset.draft) { if (!presetApplied) preset.draft?.let { model.draft = it }; presetApplied = true }
    LaunchedEffect(model.offers != null) {
        if (model.offers == null) return@LaunchedEffect
        preset.file?.let { f -> if (model.stagedFiles.isEmpty()) model.stageFile(f.name, f.size) { ByteArray(f.size.toInt()) } }
        preset.bigFile?.let { f -> model.stageFile(f.name, f.size) { null } }
    }

    val waitingCards = cards.cards.filter { card ->
        when (val s = model.source) {
            is ConversationModel.Source.OfBot -> card.bot == s.bot.id || card.session == s.bot.mainSession
            is ConversationModel.Source.OfSession -> card.session == s.session.id
        }
    }
    if (waitingCards.isEmpty() && model.messages.isEmpty() && !model.gone && (!model.firstRead || model.initialLoadFailed)) {
        Connecting(loading = phoneText("Opening the conversation"), failed = model.initialLoadFailed, retry = { scope.launch { model.reopen() } })
        return
    }
    val speaker = when (val s = model.source) {
        is ConversationModel.Source.OfBot -> s.bot.name
        is ConversationModel.Source.OfSession -> AgentLook.of(s.session.backend).name
    }
    // Each question asked in this conversation, by call id: what an answer bubble names.
    val answeredText = remember(model.messages) {
        buildMap {
            for (m in model.messages) {
                val q = m.question
                if (q != null && !q.closing && q.text.isNotEmpty()) put(q.callId, q.text)
            }
        }
    }
    // A bot's permission card takes the message box's place; a coding session's stands in the conversation.
    val listed = if (model.source is ConversationModel.Source.OfBot) emptyList() else waitingCards
    var expandedActions by remember(model) { mutableStateOf(emptySet<String>()) }
    var voicePanel by remember(model) { mutableStateOf(false) }
    val bot = botRow?.bot ?: (model.source as? ConversationModel.Source.OfBot)?.bot
    val requests = LocalPrivateRequests.current
    val privatePrompts = requests?.pending.orEmpty().filter { it.bot == bot?.id }
    val entrySecure = secureEntryWindow(privatePrompts.isNotEmpty())
    val hostView = androidx.compose.ui.platform.LocalView.current
    val mood = when {
        botRow?.activity != null -> botRow.activity
        bot?.state == BotState.thinking -> FaceMood.thinking
        model.turnLine != null -> FaceMood.working
        botRow != null -> moodOf(botRow, waitingCards.isNotEmpty())
        else -> (bot?.state ?: BotState.idle).faceMood
    }
    val busy = model.turnLine != null || (bot != null && (mood == FaceMood.thinking || mood == FaceMood.working))
    val usesComputer = model.computer.uses
    val openScreens = LocalOpenScreens.current
    var showsScreen by remember(model) { mutableStateOf(openScreens?.page?.of == model.computer.worker.id) }
    if (showsScreen) ComputerScreen(model, bot) { showsScreen = false }
    // A bot's answer, a card or a question stands instead of its line.
    val writes = busy && (bot == null || (model.stepLine != null && model.question == null && privatePrompts.isEmpty() && waitingCards.none { cards.note(it) == null }))
    // What is drawn: as it was when a finger came down on a card, else what there is.
    val hold = remember(model) { CardHold() }
    val live = rememberUpdatedState(Drawn(model.messages, listed, privatePrompts, model.question, writes, model.sentRevision))
    val drawn = hold.drawn(live.value) { cards.note(it) == null }
    LaunchedEffect(hold, hold.leaving) { if (hold.leaving) hold.leaves() }
    val writing = drawn.writing
    val flight = remember(model) { ThreadFlight() }
    val threadOpen = model.openThread != null
    // The particular reply that was pressed, not the first message of its thread.
    var returnLine by remember(model) { mutableStateOf<String?>(null) }
    val holding = remember(model, bot != null) { if (bot != null) Holding(model, flight, scope) else null }
    val boxHold = remember(model) { BoxHold() }
    // The person speaks into the message box: a card or a question takes its place when they are done.
    var speaking by remember(model) { mutableStateOf(false) }
    val asking = if (bot == null || speaking) null else cards.asks(waitingCards)
    SideEffect { boxHold.asks(asking) }
    val boxCard = boxHold.shown(asking)
    var boxed by remember(model) { mutableStateOf(boxCard != null) }
    val read = remember(drawn.messages, bot != null) { if (bot != null) readQuestions(drawn.messages) else QuestionsRead(drawn.messages, emptyMap()) }
    val original = model.currentSession ?: (model.source as? ConversationModel.Source.OfSession)?.session
    val row = original?.let { current -> sessions?.sessions?.firstOrNull { it.id == current.id } ?: current }
    val work = sessionWork(row, sessions, drawn.messages, model.reconnecting, model, onOpenSession)
    val mode = model.turnInfo.mode
    var unfolded by remember(model, mode) { mutableStateOf(emptySet<String>()) }
    var openingSteps by remember(model, mode) { mutableStateOf<String?>(null) }
    val actions = remember(read, expandedActions, mode) {
        visibleActions(read.messages, if (mode == "all") read.messages.mapTo(mutableSetOf()) { it.id } else expandedActions)
    }
    val group = row?.manyAgents?.takeIf { work != null }
    val runs = remember(actions, mode, work?.list, group?.call) {
        if (bot == null) stepRuns(actions, mode).filterValues { run -> run.none { m ->
            m.action?.let { it.callId == group?.call || work?.list?.live(it.callId) != null } == true
        } }
        else emptyMap()
    }
    val visible = remember(actions, runs, unfolded) {
        val hidden = runs.filterKeys { it !in unfolded }.values.flatMap { it.drop(1) }.mapTo(hashSetOf()) { it.id }
        if (hidden.isEmpty()) actions else actions.filterNot { it.id in hidden }
    }
    val newestUser = model.messages.lastOrNull { it.role == MessageRole.user }?.id
    val fresh = model.fresh
    val firstNew = fresh?.shown?.line
    val linkedTo = LocalLinkedEnvironment.current
    val there = (model.currentSession ?: (model.source as? ConversationModel.Source.OfSession)?.session)
        ?.takeIf { cards.loaded }?.let { current -> answerThere(sessions?.sessions?.firstOrNull { it.id == current.id } ?: current, linkedTo, cards.cards) }
    val rows = buildList<Item> {
        visible.forEachIndexed { i, m ->
            val prev = visible.getOrNull(i - 1)
            if (prev == null || m.at - prev.at > 30 * 60_000) add(Item.Divider("d-" + m.id, if (bot != null) TimeText.chatDivider(m.at, now) else TimeText.divider(m.at, now)))
            if (m.rowId == firstNew) add(Item.New)
            val mark = m.delivery?.visible(model.kind, m.id == newestUser)
            add(Item.Msg(if (mark == m.delivery) m else m.copy(delivery = mark), gapUnder(prev, m, bot != null)))
        }
        drawn.cards.forEach { add(Item.CardItem(it)) }
        there?.let { add(Item.There(it)) }
        drawn.private.forEach { add(Item.Private(it)) }
        if (bot != null && !model.gone) drawn.question?.takeIf { q -> visible.none { it.question?.callId == q.callId } }?.let { add(Item.Question(it)) }
        // The last thing in the chat. While the computer is used it stays and closes round the screen: what is said meanwhile comes in over it.
        if (writing || model.computer.stays) add(Item.Status)
    }
    // How far under the last message the bot's next stands: its bubble, its question, what it asks for; only the first of them.
    val next = gapUnder(visible.lastOrNull(), null, true)
    val firstAtEnd = rows.firstOrNull { it is Item.Private || it is Item.Question || it == Item.Status }
    // How many bubbles stand between each row and the end.
    val below = remember(rows) {
        var n = 0
        HashMap<Item, Int>().apply { for (i in rows.indices.reversed()) { put(rows[i], n); n += (rows[i] as? Item.Msg)?.takeIf { n <= MessageMotion.REACH }?.let { bubblesOf(it.m) } ?: 1 } }
    }
    // Place an already-pending card above the composer in the very first layout, before it
    // starts accepting taps. A saved reading position, search target or explicit top still wins.
    // A version is opened at the message that has versions.
    @Suppress("NAME_SHADOWING") val scrollTo = scrollTo ?: model.startsAtMessage
    val aims = scrollTo != null || model.startsAt != null
    val openAtCard = listed.isNotEmpty() && !startsAtTop && !aims
    val emptyRow = model.messages.isEmpty() && !model.hasEarlier && model.errorText == null
    val itemCount = rows.size + (if (emptyRow) 1 else 0) + (if (model.hasEarlier) 1 else 0)
    val list = rememberLazyListState(
        initialFirstVisibleItemIndex = if (openAtCard) itemCount - 1 else 0,
        initialFirstVisibleItemScrollOffset = if (openAtCard) 1_000_000 else 0,
    )
    // Its pictures only while the end of the conversation, where the bubble stands, is in sight.
    val endSeen by remember(list) { derivedStateOf { list.layoutInfo.run { visibleItemsInfo.lastOrNull()?.index == totalItemsCount - 1 } } }
    if (usesComputer && endSeen && !showsScreen && inFront()) LaunchedEffect(model) { model.computer.look() }
    // A long exchange can push the original line out of the lazy list. Bring it back before its focus request.
    LaunchedEffect(model, threadOpen) {
        val target = returnLine ?: return@LaunchedEffect
        if (threadOpen) return@LaunchedEffect
        val index = rows.indexOfFirst { it is Item.Msg && it.m.id == target }
        if (index < 0) returnLine = null
        else if (list.layoutInfo.visibleItemsInfo.none { it.key == rowKey(rows[index]) }) {
            list.scrollToItem(index + if (model.hasEarlier) 1 else 0)
        }
    }
    // A card with live buttons on screen holds the list still: no scroll to the newest message moves it under the finger.
    // A card whose place in the conversation changed (a message came in above it) waits again before it takes a press.
    val cardPlaces = rows.withIndex().filter { it.value is Item.CardItem }.associate { (it.value as Item.CardItem).card.id to it.index }
    var lastPlaces by remember(model) { mutableStateOf(cardPlaces) }
    val latest = rememberUpdatedState(itemCount)
    // Earlier messages went in above: one that was on the screen is put back where it stood, in the same layout that shows them. Without it the list
    // stays at its topmost item, the button, and the reader is at the start of what came in.
    val keep = remember(model) { KeptPlace() }
    // What came in above the cards doesn't push them down either: the first one in sight is put back where it stood.
    val arrived = Triple(rows.size, drawn.messages.lastOrNull()?.id, model.answerRevision)
    val stood = remember(model) { arrayOf<Any?>(arrived) }
    SideEffect {
        keep.put(list, rows, before = if (model.hasEarlier) 1 else 0)
        if (stood[0] == arrived) return@SideEffect
        stood[0] = arrived
        if (list.isScrollInProgress || drawn.messages.lastOrNull()?.role == MessageRole.user || !liveCard(list, cards)) return@SideEffect
        val first = list.layoutInfo.visibleItemsInfo.firstOrNull { (it.key as? String)?.startsWith("c-") == true } ?: return@SideEffect
        val at = rows.indexOfFirst { rowKey(it) == first.key }
        if (at >= 0) list.requestScrollToItem(at + (if (model.hasEarlier) 1 else 0), -first.offset)
    }
    var following by rememberSaveable(model) { mutableStateOf(!startsAtTop && !aims) }
    var seenAnswer by rememberSaveable(model) { mutableStateOf(model.answerRevision) }
    var handledSend by remember(model) { mutableLongStateOf(model.sentRevision) }
    var positioned by rememberSaveable(model, scrollTo) { mutableStateOf(false) }
    var jumping by remember(model) { mutableStateOf(false) }
    // A bot's conversation moves: what comes takes its place, and the bubbles above make room (`MessageMotion`).
    val still = LocalStill.current || animationsOff()
    val room = remember(model) { ChatRoom() }.takeIf { bot != null && !still }
    val codeSend = remember(model, still) { if (bot == null && !still) CodeSend(newestUser) else null }
    if (bot != null) LaunchedEffect(model, model.thinkAt) { model.thinkAgain() }
    // Bubbles come one after the other while they are looked at; whoever reads further up or leaves finds them all. By the person's own
    // finger, not by `following`, which any scrolling away from the end turns off.
    var readsUp by remember(model) { mutableStateOf(!following) }
    val watched = bot != null && !readsUp && inFront()
    DisposableEffect(model, watched) { model.watched = watched; onDispose { model.watched = false } }
    if (room != null) {
        LaunchedEffect(room) { room.run() }
        var made by remember(model) { mutableLongStateOf(model.movedRevision) }
        // Only what changes in this very frame makes room, and only while the end is followed: scrolling never does.
        if (made != model.movedRevision) room.makes = positioned && following && !list.isScrollInProgress
        LaunchedEffect(model.movedRevision) { withFrameNanos { }; made = model.movedRevision; room.makes = false }
    }
    // A mark that comes under the newest message ("Seen") makes its row higher: whoever is at the end stays there, in the same layout.
    val marked = newestUser to model.messages.lastOrNull { it.id == newestUser }?.delivery
    val markedBefore = remember(model) { arrayOf(marked) }
    SideEffect {
        val before = markedBefore[0]
        markedBefore[0] = marked
        if (bot == null || before == marked || before.first != marked.first) return@SideEffect
        if (positioned && following && !list.isScrollInProgress && !liveCard(list, cards) && itemCount > 0) list.requestScrollToItem(itemCount - 1, 1_000_000)
    }
    val imeOpen = WindowInsets.isImeVisible
    val boxText = rememberBoxText(model, { model.draft }, { model.draft = it })
    // The keyboard goes while a card stands in the box, and is back with it.
    var backToKeys by remember(model) { mutableStateOf(false) }
    var keysAgain by remember(model) { mutableIntStateOf(0) }
    LaunchedEffect(boxCard == null) {
        if (boxCard == null) return@LaunchedEffect
        boxed = true
        pickerOpen = false; controlsOpen = null
        if (imeOpen) { backToKeys = true; focusManager.clearFocus(); keyboard?.hide() }
    }
    /** Whether a card with live buttons is on screen: it holds the list still. */
    fun liveCardShown(): Boolean = liveCard(list, cards)
    suspend fun scrollToEnd() {
        val count = latest.value
        if (count == 0) return
        jumping = true
        try {
            list.scrollToItem(count - 1)
            // A final answer can itself be taller than the viewport.
            val layout = list.layoutInfo
            val last = layout.visibleItemsInfo.lastOrNull()
            if (last != null && last.index == count - 1) {
                val remaining = last.offset + last.size + layout.afterContentPadding - layout.viewportEndOffset
                if (remaining > 0) list.scrollBy(remaining.toFloat())
            }
            following = true
            readsUp = false
            seenAnswer = model.answerRevision
        } finally { jumping = false }
    }
    /** A card whose other answers were opened stands wholly over the composer. */
    suspend fun showWhole(id: String) {
        val layout = list.layoutInfo
        val at = layout.visibleItemsInfo.firstOrNull { it.key == "c-$id" } ?: return
        val hidden = at.offset + at.size + layout.afterContentPadding - layout.viewportEndOffset
        if (hidden > 0) list.scrollBy(hidden.toFloat())
    }
    LaunchedEffect(scrollTo, model.startsAt, model.firstRead, model.messages.firstOrNull()?.id, model.hasEarlier) {
        if (model.needsVersionPage || (scrollTo != null && botRow != null && model.hasEarlier && model.messages.none { it.id == scrollTo })) {
            model.loadEarlier()
        }
    }
    // A search target or a picture's initial position applies once, never again on an incoming answer.
    // An answer that gains a bubble is followed like a new message; so are the lines of its files, which the library says a moment later.
    LaunchedEffect(rows.size, scrollTo, drawn.messages.lastOrNull()?.id, newestUser, model.answerRevision, writing, model.sentRevision, cardPlaces, model.keptFiles.states, unfolded, if (usesComputer) Triple(model.computer.stays, model.computer.held, model.computer.shape) else null, if (bot != null) model.movedRevision else 0) {
        val incoming = codeSend?.changed(newestUser) == true
        val opened = openingSteps
        openingSteps = null
        // The card list and history can arrive in either order. When the first card arrives
        // after history, the previous end is still above it. Follow once before the newly
        // drawn buttons accept a tap. Never move an existing card to follow a later arrival.
        val firstCards = lastPlaces.isEmpty() && cardPlaces.isNotEmpty()
        for ((id, at) in cardPlaces) if (lastPlaces[id] != null && lastPlaces[id] != at) cards.cards.firstOrNull { it.id == id }?.let(cards::rearm)
        lastPlaces = cardPlaces
        if (rows.isEmpty()) return@LaunchedEffect
        if (firstCards && following && !list.isScrollInProgress && !startsAtTop && scrollTo == null) {
            waitingCards.forEach(cards::rearm)
            scrollToEnd()
            return@LaunchedEffect
        }
        // A send returns to the end immediately. A waiting message counts on
        // send, not when it enters the list later, possibly under a reader.
        val sentNow = handledSend != model.sentRevision
        if (sentNow) {
            handledSend = model.sentRevision
            positioned = true
        } else if (!positioned && model.messages.isNotEmpty()) {
            if (scrollTo != null) {
                val index = rows.indexOfFirst { it is Item.Msg && it.m.id == scrollTo }
                if (index < 0) return@LaunchedEffect
                list.scrollToItem(index + if (model.hasEarlier) 1 else 0)
            } else if (!startsAtTop && following && !list.isScrollInProgress) {
                // History may have landed between the card's first layout and this initial position.
                // Only complete that move while the buttons are still waiting, and restart their delay.
                if (!liveCardShown()) scrollToEnd()
                else if (list.canScrollForward && waitingCards.all { cards.waitLeft(it) > 0L }) {
                    waitingCards.forEach(cards::rearm)
                    scrollToEnd()
                }
            }
            if (scrollBy != 0) list.scrollBy(scrollBy * density.density)
            positioned = true
            following = !startsAtTop && scrollTo == null && !list.canScrollForward
            return@LaunchedEffect
        }
        val atEnd = following && !list.isScrollInProgress && !liveCardShown()
        // Opening steps is a request to read from the first line. Following
        // their last line would put the collapse button behind the header.
        val first = if (sentNow || !atEnd || opened == null) -1 else rows.indexOfFirst { it is Item.Msg && it.m.id == opened }
        if (first >= 0) {
            list.scrollToItem(first + if (model.hasEarlier) 1 else 0)
            following = !list.canScrollForward
            readsUp = !following
        } else if (sentNow || atEnd) {
            scrollToEnd()
            if (atEnd && incoming && newestUser != null && cardPlaces.isEmpty()) {
                val sent = rows.lastOrNull { it is Item.Msg && it.m.id == newestUser }
                if (sent != null) codeSend?.start(scope, rowKey(sent), list.layoutInfo)
            }
        }
    }
    LaunchedEffect(list) {
        list.interactionSource.interactions.collect { event ->
            if (event is androidx.compose.foundation.interaction.DragInteraction.Start) { following = false; readsUp = true }
        }
    }
    LaunchedEffect(list) {
        snapshotFlow { list.isScrollInProgress to list.canScrollForward }.collect { (moving, more) ->
            if (!jumping && positioned) {
                if (moving && more) following = false
                if (!more && !moving) {
                    following = true
                    readsUp = false
                    seenAnswer = model.answerRevision
                }
            }
        }
    }
    val zoom = LocalFileZoom.current
    if (fresh != null) {
        val atEnd = positioned && following
        val here = positioned && inFront() && zoom?.shown == null
        // What they saw is told once the work is done, or as they leave.
        LaunchedEffect(fresh, visible, model.hasEarlier, model.isRunning, atEnd, here) {
            fresh.look(visible, model.hasEarlier, here, atEnd)
            if (!model.isRunning || !here) fresh.say()
        }
        LaunchedEffect(fresh) {
            try { kotlinx.coroutines.awaitCancellation() } finally {
                kotlinx.coroutines.withContext(kotlinx.coroutines.NonCancellable) { fresh.say() }
                fresh.leaves()
            }
        }
    }
    val newestReply = model.messages.lastOrNull { it.role == MessageRole.bot || it.role == MessageRole.agent }?.id
    // A card in a bot's reply wears the bot's face colour (the faces kit's own, one of the ten names); an agent's reply has none.
    // What the person said after each of the bot's messages: the option of a choice they took stays marked.
    val replies = remember(model.messages) {
        var next: String? = null
        HashMap<String, String>().apply { for (m in model.messages.asReversed()) if (m.role == MessageRole.user) next = m.text else next?.let { put(m.id, it) } }
    }
    val botAccent = remember(bot?.name, bot?.face) { bot?.let { CardPalette.botAccent(it.name, it.face) } }
    val replyAccent = remember(bot?.name, bot?.face) { bot?.let { CardPalette.replyAccent(it.name, it.face) } }
    val reply = remember(model, newestReply, model.isRunning, model.canPress, replyAccent) {
        ReplyInterface(model.blocks, newestReply, model.isRunning, model.canPress, replyAccent) { text -> model.sendPress(text) }
    }
    // A conversation the tab bar keeps is not closed by leaving the screen: the bar closes it when it lets the conversation go.
    DisposableEffect(model) { onDispose { if (!hosted && !model.ownerDriven) model.blocks.close() } }
    // Code answers use the entire column, including their bubble.
    val replyStyle = ReplyStyle.of(model.kind)
    val side = if (bot == null) 24.dp else 22.dp

    val front = inFront() && !model.reconnecting
    val offered = model.engine.code.controls.collectAsState().value.features
    LaunchedEffect(model, offered) {
        model.terminalOffered = "terminals" in offered && row?.chat == false && row.sideOf == null
        if (!model.terminalOffered) { model.terminal = null; model.shells = emptyList() }
    }
    LaunchedEffect(model, row, front, drawn.messages.lastOrNull()?.id) {
        if (row != null && sessions != null && front) {
            if (model.isRunning) kotlinx.coroutines.delay(300)
            workReply { model.engine.code.turnInfo(row.id) }?.let { model.turnInfo = it }
        }
    }
    val appCtxForJump = LocalContext.current
    LaunchedEffect(work?.jump) { work?.jump?.let { model.targetSeq = it; work.jump = null } }
    LaunchedEffect(model.targetSeq, rows.firstOrNull(), rows.size, model.hasEarlier, model.firstRead) {
        if (!model.firstRead) return@LaunchedEffect
        val target = model.targetSeq ?: return@LaunchedEffect
        val index = rows.indexOfFirst { it is Item.Msg && EarlierShown.seqOfMessage(it.m.id) == target }
        if (index >= 0) {
            following = false
            positioned = true
            list.scrollToItem(index + if (model.hasEarlier) 1 else 0)
            model.targetSeq = null
        } else if (model.hasEarlier) {
            val first = model.messages.firstOrNull()?.id
            model.loadEarlier()
            if (first == model.messages.firstOrNull()?.id) model.targetSeq = null
        } else {
            android.widget.Toast.makeText(appCtxForJump, phoneText("Message unavailable"), android.widget.Toast.LENGTH_SHORT).show()
            model.targetSeq = null
        }
    }
    // The list was read again after a gap: what another device saw meanwhile.
    LaunchedEffect(fresh, row?.seen) { fresh?.saw(row?.seen) }
    val showProject = sessions != null && row?.codingProject != null
    // The person's messages here that have versions.
    val versions = if (!model.isChat || row == null || row.sideOf != null || sessions == null) emptyMap() else model.versions(ChatVersions.places(row.id, sessions.sessions))
    // The session's side chats: `sideChats` is the open panel (at one chat, or at the list).
    val beside = if (row?.sideOf == null) sessions?.beside else null
    val sideWaits = row?.let { beside?.waiting(it.id)?.firstOrNull() }
    var sideChats by remember(model) { mutableStateOf<SideChatsAt?>(null) }
    val opening = sessions?.openingSideChat?.takeIf { row != null && beside?.sessionOf(it) == row.id }
    LaunchedEffect(opening) {
        if (opening != null) { sessions?.openingSideChat = null; sideChats = SideChatsAt(opening) }
    }
    // A typed command's panel of the session (its changes open in the header).
    LaunchedEffect(model.opens) {
        (model.opens as? BoxPanel.Version)?.let { model.opens = null; onOpenVersion(it); return@LaunchedEffect }
        (model.opens as? BoxPanel.Ask)?.let { model.opens = null; sideChats = SideChatsAt(null, it.about); return@LaunchedEffect }
        val panel = model.opens as? BoxPanel.SideChat ?: return@LaunchedEffect
        model.opens = null
        sessions?.keepQuestion(panel.unsent, panel.id)
        sessions?.openingSideChat = panel.id
    }
    // LazyColumn also composes rows behind the floating header and composer.
    // Its item offsets start at the inside edge of the top content padding.
    val groupKey = remember(visible, group?.call) {
        group?.let { active -> visible.lastOrNull { it.action?.callId == active.call }?.let { "m-" + it.rowId } }
    }
    val groupInSight by remember(list, groupKey) { derivedStateOf {
        if (groupKey == null) return@derivedStateOf false
        val layout = list.layoutInfo
        layout.visibleItemsInfo.any {
            it.key == groupKey && it.offset + it.size > 0 && it.offset < layout.viewportEndOffset - layout.afterContentPadding
        }
    } }
    val summary = group?.takeUnless { groupInSight }
    var summaryHeight by remember(model) { mutableStateOf(0.dp) }
    val largeTitle = largeText()
    val minimum = if (bot != null) BOT_TOP_HEIGHT else sessionHeaderHeight()
    var titleHeight by remember(model, minimum, largeTitle) { mutableStateOf(minimum) }
    val measureTitle = if (largeTitle) Modifier.onSizeChanged { titleHeight = with(density) { it.height.toDp() } } else Modifier
    val headerHeight = if (bot != null) titleHeight else titleHeight +
        (if (summary != null) summaryHeight else 0.dp) +
        (if (showProject) projectBarHeight(row?.isProjectLead == true) else 0.dp) + (if (sideWaits != null) sideChatWaitsHeight() else 0.dp)
    val appCtx = LocalContext.current
    // A picture or a film grows out of its place in the message; any other file opens in an app that shows it.
    fun whole(message: ChatMessage, f: ChatReplyFile): ZoomedFile? {
        val kind = zoomKind(f.name, f.picture) ?: return null
        val small = { pictureOf(f, f.file?.let { model.keptFiles.small[it] }) }
        return ZoomedFile(ZoomedFile.place(f, message), f.name, kind, small, model.keptFiles, com.waifucave.moss.phone.vm.KeptFiles.key(f, message), look = { model.keptFiles.look(f); small() }) {
            model.fetchReplyFile(f, message, java.io.File(appCtx.cacheDir, "reply-files"))
        }
    }
    /** Every picture and film of the conversation, or of the thread that is open, in the order they stand on the page. One that can't be had now is left out, but for the [pressed] one. */
    fun photos(pressed: String) = (if (model.openThread == null) PhotoRows.joined(model.messages) else model.thread.messages).filterNot { it.takenBack }
        .flatMap { m -> PhotoRows.standing(m).filter { !model.keptFiles.shut(it) || ZoomedFile.place(it, m) == pressed }.mapNotNull { whole(m, it) } }
    val latestRows by rememberUpdatedState(rows)
    fun openFile(message: ChatMessage, f: ChatReplyFile) {
        val file = whole(message, f)
        if (zoom == null || file == null) { scope.launch { openAttachment(appCtx, model, message, f) }; return }
        // A swipe goes on to the next one: past the first the earlier messages are read, and the page goes along.
        zoom.show(file, ZoomRow({ photos(file.id) }, more = { before ->
            if (before && model.openThread == null) {
                val had = photos(file.id).size
                while (model.hasEarlier && photos(file.id).size == had) { val first = model.messages.firstOrNull()?.id; model.loadEarlier { keep.at(list) }; if (model.messages.firstOrNull()?.id == first) break }
            }
        }, bring = { to ->
            val at = if (model.openThread != null) -1 else ZoomedFile.row(to.id)?.let { row -> latestRows.indexOfFirst { it is Item.Msg && (it.m.rowId == row || it.m.files.any { f -> f.of == row }) } } ?: -1
            if (at >= 0) list.scrollToItem(at + if (model.hasEarlier) 1 else 0, -list.layoutInfo.viewportSize.height / 3)
        }, moved = {
            // The person went there: nothing pulls them back to the newest message.
            if (model.openThread == null) { following = !list.canScrollForward; readsUp = !following }
        }))
    }
    var linked by remember(model) { mutableStateOf<ConversationModel?>(null) }
    val openLinked: suspend (String) -> Boolean = { id ->
        val destination = model.linkedConversation(id)
        linked = destination
        destination != null
    }
    val connectorPages = rememberConnectorPages(model)
    model.retry?.let { LaunchedEffect(it) { kotlinx.coroutines.delay(it.holds); model.retryOver(it) } }
    KeepSessions(model.messages, model.linkedSessions)
    LinkedSession(linked, cards) { linked = null }
    AsksBeforeLarge(model.keptFiles)
    val follower = rememberKeyboardFollower(imeOpen)
    CompositionLocalProvider(LocalTableTopHeight provides headerHeight, LocalWaitingCards provides cards.cards, LocalKeyboardFollower provides follower,
        LocalWork provides work, LocalReplyInterface provides reply, LocalKeptFiles provides model.keptFiles, LocalOpenSession provides openLinked,
        LocalGifFetch provides { file, message -> whole(message, file)?.fetch?.invoke() },
        // A card in a bot's conversation leads to its agent's session; one in that session is there already.
        LocalOpenCardSession provides (if (bot != null) openLinked else null), LocalLinkedSessions provides model.linkedSessions,
        LocalConnectorPages provides connectorPages, LocalAskForPage provides model::sendPress,
        LocalHolding provides holding, LocalRepeatedSessions provides remember(model.messages) { repeatedSessions(model.messages) }) {
    // Both headers float over the transcript.
    Box(Modifier.fillMaxSize().background(c.background).systemBarsPadding()) {
    Column(Modifier.fillMaxSize()) {
        // The composer is measured first and its height handed to the list, the fade and the picker in the same pass
        // (no size written to state during layout and read back by a sibling).
        ComposerOverlay(
            Modifier.weight(1f).fillMaxWidth().windowInsetsPadding(keyboardInsets)
                .keyboardFollowsFinger(imeOpen, follower),
            grown = { connectorPages.grown },
            anchor = {
                if (positioned && following && !list.isScrollInProgress && latest.value > 0) {
                    // Anchor the last item in the next measure, including a reply taller than the viewport.
                    list.requestScrollToItem(latest.value - 1, 1_000_000)
                }
            },
            body = { composerH ->
                Box(Modifier.fillMaxSize()) {
                LazyColumn(
                    state = list, modifier = Modifier.fillMaxSize()
                        .then(if (threadOpen) Modifier.clearAndSetSemantics {} else Modifier)
                        .dismissOnDown(taps = true, drags = !imeOpen || android.os.Build.VERSION.SDK_INT < 30) {
                        if (!hostView.hasPrivateFocus()) {
                            closeRequest++; pickerOpen = false
                            // (A touch in the page that has the keyboard leaves it there.)
                            if (!connectorPages.typedInto) { focusManager.clearFocus(); keyboard?.hide() }
                        }
                    }
                        .then(if (bot == null) Modifier.fadingEdges(list, top = headerHeight, bottom = composerH) else Modifier.softEdges({ list.canScrollBackward }, { list.canScrollForward }, top = headerHeight, bottom = composerH).behindThread(flight))
                        .then(if (codeSend == null) Modifier else Modifier.graphicsLayer { translationY = codeSend.distance() }).testTag("conversation-list"),
                    contentPadding = PaddingValues(start = side, end = side, top = headerHeight + 8.dp, bottom = composerH + 16.dp),
                    // A short conversation stands at the foot, above the box (as on the iPhone); a long one opens at its end by the scroll below.
                    verticalArrangement = Arrangement.spacedBy(4.dp, if (startsAtTop) Alignment.Top else Alignment.Bottom),
                ) {
                    if (model.hasEarlier) item("earlier") {
                        // Whoever asks for them reads further up, also where the button was in sight from the start: the end isn't followed then.
                        TextButton(onClick = { following = false; readsUp = true; scope.launch { model.loadEarlier { keep.at(list) } } }, modifier = Modifier.fillMaxWidth()) {
                            Text(phoneText("Show earlier messages"), style = MossType.footnote, color = c.text)
                        }
                    }
                    if (emptyRow) item("empty") {
                        Text(
                            if (model.source is ConversationModel.Source.OfBot) phoneText("This is the start of your conversation with {0}.", model.title) else phoneText("Nothing has been said in this session yet."),
                            style = MossType.footnote, color = c.secondary, modifier = Modifier.fillMaxWidth().padding(top = 40.dp), textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                        )
                    }
                    items(rows, key = ::rowKey) { item ->
                        val after = below[item] ?: 0
                        when (item) {
                            is Item.Divider -> Text(item.text, style = if (bot == null) MossType.footnote else MossType.caption, color = if (bot == null) c.secondary else c.quiet,
                                textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                                modifier = Modifier.moves(room, after + 1).fillMaxWidth().then(if (bot == null) Modifier.padding(vertical = 6.dp) else Modifier.padding(top = if (item === rows.first()) 4.dp else 20.dp, bottom = 12.dp)).goesBefore(headerHeight).semantics { heading() })
                            is Item.Msg -> if (item.m.action != null) {
                                val action = item.m.action
                                val job = work?.list?.live(action.callId)
                                val started = action.started?.let { id -> sessions?.rows?.firstOrNull { it.id == id } }
                                Column {
                                    val run = runs[item.m.id]
                                    if (run != null) {
                                        val open = item.m.id in unfolded
                                        val count = if (run.size == 1) phoneText("1 step") else phoneText("{0} steps", run.size)
                                        TextButton(modifier = Modifier.testTag("step-run-" + item.m.id).semantics {
                                            stateDescription = if (open) phoneText("Open") else phoneText("Closed")
                                        }, onClick = {
                                            openingSteps = if (open) null else item.m.id
                                            unfolded = if (open) unfolded - item.m.id else unfolded + item.m.id
                                        }) {
                                            Text(if (open) phoneText("Hide steps") else "$count · ${action.stepTitle()}")
                                        }
                                    }
                                    val split = group?.takeIf { it.call == action.callId }
                                    if (split != null && work != null) AgentStep(work, split)
                                    if ((split == null || action.childCount > 0 || action.page) && (run == null || item.m.id in unfolded)) ActionRow(action, mode == "all" || item.m.id in expandedActions,
                                        running = !model.reconnecting && waitingCards.isEmpty() && action.callId in model.runningActions, background = job != null) {
                                        expandedActions = if (item.m.id in expandedActions) expandedActions - item.m.id else expandedActions + item.m.id
                                    }
                                    if (!model.reconnecting && action.callId in model.runningActions) ElapsedStep(item.m.at)
                                    if (work != null && "toolPreview" in offered && action.failed == false && (run == null || item.m.id in unfolded)) {
                                        ToolPictures(work, item.m, action)
                                    }
                                    if (job != null && work != null && !model.reconnecting) RunningCommand(work, job)
                                    if (started != null) TextButton(onClick = { onOpenSession(started) }) { Text(started.title ?: phoneText(started.untitled)) }
                                }
                            } else if (item.m.proposal != null && work != null && sessions != null) {
                                ProposalLine(work, item.m.proposal, sessions, row?.archived == true, onOpenSession)
                            } else if (item.m.turnError) {
                                TurnFailure(item.m, model, bot != null, Modifier.padding(top = item.gapAbove).testTag("transcript-" + item.m.id))
                            } else if (bot == null && item.m.quiet != null) {
                                QuietLineRow(item.m, model, Modifier.padding(top = item.gapAbove).testTag("transcript-" + item.m.id), work)
                            } else if (item.m.warning != null) {
                                WarningCard(item.m.warning, PhoneWords.told(item.m.told, item.m.text, item.m.warning.code), Modifier.padding(top = item.gapAbove))
                            } else if (bot != null && item.m.question != null) Box(Modifier.testTag("transcript-" + item.m.id).padding(top = item.gapAbove).moves(room, after)) {
                                val open = drawn.question?.takeIf { it.callId == item.m.question.callId && !model.gone }
                                if (open != null) { val run = model.runOf(open); BotQuestion(run, botAccent) { a -> scope.launch { model.answer(run, a) } } }
                                else Box(Modifier.seatOf(item.m.id, flight)) { AnsweredQuestion(item.m.question, read.given[item.m.question.callId].orEmpty(), botAccent) }
                            } else if (bot != null) Column(Modifier.testTag("transcript-" + item.m.id).padding(top = item.gapAbove).fillMaxWidth(), horizontalAlignment = if (item.m.role == MessageRole.user) Alignment.End else Alignment.Start) {
                                read.line(item.m)?.let { words ->
                                    val alpha = lineAlpha(item.m.id, flight)
                                    val line = remember { FocusRequester() }
                                    val restore = !threadOpen && returnLine == item.m.id
                                    LaunchedEffect(restore) {
                                        if (restore) {
                                            withFrameNanos { }
                                            line.requestFocus()
                                            returnLine = null
                                        }
                                    }
                                    // (A new one comes up from behind its message, and shows on the way.)
                                    val came = remember { item.m.cameAt }
                                    ReplyLine(words, Modifier.moves(room, after + 1).graphicsLayer {
                                        room?.now
                                        this.alpha = alpha * if (room == null || came == null) 1f else ((Uptime.now() - came) / 300f).coerceIn(0f, 1f)
                                    }
                                        .focusRequester(line).focusProperties { canFocus = !threadOpen },
                                        open = if (item.m.message == null) null else ({
                                            scope.launch {
                                                returnLine = item.m.id
                                                model.openThread(item.m.id)
                                            }
                                        }))
                                }
                                MessageActions(item.m, { holding?.reply(it) }, holds = true, pull = { holding?.reply(item.m, it?.words ?: item.m.text, it?.on) }) {
                                    ConversationMessage(item.m, speaker, botAccent, read.given, Modifier.seatOf(item.m.id, flight), Modifier.graphicsLayer { alpha = if (item.m.id in flight.inThread) 0f else 1f }) {
                                        MessageRow(item.m, speaker, replyStyle, answeredText, room = room, after = after, replied = replies[item.m.id], accent = botAccent,
                                            onOpenReplyFile = { f -> openFile(item.m, f) })
                                    }
                                }
                            } else Column { MessageActions(item.m, model::replyTo, if (model.canWriteAnew(item.m)) ({ model.writeAnew(item.m) }) else null, if (model.asksBeside && (item.m.role == MessageRole.agent || item.m.role == MessageRole.bot) && item.m.text.isNotBlank()) ({ model.opens = BoxPanel.Ask(item.m.text) }) else null, if (model.canBranch(item.m)) ({ model.branch(item.m) }) else null) {
                                MessageRow(item.m, speaker, replyStyle, answeredText, room = room, after = after, replied = replies[item.m.id], modifier = Modifier.testTag("transcript-" + item.m.id).padding(top = item.gapAbove), accent = botAccent, answerActions = bot == null && item.m.role == MessageRole.agent && item.m.text.isNotBlank(), onBranch = if (item.m.id == newestReply && model.canBranch(item.m)) ({ model.branch(item.m) }) else null, onOpenReplyFile = { f ->
                                    openFile(item.m, f)
                                })
                            }
                                if (sessions != null) TurnChanges(model, item.m)
                                if (model.terminalOffered && item.m.role == MessageRole.agent) RunLines(model, item.m)
                                item.m.agent?.let { agent -> sessions?.rows?.firstOrNull { it.id == agent }?.let { child ->
                                    TextButton({ onOpenSession(child) }) { Text(child.title ?: phoneText("Open agent conversation")) }
                                } }
                                versions[item.m.id]?.let { place -> VersionsLine(place) { model.opens = BoxPanel.Version(it, place.at, null) } }
                            }
                            is Item.CardItem -> CardView(item.card, item.card.id in cards.answering, cards.note(item.card),
                                onAnswer = { o -> scope.launch { cards.answer(item.card, o) } },
                                onSettle = { if (cards.note(item.card) == CardNote.failed) cards.clearFailure(item.card) else cards.dismiss(item.card) },
                                changed = item.card.id in cards.changed, wait = cards.waitLeft(item.card), waitKey = cards.armedAt[item.card.id], onOpen = { f -> cards.open(item.card, f) }, onScrolled = { o, e -> cards.scrolled(item.card, o, e) }, refusal = cards.refusals[item.card.id],
                            ticked = { cards.isTicked(it, item.card) }, onTick = { cards.toggle(it, item.card) },
                            boxesSeen = cards.boxesSeen[item.card.id + "#" + item.card.hash] ?: emptySet(), onBoxSeen = { cards.boxSeen(it, item.card) }, accent = replyAccent,
                                model = cards, onOpened = { scope.launch { showWhole(item.card.id) } }, modifier = Modifier.fingers(item.card.id, { if (cards.note(item.card) == null) hold.down(item.card, live.value) }, hold::up).testTag("transcript-card-" + item.card.id).padding(top = 6.dp))
                            is Item.Private -> if (requests != null && privateClient != null && bot != null) key(item.prompt.request) {
                                Box(Modifier.padding(top = if (item == firstAtEnd) next else 0.dp)) { PrivateEntryCard(item.prompt, replyAccent, privateClient, requests, entrySecure && !pickerOpen && controlsOpen == null) }
                            }
                            Item.New -> NewLine()
                            is Item.Question -> Box(Modifier.padding(top = if (item == firstAtEnd) next else 0.dp).moves(room, after, comes = room?.makes == true)) {
                                val run = model.runOf(item.asked)
                                BotQuestion(run, botAccent) { a -> scope.launch { model.answer(run, a) } }
                            }
                            is Item.There -> CardLine(MossIcon.Hand, phoneText("Answer this on {0}.", item.environment), "answer-there", Modifier.padding(vertical = 8.dp))
                            Item.Status -> {
                                val afterUser = waitingCards.isEmpty() && visible.lastOrNull()?.role == MessageRole.user
                                // While the computer is used the bubble closes round its screen; a press opens that.
                                val screen = if (usesComputer) ScreenInBubble(speaker, bot?.face, model.computer) { showsScreen = true } else null
                                if (bot != null) ThinkingBubble(model.stepLine ?: if (model.computer.stays) null else phoneText("Thinking"), room,
                                    Modifier.padding(top = if (item == firstAtEnd) next else 0.dp).moves(room, 0, comes = room?.makes == true), screen)
                                else {
                                    val again = model.retry?.takeIf { waitingCards.isEmpty() && !model.reconnecting }
                                    // While a request is tried again, the working line says how long the turn has run. Under a screen nothing stands.
                                    val progress = @Composable { TurnProgress(model.turnInfo, work, drawn.messages.lastOrNull { it.role == MessageRole.user }?.at?.takeIf { again == null || model.turnBegan == null },
                                        groupShown = group != null) }
                                    if (writing && model.computer.stays) progress()
                                    TurnBubble(model.turnLine ?: phoneText("Session is {0}", mood.name), afterUser, again, model.turnBegan, screen)
                                    if (writing && !model.computer.stays) progress()
                                }
                            }
                        }
                    }
                }
                    if (!threadOpen) connectorPages.expanded?.let { page ->
                        LaunchedEffect(waitingCards.map { it.id }) { if (waitingCards.isNotEmpty()) page.expand(false) }
                        ExpandedPage(page, Modifier.fillMaxSize().padding(top = headerHeight, bottom = composerH))
                    }
                    if (pickerOpen) {
                        Box(Modifier.fillMaxSize().clickable(MutableInteractionSource(), null) { pickerOpen = false }.clearAndSetSemantics {})
                    }
                    // Over the messages, under the message box: that answers in it.
                    if (model.openThread != null) key(model.openThread) {
                        ThreadOver(model, flight, speaker, botAccent, if (writing && model.thread.messages.lastOrNull()?.role == MessageRole.user) model.stepLine ?: phoneText("Thinking") else null, top = headerHeight, bottom = composerH)
                    }
                }
            },
            composer = {
                Column(Modifier.fillMaxWidth().padding(bottom = LocalTabSpace.current).testTag("composer-area")) {
                    model.errorText?.let { e ->
                        Row(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                            Icon(MossIcon.Alert.vector, null, tint = c.secondary, modifier = Modifier.size(16.dp))
                            Spacer(Modifier.width(8.dp))
                            Text(phoneText(e), style = MossType.footnote, color = c.secondary, modifier = Modifier.weight(1f))
                            if (model.failedSend != null) {
                                FilledTonalButton(onClick = { scope.launch { model.retry() } }, enabled = model.canSend, contentPadding = PaddingValues(horizontal = 14.dp)) {
                                    Text(phoneText("Retry"), style = MossType.footnote, fontWeight = FontWeight.SemiBold)
                                }
                            }
                        }
                    }
                    if (bot == null && sessions != null && offered.isNotEmpty() && waitingCards.isEmpty() && (model.canRetryTurn || model.retryingTurn)) {
                        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                            if (model.retryNotice != null || model.messages.lastOrNull()?.turnError != true) {
                                Text(model.retryNotice?.let { phoneText(it) } ?: phoneText("The last turn failed."), style = MossType.footnote, modifier = Modifier.weight(1f))
                            }
                            TextButton(enabled = model.canRetryTurn, modifier = Modifier.testTag("retry-turn"),
                                onClick = { scope.launch { model.retryTurn() } }) { Text(phoneText("Try again")) }
                        }
                    }
                    if (bot == null && row != null && drawn.question == null && waitingCards.isEmpty()) QuestionReminder(row, model)
                    if (bot == null && drawn.question == null && !model.gone && !speaking) row?.closing?.let { ClosingCardView(it, model) }
                    val q = drawn.question.takeIf { bot == null && !speaking }
                    // The draft stays out of sight while a question or a permission card has the field's place.
                    if (!model.gone && (q != null || boxCard != null)) {
                        val landing = LocalLanding.current
                        val kept = phoneText("Your draft is kept until you answer")
                        if (landing != null && landing.standsIn(model)) {
                            HandedStrip(kept) { landing.choosing = true }
                        } else if (model.draft.isNotBlank() || model.staged.isNotEmpty() || model.stagedFiles.isNotEmpty()) {
                            Text(kept, style = MossType.footnote, color = c.secondary,
                                modifier = Modifier.align(Alignment.CenterHorizontally).padding(horizontal = 20.dp, vertical = 4.dp).testTag("kept-draft"))
                        }
                    }
                    // Deleted on the computer: nothing to send to.
                    if (model.gone) {
                        Spacer(Modifier.height(4.dp))
                    } else if (q != null) key(q.callId) {
                        // Answers and a skip carry the call the composer drew: the model refuses them for another one.
                        val plan = q.questions.firstOrNull()?.plan
                        if (plan != null) PlanComposer(q, plan, PermissionLevel.then(model.level), onThen = { model.setPlanThen(it, confirmed = it.needsConfirmation) }, onAnswer = { callId, answers -> model.answerQuestion(callId, answers) }, run = model.codeRunOf(q))
                        else CodeQuestion(q, onSubmit = { callId, answers -> model.answerQuestion(callId, answers) },
                            onSkip = if (model.canSkipQuestion) ({ callId -> model.skipQuestion(callId) }) else null, run = model.codeRunOf(q))
                    } else if (bot != null && (boxCard != null || boxed)) {
                        PermissionBox(boxCard, boxHold, cards, replyAccent) { boxed = false; if (backToKeys) { backToKeys = false; keysAgain++ } }
                    } else {
                        Box(if (room == null) Modifier else Modifier.onGloballyPositioned { room.field = it.boundsInRoot() }) { Composer(model, preset, pickerOpen, onPicker = { pickerOpen = it }, closeRequest = closeRequest, accent = botAccent, onControls = { controlsOpen = it }, box = boxText, again = keysAgain, voicePanel = voicePanel, onSpeaking = { speaking = it }) }
                    }
                }
            },
            overlay = { composerH ->
                val endHidden by remember(list, composerH, density) { derivedStateOf {
                    val layout = list.layoutInfo
                    val last = layout.visibleItemsInfo.lastOrNull() ?: return@derivedStateOf false
                    last.index < layout.totalItemsCount - 1 || last.offset + last.size > layout.viewportEndOffset - with(density) { composerH.roundToPx() }
                } }
                // A row that came into view over the composer is read.
                if (fresh != null) LaunchedEffect(fresh, list, composerH, density) {
                    snapshotFlow {
                        val layout = list.layoutInfo
                        val foot = layout.viewportEndOffset - with(density) { (composerH + 20.dp).roundToPx() }
                        layout.visibleItemsInfo.lastOrNull { it.offset < foot && (it.key as? String)?.startsWith("m-") == true }?.key as? String
                    }.collect { key ->
                        val m = key?.let { k -> model.messages.lastOrNull { "m-" + it.rowId == k } }
                        com.waifucave.moss.phone.model.EarlierShown.seqOfMessage(m?.id ?: "")?.takeUnless(com.waifucave.moss.phone.model.EarlierShown::isShown)?.let(fresh::sees)
                    }
                }
                if (model.openThread == null && positioned && endHidden && list.canScrollForward && !pickerOpen && controlsOpen == null && !model.gone) {
                    val kind = when {
                        writing -> JumpKind.Thinking
                        // A coding session counts what came instead.
                        fresh == null && model.answerRevision > seenAnswer -> JumpKind.Answer
                        else -> JumpKind.Arrow
                    }
                    Box(Modifier.fillMaxSize()) {
                        JumpToEnd(kind, Modifier.align(Alignment.BottomCenter).padding(bottom = composerH + 10.dp), session = bot == null, replies = fresh?.shown?.count ?: 0) {
                            // To the first new thing, with the line over it when it stands there: from there on they read down.
                            val new = fresh?.shown?.takeIf { it.count > 0 }
                            val at = new?.next?.let { next -> rows.indexOfFirst { it is Item.Msg && it.m.rowId == next } } ?: -1
                            if (at < 0) scope.launch { scrollToEnd() }
                            else scope.launch { list.animateScrollToItem((if (rows.getOrNull(at - 1) == Item.New) at - 1 else at) + if (model.hasEarlier) 1 else 0) }
                        }
                    }
                }
                if (!model.gone && (bot != null || model.question == null)) ControlsOverlay(model, controlsOpen, onOpen = { controlsOpen = it }, composerHeight = composerH)
                if (!model.gone && boxCard == null && (bot != null || model.question == null)) {
                    Box(Modifier.fillMaxSize()) {
                        ComposerPicker(model, open = pickerOpen, onClose = { pickerOpen = false }, keyboard = keyboardInsets,
                            modifier = Modifier.align(Alignment.BottomStart).padding(start = 16.dp, end = 16.dp, bottom = composerH + 4.dp))
                    }
                }
            },
        )
    }
    if (bot != null && !threadOpen) BotTop(bot, mood, rememberCharacter(bot, model).also { HoldsWhileScrolled(it, list) }, { onBotLook(bot) }, { onBotSettings(bot) }, onBell, cards.waitingCount,
        browser = model.browserTab != null, onBack = onBack, onBrowser = { model.watchModel()?.let(onBrowser) }, modifier = measureTitle) {
        if (!model.gone && !model.reconnecting) key(model.engine, bot.mainSession) {
            TalkButton(model.engine, bot.mainSession, bot) { voicePanel = it }
        }
    }
    else if (row != null) Column(if (showProject || sideWaits != null) Modifier.background(c.background) else Modifier) {
        ConversationHeader(model, row, onBack, onNewSession, sessions, onArchived, measureTitle, onBrowser = { model.watchModel()?.let(onBrowser) }, onRename = onRename, onDelete = onDelete,
            onSideChats = if (beside?.of(row.id).isNullOrEmpty() && !model.asksBeside) null else ({ sideChats = SideChatsAt(null) }))
        if (summary != null && work != null) {
            TextButton(onClick = { work.open(work.list?.activeGroup) },
                modifier = Modifier.fillMaxWidth().background(c.background).testTag("agent-summary")
                    .onSizeChanged { summaryHeight = with(density) { it.height.toDp() } }) {
                Text(summary.summary(), style = MossType.footnote, color = c.text)
            }
        }
        sideWaits?.let { chat -> SideChatWaits(chat) { sideChats = SideChatsAt(chat.id) } }
        if (showProject && sessions != null) ProjectMembers(row, sessions, cards, onOpenSession)
    }
    LaunchedEffect(model, sessions != null) { model.opensSessions = sessions != null }
    if (sessions != null && row != null) BranchesOff(model, row, sessions) { model.opens = BoxPanel.Version(it, null, null) }
    sideChats?.let { at -> if (sessions != null && row != null) SideChatsPanel(row.id, sessions, cards, at.chat, remember(at) { if (model.asksBeside) sessions.asking(row.id, at.about) else null }) { sideChats = null } }
    if (model.reconnecting && !threadOpen) ReconnectingBar(Modifier.align(Alignment.TopCenter).padding(top = headerHeight))
    }
    }
}

/**
 * "Reconnecting…" while the link comes back, in a fixed place under the conversation's top: seen however far up the person
 * has scrolled, and never over the newest message. The status line's own look, on the page's colour.
 */
@Composable
internal fun ReconnectingBar(modifier: Modifier = Modifier) {
    Box(modifier.fillMaxWidth().background(MossTheme.colors.background).testTag("reconnecting")) {
        StatusLine(RECONNECTING_TEXT, Modifier.padding(horizontal = 20.dp, vertical = 6.dp))
    }
}

/**
 * The line that says the day stands in the middle, where the bot's name (a session's title) stands over the thread. It is gone before it would come
 * under it, so a conversation a little longer than the screen begins below the name, never with half a line behind it. [foot]: where the name ends.
 */
@Composable
private fun Modifier.goesBefore(foot: Dp): Modifier {
    val limit = WindowInsets.systemBars.getTop(LocalDensity.current) + with(LocalDensity.current) { foot.toPx() }
    val top = remember { mutableFloatStateOf(Float.MAX_VALUE) }
    return onGloballyPositioned { top.floatValue = it.positionInRoot().y }.graphicsLayer { alpha = dayLineSeen((top.floatValue - limit) / density) }
}

/** How much of a day's line is seen with its top this far (in dp) under the name's foot. */
internal fun dayLineSeen(under: Float): Float = (under / 6f).coerceIn(0f, 1f)

/** At ordinary sizes the face and name occupy 92 dp. A larger name moves the list and sticky table headings down together. */
internal val BOT_TOP_HEIGHT = 92.dp
/** The cards that wait for the person, for what stands over the conversation and may wait for one of them. */
internal val LocalWaitingCards = compositionLocalOf { emptyList<Card>() }
internal val LocalTableTopHeight = compositionLocalOf { BOT_TOP_HEIGHT }
private val BOT_FACE = 64.dp
private val BOT_CAPSULE_OVERLAP = 10.dp

/**
 * The top of a bot's conversation, in the spirit of a call screen's: the bot's own live face, large, centred and standing free, and its name
 * on a pill that overlaps the face's foot; the side panel at the left, the bell and (only while a tab is open to watch) Browser at the right.
 * A press on the bot opens its look and its name, holding it its settings. The list passes under all of it and goes soft there ([softEdges]).
 * The face is the bot's, from its record, still when animations are off.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun BotTop(bot: Bot, mood: FaceMood, figure: BotFigureModel, look: () -> Unit, settings: () -> Unit, bell: (() -> Unit)?, count: Int, browser: Boolean, onBack: () -> Unit, onBrowser: () -> Unit, modifier: Modifier, voice: @Composable () -> Unit) {
    val c = MossTheme.colors
    val large = largeText()
    Box(modifier.fillMaxWidth().testTag("bot-top")) {
        val height = if (large) Modifier.heightIn(min = BOT_TOP_HEIGHT) else Modifier.height(BOT_TOP_HEIGHT)
        Box(Modifier.fillMaxWidth().then(height).padding(horizontal = 8.dp)) {
            CenterAlignedTopAppBar(
                title = {},
                windowInsets = WindowInsets(0, 0, 0, 0),
                colors = TopAppBarDefaults.centerAlignedTopAppBarColors(containerColor = Color.Transparent),
                navigationIcon = {
                    Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        RoundButton(MossIcon.ChevronsRight.vector, phoneText("Open the side panel"), onClick = onBack)
                        voice()
                    }
                },
                actions = {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (browser) RoundButton(MossIcon.Browser.vector, phoneText("Browser"), onClick = onBrowser)
                        if (bell != null) RoundButton(MossIcon.Bell.vector, if (count > 0) phoneText("Needs you") else phoneText("Notices"), dot = count > 0, onClick = bell)
                    }
                },
            )
            Column(
                Modifier.align(Alignment.TopCenter).padding(top = 4.dp).testTag("bot-top-title")
                    .semantics(mergeDescendants = true) { heading(); contentDescription = bot.name; figure.standing?.let { stateDescription = it } }
                    .combinedClickable(remember { MutableInteractionSource() }, null, onClickLabel = phoneText("Customize"), onLongClickLabel = phoneText("Bot settings"), onLongClick = settings, onClick = look),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                // The whole shape is there; the name lies over its foot, which shines through it softly.
                val face = rememberGraphicsLayer(); val shine = rememberGraphicsLayer()
                // (Hers doesn't: a web view is drawn once.)
                val ownFace = !showsPortrait(bot, figure)
                BotHead(bot, mood, BOT_FACE, figure, Modifier.testTag("bot-top-face").drawWithContent { face.record { this@drawWithContent.drawContent() }; drawLayer(face) })
                // The pill overlaps the face's foot: its layout height is shorter than it draws, so the title's bottom is the pill's.
                val overlap = with(LocalDensity.current) { BOT_CAPSULE_OVERLAP.roundToPx() }
                val density = LocalDensity.current
                val nameDensity = if (large) density else Density(density.density, minOf(density.fontScale, 1.3f))
                CompositionLocalProvider(LocalDensity provides nameDensity) {
                    Row(
                        Modifier
                            .layout { m, constraints ->
                                // The room under the face is shorter than the pill (it overlaps the face): measured with no height limit.
                                val p = m.measure(constraints.copy(minHeight = 0, maxHeight = Constraints.Infinity))
                                layout(p.width, p.height - overlap) { p.place(0, -overlap) }
                            }
                            .widthIn(max = if (large) 360.dp else 220.dp)
                            .clip(if (large) RoundedCornerShape(22.dp) else CircleShape)
                            .drawBehind {
                                drawRect(c.softButton)
                                if (android.os.Build.VERSION.SDK_INT >= 31) { val r = 2.5.dp.toPx(); shine.renderEffect = androidx.compose.ui.graphics.BlurEffect(r, r, androidx.compose.ui.graphics.TileMode.Decal) }
                                // Softer in the dark, where white letters stand before it and the face may be white too.
                                shine.alpha = if (c.dark) 0.3f else 0.42f
                                // (Worked out before the block: in it the density asks itself, without an end.)
                                val x = (size.width - BOT_FACE.toPx()) / 2; val y = (BOT_CAPSULE_OVERLAP - BOT_FACE).toPx()
                                shine.record { translate(x, y) { drawLayer(face) } }
                                if (ownFace) drawLayer(shine)
                            }
                            .padding(start = 16.dp, end = 9.dp, top = 5.dp, bottom = 5.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        ConversationTitle(bot.name, MossType.chat, c.text, Modifier.weight(1f, fill = false).testTag("name"))
                        Spacer(Modifier.width(2.dp))
                        // It says that a press opens something: the bot's look and its name.
                        Icon(MossIcon.ChevronRight.vector, null, tint = c.quiet, modifier = Modifier.size(14.dp))
                    }
                }
            }
        }
    }
}

/** The open panel of a session's side chats: at one chat, or at the list. */
private data class SideChatsAt(val chat: String?, /** The answer a new one is asked about. */ val about: String? = null)

// A minimum at accessibility sizes. The title and environment can each need a second line.
@Composable
private fun sessionHeaderHeight() = if (largeText()) 96.dp else 64.dp

@Composable
private fun ConversationHeader(model: ConversationModel, session: SessionRow, onBack: () -> Unit, create: (() -> Unit)?, sessions: com.waifucave.moss.phone.vm.SessionsListModel?, onArchived: () -> Unit, modifier: Modifier, onBrowser: () -> Unit, onSideChats: (() -> Unit)? = null, onRename: (() -> Unit)? = null, onDelete: (() -> Unit)? = null) {
    val c = MossTheme.colors
    val side = session.sideOf != null
    var menu by remember(session.id) { mutableStateOf(false) }
    var organizing by remember(session.id) { mutableStateOf(false) }
    val context = LocalContext.current
    var action by model::panelAction
    DisposableEffect(model) { onDispose { model.panelAction = null; model.pluginPanel = null } }
    // (Without a connection nothing is said of it: it is one all the same.)
    val privateChat = session.isPrivate || session.id in model.engine.code.controls.collectAsState().value.privateChats
    var deleting by remember(session.id) { mutableStateOf(false) }
    if (deleting && sessions != null) DeleteSessionDialog(session, sessions) { deleting = false }
    var closing by remember(session.id) { mutableStateOf(false) }
    val op = rememberSheetOperation()
    if (closing) AlertDialog(onDismissRequest = { closing = false }, title = { Text(phoneText("Close and delete this private chat?")) },
        text = { op.Status() }, confirmButton = {
            TextButton(enabled = !op.busy, onClick = {
                op.run(phoneText("The environment didn’t confirm closing this chat.")) {
                    model.engine.code.closePrivate(session.id)
                    closing = false
                    onArchived()
                }
            }) { Text(phoneText("Close and delete"), color = c.destructive) }
        }, dismissButton = { TextButton({ closing = false }) { Text(phoneText("Keep open")) } })
    var moving by remember(session.id) { mutableStateOf(false) }
    if (moving && LocalDemoExamples.current != null) {
        AlertDialog(onDismissRequest = { moving = false }, text = { Text(phoneText("Pair another environment to move a session.")) },
            confirmButton = { TextButton({ moving = false }) { Text(phoneText("Done")) } })
    } else if (moving && sessions != null) MoveSheet({ sessions.moving(session) }, { model.opens = BoxPanel.Version(it, null, null) }) { moving = false }
    var foldering by remember(session.id) { mutableStateOf(false) }
    if (foldering && sessions != null) FoldersSheet({ sessions.folders(session) }) { foldering = false }
    LaunchedEffect(model.opens) { if (model.opens == BoxPanel.Changes) { model.opens = null; action = CodeAction.Changes } }
    var requestedFile by remember(session.id) { mutableStateOf<String?>(null) }
    val request = model.turnInfo.request?.takeIf { it.at != model.requestedPanel?.at && it.what in setOf("terminal", "file", "page", "changes", "tasks") }
    val boardHere = LocalWork.current
    val panelRow = remember(model, boardHere) { PanelRow(model, boardHere) }
    if (sessions != null) CompositionLocalProvider(LocalPanels provides panelRow.takeIf { !side }) { key(session.id) {
        model.pluginPanel?.let { key(it.id) { PluginPanelPage(panelRow, it) } }
        SessionActionPanel(session, sessions, action, onArchived, requestedFile) { action = null; requestedFile = null }
        val board = LocalWork.current
        model.page?.let { page ->
            when (page) {
                CodePage.Move, CodePage.Folders, CodePage.New, CodePage.Files, CodePage.Changes, CodePage.Options, CodePage.Tasks, CodePage.Overview ->
                    LaunchedEffect(page) {
                        model.page = null
                        when (page) {
                            CodePage.Move -> moving = true
                            CodePage.Folders -> foldering = true
                            CodePage.New -> create?.invoke()
                            CodePage.Files -> action = CodeAction.Files
                            CodePage.Changes -> action = CodeAction.Changes
                            CodePage.Options -> action = CodeAction.Options
                            else -> board?.open(overview = page == CodePage.Overview)
                        }
                    }
                else -> key(page) { SessionTools(page, session, model, sessions, onBrowser) }
            }
        }
    } }
    if (sessions != null && !side) SessionKeys(session, model) { action = it }
    val height = if (largeText()) Modifier.heightIn(min = sessionHeaderHeight()).padding(vertical = 6.dp)
        else Modifier.height(sessionHeaderHeight())
    Row(modifier.fillMaxWidth().background(c.background.copy(alpha = .95f)).testTag("session-top").then(height)
        .padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        if (side) RoundButton(MossIcon.ArrowLeft.vector, phoneText("All side chats"), onClick = onBack)
        else RoundButton(MossIcon.Sidebar.vector, phoneText("Open the side panel"), onClick = onBack)
        Column(Modifier.weight(1f).semantics(mergeDescendants = true) { heading() }, verticalArrangement = Arrangement.spacedBy(2.dp)) {
            ConversationTitle(session.codingProject?.takeIf { session.isProjectLead }?.name ?: if (side) session.sideTitle else session.title ?: if (session.chat) phoneText(session.untitled) else phoneText("Session"), MossType.name, c.text, Modifier.testTag("session-title"))
            ConversationTitle(if (privateChat) phoneText("Private chat") else if (side) phoneText("Side chat") else listOf(session.computer, session.place).filter { it.isNotBlank() }.joinToString(" • "),
                MossType.footnote, c.secondary, Modifier.testTag("session-subtitle"))
        }
        if (request != null && sessions != null) RoundButton(MossIcon.Panel.vector, phoneText("Review ") + request.what) {
            when (request.what) {
                "file" -> {
                    requestedFile = request.path?.removePrefix(session.root.orEmpty().trimEnd('/') + "/")?.takeIf { path ->
                        path.isNotBlank() && path.split('/').all { runCatching { childPath("", it) }.isSuccess }
                    }
                    action = CodeAction.Files
                }
                "changes" -> action = CodeAction.Changes
                "tasks" -> boardHere?.open()
                "terminal" -> if (model.terminalOffered) {
                    model.terminal = null
                    model.page = CodePage.Terminal
                }
                "page" -> model.page = CodePage.Browser
            }
            model.requestedPanel = request
        }
        if (sessions != null && !side && !model.reconnecting && model.engine.code.controls.collectAsState().value.offersTalk)
            key(session.id) { TalkButton(model.engine, session.id) }
        if (model.browserTab != null) RoundButton(MossIcon.Browser.vector, phoneText("Browser"), onClick = onBrowser)
        Box {
            RoundButton(MossIcon.More.vector, phoneText("Session actions")) { organizing = false; menu = true }
            DropdownMenu(menu, { menu = false }) {
                @Composable fun copyId() = DropdownMenuItem({ Text(phoneText("Copy session ID")) }, leadingIcon = { Icon(MossIcon.Copy.vector, null) }, onClick = {
                    menu = false
                    context.getSystemService(android.content.ClipboardManager::class.java)
                        ?.setPrimaryClip(android.content.ClipData.newPlainText(phoneText("Session ID"), session.id))
                })
                // What moves a session about stands behind one row, as on the iPhone: with all of it the menu's last entries were out of sight.
                val organizes = sessions != null && (com.waifucave.moss.phone.vm.MoveModel.can(session) || (model.branches != null && session.archived != true) || session.isProjectLead ||
                    SessionNest.upper(session, sessions.rows) != null || SessionNest.places(session, sessions.rows).isNotEmpty())
                if (organizing && organizes) {
                    DropdownMenuItem({ Text(phoneText("Organize")) }, { organizing = false }, leadingIcon = { Icon(MossIcon.ChevronLeft.vector, phoneText("Back")) })
                    HorizontalDivider()
                    if (sessions != null && com.waifucave.moss.phone.vm.MoveModel.can(session)) DropdownMenuItem({ Text(phoneText("Move")) }, leadingIcon = { Icon(MossIcon.Monitor.vector, null) },
                        onClick = { menu = false; moving = true })
                    if (sessions != null && model.branches != null && session.archived != true) DropdownMenuItem({ Text(Branches.MENU) }, leadingIcon = { Icon(MossIcon.Branch.vector, null) },
                        onClick = { menu = false; model.branching = ConversationModel.Branching(null) })
                    if (sessions != null) {
                        if (SessionNest.upper(session, sessions.rows) != null) DropdownMenuItem({ Text(phoneText("Move to top level")) }, leadingIcon = { Icon(MossIcon.Outdent.vector, null) },
                            onClick = { menu = false; action = CodeAction.TopLevel })
                        if (SessionNest.places(session, sessions.rows).isNotEmpty()) DropdownMenuItem({ Text(phoneText("Nest under")) }, leadingIcon = { Icon(MossIcon.Indent.vector, null) },
                            onClick = { menu = false; action = CodeAction.NestUnder })
                    }
                    copyId()
                    session.branch?.takeIf { it.isNotEmpty() }?.let { branch ->
                        DropdownMenuItem({ Text(phoneText("Copy branch")) }, leadingIcon = { Icon(MossIcon.Copy.vector, null) }, onClick = { menu = false; copyMessage(context, branch, false) })
                    }
                    if (sessions != null && session.isProjectLead) DropdownMenuItem({ Text(phoneText("Finish project")) }, leadingIcon = { Icon(MossIcon.CheckCircle.vector, null) }, onClick = {
                        menu = false
                        action = CodeAction.FinishProject
                    })
                    return@DropdownMenu
                }
                if (model.terminalOffered) DropdownMenuItem({ Text(phoneText("Terminal")) }, onClick = { menu = false; model.page = CodePage.Terminal })
                if (privateChat) DropdownMenuItem({ Text(phoneText("Close private chat")) }, onClick = { menu = false; closing = true })
                if (create != null) DropdownMenuItem({ Text(if (session.chat) phoneText("New chat") else phoneText("New session")) }, leadingIcon = { Icon(MossIcon.Plus.vector, null) },
                    onClick = { menu = false; create() })
                if (sessions != null) {
                    if (!side) DropdownMenuItem({ Text(phoneText("Mark unread")) }, onClick = { menu = false; action = CodeAction.Unread })
                    if (LocalDemoExamples.current == null && !side) DropdownMenuItem({ Text(phoneText("Session tools")) }, leadingIcon = { Icon(MossIcon.Panel.vector, null) },
                        onClick = { menu = false; model.page = CodePage.Tools })
                    DropdownMenuItem({ Text(if (session.pinned) phoneText("Unpin") else phoneText("Pin")) },
                        leadingIcon = { Icon((if (session.pinned) MossIcon.Unpin else MossIcon.Pin).vector, null) },
                        onClick = { menu = false; action = if (session.pinned) CodeAction.Unpin else CodeAction.Pin })
                    DropdownMenuItem({ Text(phoneText("Rename")) }, leadingIcon = { Icon(MossIcon.Pencil.vector, null) }, onClick = { menu = false; action = CodeAction.Rename })
                }
                else if (onRename != null) DropdownMenuItem({ Text(phoneText("Rename")) }, leadingIcon = { Icon(MossIcon.Pencil.vector, null) }, modifier = Modifier.testTag("side-chat-rename"), onClick = { menu = false; onRename() })
                if (organizes) DropdownMenuItem({ Text(phoneText("Organize")) }, { organizing = true }, modifier = Modifier.testTag("session-menu-organize"),
                    leadingIcon = { Icon(MossIcon.Layers.vector, null) }, trailingIcon = { Icon(MossIcon.ChevronRight.vector, null) })
                else copyId()
                if (onDelete != null) DropdownMenuItem({ Text(phoneText("Delete"), color = c.destructive) }, leadingIcon = { Icon(MossIcon.Trash.vector, null, tint = c.destructive) },
                    modifier = Modifier.testTag("side-chat-delete"), onClick = { menu = false; onDelete() })
                if (sessions != null) {
                    DropdownMenuItem({ Text(phoneText("Archive"), color = c.destructive) }, leadingIcon = { Icon(MossIcon.Archive.vector, null, tint = c.destructive) },
                        onClick = { menu = false; action = CodeAction.Archive })
                    if (sessions.offersDeletion(session)) {
                        DropdownMenuItem({ Text(phoneText("Delete"), color = c.destructive) }, leadingIcon = { Icon(MossIcon.Trash.vector, null, tint = c.destructive) },
                            modifier = Modifier.testTag("delete-session-menu"), onClick = { menu = false; deleting = true })
                    }
                    HorizontalDivider()
                    // A chat has files of its own, and no changes to a project.
                    val work = LocalWork.current
                    if (work != null && work.list != null) {
                        DropdownMenuItem({ Text(phoneText("Overview")) }, leadingIcon = { Icon(MossIcon.Panel.vector, null) }, onClick = { menu = false; work.open(overview = true) })
                        DropdownMenuItem({ Text(phoneText("Background tasks")) }, leadingIcon = { Icon(MossIcon.Terminal.vector, null) }, onClick = { menu = false; work.open() })
                    }
                    if (!session.chat) DropdownMenuItem({ Text(phoneText("Changes")) }, leadingIcon = { Icon(MossIcon.FileDiff.vector, null) }, onClick = { menu = false; action = CodeAction.Changes })
                    DropdownMenuItem({ Text(phoneText("Files")) }, leadingIcon = { Icon(MossIcon.Folder.vector, null) }, onClick = { menu = false; action = CodeAction.Files })
                    if (LocalDemoExamples.current == null && com.waifucave.moss.phone.vm.FoldersModel.can(session)) DropdownMenuItem({ Text(phoneText("Folders")) }, leadingIcon = { Icon(MossIcon.FolderOpen.vector, null) },
                        onClick = { menu = false; foldering = true })
                    DropdownMenuItem({ Text(phoneText("Options")) }, leadingIcon = { Icon(MossIcon.Gear.vector, null) }, onClick = { menu = false; action = CodeAction.Options })
                    // (The demo has no session tools, where it stands otherwise.)
                    if (LocalDemoExamples.current != null && !side) DropdownMenuItem({ Text(phoneText("Export session")) }, leadingIcon = { Icon(MossIcon.ExportFile.vector, null) },
                        onClick = { menu = false; model.page = CodePage.Export })
                    if (onSideChats != null) DropdownMenuItem({ Text(phoneText("Side chats")) }, leadingIcon = { Icon(MossIcon.Chat.vector, null) }, onClick = { menu = false; onSideChats() })
                }
            }
        }
    }
}

/** A small muted line under the person's bubble: "Queued", or "Not delivered: <why>" with the danger tone on the first words only. */
@Composable
internal fun DeliveryMark(delivery: Delivery, /** It comes while the person is here: it fades in. */ comes: Boolean = false) {
    val c = MossTheme.colors
    val shown = remember { Animatable(if (comes) 0f else 1f) }
    LaunchedEffect(Unit) { shown.animateTo(1f, tween((MessageMotion.SHOWS * 1_000).toInt())) }
    val text = androidx.compose.ui.text.buildAnnotatedString {
        val word = delivery.word
        // Only a fault is in danger tone; "Queued" and "Not run" (the person's own Stop) are muted throughout.
        if (word == null || !delivery.danger) append(delivery.label)
        else {
            withStyle(SpanStyle(color = c.destructive)) { append(word) }
            delivery.detail?.let { append(": "); append(it) }
        }
    }
    Text(text, style = MossType.small, color = c.secondary,
        // Read with the bubble (its row's description names it), so it adds nothing of its own.
        modifier = Modifier.padding(top = 2.dp).graphicsLayer { alpha = shown.value }.clearAndSetSemantics {})
}

@Composable
internal fun MessageRow(
    message: ChatMessage,
    speaker: String,
    style: ReplyStyle,
    answered: Map<String, String> = emptyMap(),
    modifier: Modifier = Modifier,
    /** The open conversation's motion, and how many bubbles stand after this row; none where nothing moves. */
    room: ChatRoom? = null,
    after: Int = 0,
    /** What the person said next: the option of a choice they took. */
    replied: String? = null,
    onOpenReplyFile: ((ChatReplyFile) -> Unit)? = null,
    accent: String? = null,
    answerActions: Boolean = false,
    /** A new session can go on from this answer, now. */
    onBranch: (() -> Unit)? = null,
) {
    val c = MossTheme.colors
    // A bot's conversation speaks in the messages' size; a coding session keeps its own.
    val said = if (style == ReplyStyle.Bubbles) MossType.chat else MossType.body
    val (quote, body) = remember(message.text, message.files.isEmpty()) { MessageQuote.split(message.wordsAlone) }
    val tint = accent?.takeIf { style.hasBubble }?.let { CardPalette.bubble(it, c.dark) }
    // It came while the person is here: what is new of it moves in. A row drawn again later stands.
    val comes = room != null && message.cameAt != null && Uptime.now() - message.cameAt < MessageMotion.FRESH
    val own = remember { Moves() }
    when (message.role) {
        MessageRole.user -> Column(
            modifier.moves(room, after, comes, message.sent, end = true, moves = own).fillMaxWidth().layout { measurable, bounds ->
                val width = minOf(bounds.maxWidth, ((bounds.maxWidth + 44.dp.roundToPx()) * .70f).toInt())
                val child = measurable.measure(bounds.copy(minWidth = width, maxWidth = width))
                layout(bounds.maxWidth, child.height) { child.placeRelative(bounds.maxWidth - width, 0) }
            }.semantics(mergeDescendants = true) {
                val lead = (quote?.let { phoneText("Reply to {0}. ", it) } ?: "") + if (message.answersQuestion == null) phoneText("You: {0}", body) else phoneText("Your answer: {0}", body)
                contentDescription = lead + (message.delivery?.let { ". ${it.label}" } ?: "")
                // "Not delivered" is a status: announced when it appears.
                if (message.delivery is Delivery.NotDelivered || message.delivery == Delivery.Taken) liveRegion = LiveRegionMode.Polite
            },
            horizontalAlignment = Alignment.End,
        ) {
            // Several questions stand in the bubble, each over its answer: only one is named above it.
            message.answersQuestion?.takeIf { (message.answers?.size ?: 1) == 1 }?.let { id ->
                // The person's answer to (or skip of) a question asked above: the question small above it.
                Box(Modifier.padding(bottom = 2.dp).testTag("answer-caption")) {
                    FadingText(answered[id] ?: message.answersQuestionText ?: phoneText("Answer to a question"), MossType.small, c.secondary, maxLines = 1, softWrap = false)
                }
            }
            if (quote != null) QuoteStrip(quote)
            val ink = if (tint == null || accent == null) c.userBubbleText else CardPalette.bubbleInk(accent, c.dark)
            val bubble = Modifier.onSizeChanged { own.bubble = it.width }.background(tint ?: c.userBubble, BUBBLE_SHAPE).padding(horizontal = BubbleSize.horizontal, vertical = BubbleSize.vertical)
            val several = message.answers?.takeIf { it.size > 1 }
            if (several == null) { if (body.isNotBlank()) Held(message, "0", body, outgoing = true, theirs = message.reaction) {
                val lines = remember { arrayOfNulls<androidx.compose.ui.text.TextLayoutResult>(1) }
                Text(body, style = said, color = ink, modifier = bubble.hugsLines { lines[0] }, onTextLayout = { lines[0] = it })
            } }
            else Column(bubble.testTag("answers"), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                several.forEach { a ->
                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(a.question, style = MossType.footnote, color = ink.copy(alpha = 0.72f))
                        Text(a.answer, style = said, color = ink)
                    }
                }
            }
            message.delivery?.let { DeliveryMark(it, comes = room?.makes == true) }
            if (message.files.isNotEmpty()) Box(Modifier.padding(top = 4.dp)) { ReplyFilesRow(message, onOpenReplyFile) }
        }
        MessageRole.bot, MessageRole.agent -> {
            val reply = LocalReplyInterface.current.takeUnless { message.markdownOnly }
            val reader = LocalReplyReader.current
            val drawing = remember(body, reader, reply != null, message.coming, message.role, message.opened, message.cameAt) {
                readPart(ReplyPart.Markdown, message.id) {
                    val source = if (message.coming && body.length <= MarkdownParser.MAX_CHARS)
                        MarkdownTables.writing(body) else body
                    val segments = reader.segments(source, reply != null)
                    val pieces = if (message.role == MessageRole.bot || message.opened != null)
                        replyPieces(segments, always = message.coming || message.cameAt != null) else null
                    segments to pieces
                }
            }
            val segments = drawing?.first
            val pieces = drawing?.second
            val galleryFiles = remember(message.id, segments, message.files) { mutableStateMapOf<Any, Set<Int>>() }
            // A bot's words stand in bubbles and its components between them, on the conversation's own ground. One message still:
            // one speaker's small gap between the pieces, read in the order it was written.
            Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(if (pieces != null) 4.dp else 6.dp)) {
                if (quote != null) QuoteStrip(quote)
                if (pieces == null) {
                    var failed by remember(body) { mutableStateOf(false) }
                    val plain = segments == null || failed
                    val watch = if (plain) Modifier else Modifier.replyDrawing(ReplyPart.Reply, body) { failed = true }
                    Box(Modifier.moves(room, after, comes).then(watch)) {
                        Held(message, "0", body, can = message.role == MessageRole.bot) {
                            if (segments == null || failed) WordsBubble(style, false, message.title) { PlainReply(body, style == ReplyStyle.Bubbles) }
                            else ReplySurface(segments, message, speaker, style, true, 0, onOpenReplyFile, galleryFiles)
                        }
                    }
                } else {
                    val first = pieces.indexOfFirst { it !is ReplyPiece.Part }
                    pieces.forEachIndexed { n, piece ->
                        // (A block that only names the pictures sent with it draws nothing: they stand under it.)
                        if (message.photosBelow && piece is ReplyPiece.Part && piece.part.type == "photos") return@forEachIndexed
                        var failed by remember(body, n) { mutableStateOf(false) }
                        if (failed) {
                            val words = if (piece is ReplyPiece.Part) piece.source else piece.said.ifEmpty { body }
                            WordsBubble(style, false, null) { PlainReply(words, style == ReplyStyle.Bubbles) }
                            return@forEachIndexed
                        }
                        val part = when (piece) {
                            is ReplyPiece.Table -> ReplyPart.Table
                            is ReplyPiece.Code -> ReplyPart.Code
                            is ReplyPiece.Part, is ReplyPiece.Mixed -> ReplyPart.Component
                            is ReplyPiece.Words -> ReplyPart.Markdown
                        }
                        val moves = remember { Moves() }
                        // The first new one is the thinking bubble, where there was one.
                        val from = remember { if (comes && n == message.stood && message.became != null) room?.thinking?.invoke() else null }
                        Box(Modifier.moves(room, after + pieces.size - 1 - n, comes = comes && n >= message.stood && (from == null || !(piece is ReplyPiece.Words || piece is ReplyPiece.Table || piece is ReplyPiece.Code || piece is ReplyPiece.Part && piece.part.type == "choices")), moves = moves).replyDrawing(part, body) { failed = true }) { Held(message, n.toString(), if (pieces.size == 1) body else piece.said, inReply = piece.inReply.takeIf { pieces.size > 1 || it != piece.said }, can = piece.holds && message.opened == null) { when (piece) {
                            is ReplyPiece.Words -> WordsBubble(style, wideWords(piece.blocks), message.title.takeIf { n == first }, room, from, moves) {
                                MarkdownBlocks(piece.blocks, speaker = if (n == first) message.title ?: speaker else null, bubble = style == ReplyStyle.Bubbles, across = style == ReplyStyle.FullWidth)
                            }
                            is ReplyPiece.Table -> if (style == ReplyStyle.FullWidth) CodeTable(piece.table) else TableBubble(piece.table, if (room != null && from != null) Modifier.becomes(room, from, moves, c.botBubble, c.secondary, rim = rimColour()) else null, if (room != null && from != null) Modifier.comesIn(room, moves) else Modifier)
                            is ReplyPiece.Code -> CodeBubble(piece.code, if (room != null && from != null) Modifier.becomes(room, from, moves, c.botBubble, c.secondary, rim = rimColour()) else null, if (room != null && from != null) Modifier.comesIn(room, moves) else Modifier)
                            is ReplyPiece.Mixed -> ReplySurface(piece.segments, message, speaker, style, n == first, n * 1000, onOpenReplyFile, galleryFiles)
                            is ReplyPiece.Part -> if (reply != null) BasicReply(piece.part, message, reply, onOpenReplyFile, replied, if (room != null && from != null) Modifier.becomes(room, from, moves, c.botBubble, c.secondary) else null, if (room != null && from != null) Modifier.comesIn(room, moves) else Modifier)
                        } } }
                    }
                }
                message.page?.let { ConnectorPageRow(it, LocalAskForPage.current) }
                message.file?.let { FileCard(it) }
                if (message.files.isNotEmpty()) {
                    // A `photos` block of its words holds all its pictures.
                    val inBlock = pieces.orEmpty().any { it is ReplyPiece.Part && it.part.type == "photos" }
                    val shown = galleryFiles.values.flatten()
                    val remaining = message.files.filterNot { it.picture && (inBlock || it.preview != null && it.n in shown) }
                    if (remaining.isNotEmpty()) ReplyFilesRow(message.copy(files = remaining), onOpenReplyFile)
                }
                if (answerActions) {
                    val context = LocalContext.current
                    // Keep the glyphs centred on their touch targets even when optional actions are missing.
                    // The iPhone's `Theme.answerMarks`: on dark nearer the words than the quiet grey.
                    val ink = if (c.dark) androidx.compose.ui.graphics.Color(0xFFCCCCCC) else c.secondary
                    Row(Modifier.offset(x = (-14).dp).horizontalScroll(rememberScrollState()).testTag("answer-actions"), verticalAlignment = Alignment.CenterVertically) {
                        IconButton(onClick = {
                            copyMessage(context, message.text, mine = false)
                        }) { Icon(MossIcon.Copy.vector, phoneText("Copy answer"), tint = ink, modifier = Modifier.size(20.dp)) }
                        IconButton(onClick = {
                            val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, message.text)
                            context.startActivity(Intent.createChooser(send, phoneText("Share answer")))
                        }) { Icon(MossIcon.Share.vector, phoneText("Share answer"), tint = ink, modifier = Modifier.size(20.dp)) }
                        if (onBranch != null) IconButton(onClick = onBranch, modifier = Modifier.testTag("branch-answer")) { Icon(MossIcon.Branch.vector, Branches.TITLE, tint = ink, modifier = Modifier.size(20.dp)) }
                        val work = LocalWork.current
                        ReadAnswer(message.text, ink)
                        val seq = EarlierShown.seqOfMessage(message.id)
                        if (work != null && work.pins != null && seq != null && !EarlierShown.isShown(seq)) {
                            val pinned = work.pins.orEmpty().any { it.seq == seq }
                            IconButton(onClick = { work.pin(seq, !pinned) }, enabled = !work.busy) {
                                Icon(if (pinned) MossIcon.Unpin.vector else MossIcon.Pin.vector, if (pinned) phoneText("Unpin answer") else phoneText("Pin answer"),
                                    tint = ink, modifier = Modifier.size(20.dp))
                            }
                        }
                        Text(TimeText.stamp(message.at, nowMs()), style = MossType.footnote, color = ink, modifier = Modifier.padding(start = 4.dp).testTag("answer-time"))
                    }
                }
            }
        }
        MessageRole.note -> {
            val said = message.approval?.sentence(speaker)
            if (message.savedSecret != null) SavedSecretBlock(message.savedSecret, modifier)
            else if (message.approval != null && said != null) {
                // A command that waited for the person: their own words for how it stands, and the command below in code.
                Column(modifier.fillMaxWidth().padding(vertical = 4.dp).semantics(mergeDescendants = true) {}, horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(said, style = MossType.footnote, color = c.secondary, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
                    message.approval.commandLine?.let {
                        FadingText(it, style = MossType.footnote.copy(fontFamily = androidx.compose.ui.text.font.FontFamily.Monospace), color = c.secondary,
                            textAlign = androidx.compose.ui.text.style.TextAlign.Center, maxLines = 2)
                    }
                }
            } else Text(if (message.text == "This agent doesn't offer an effort setting for this model. MOSS cleared your choice.") phoneText(message.text) else PhoneWords.told(message.told, message.text, message.lineWarning?.code), style = MossType.footnote, color = c.secondary,
                textAlign = androidx.compose.ui.text.style.TextAlign.Center, modifier = modifier.fillMaxWidth().padding(vertical = 4.dp))
        }
        MessageRole.question -> message.question?.let { if (it.given != null) AnsweredQuestionRow(it, speaker, modifier) else AskedQuestionRow(it, speaker, modifier) }
        MessageRole.thinking -> message.thinking?.let { ThinkingRow(it, LocalReplyInterface.current?.running ?: false, modifier) }
    }
}

/** One bubble of a reply, as wide as its words need. An agent's report names the agent and how it ended ("Codex finished") above them. */
@Composable
private fun WordsBubble(style: ReplyStyle, wide: Boolean, title: String?, room: ChatRoom? = null, from: Becoming? = null, moves: Moves? = null, words: @Composable () -> Unit) {
    val c = MossTheme.colors
    val bubble = if (style == ReplyStyle.FullWidth) Modifier.fillMaxWidth() else Modifier.layout { measurable, bounds ->
        val cap = style.proseWidth(bounds.maxWidth.toDp() + 44.dp, wide).roundToPx().coerceIn(0, bounds.maxWidth)
        val child = measurable.measure(bounds.copy(minWidth = 0, maxWidth = cap))
        layout(child.width, child.height) { child.placeRelative(0, 0) }
    }
    val grows = room != null && from != null && moves != null
    val ground = if (grows) Modifier.becomes(room!!, from!!, moves!!, c.botBubble, c.secondary) else Modifier.background(c.botBubble, BUBBLE_SHAPE)
    Column(if (style == ReplyStyle.FullWidth) bubble.padding(vertical = 4.dp) else bubble.then(ground).padding(horizontal = BubbleSize.horizontal, vertical = BubbleSize.vertical)
        .then(if (grows) Modifier.comesIn(room!!, moves!!) else Modifier),
        verticalArrangement = Arrangement.spacedBy(4.dp)) {
        // TalkBack reads the title once, with the words.
        title?.let { Text(it, style = MossType.small, fontWeight = FontWeight.SemiBold, color = c.secondary, modifier = Modifier.clearAndSetSemantics {}) }
        words()
    }
}

/** A reply's words and its interactive blocks. In a bubble they share one surface; each control keeps its own semantics and block state. */
@Composable
private fun ReplySurface(segments: List<MarkdownParser.Segment>, message: ChatMessage, speaker: String, style: ReplyStyle, first: Boolean, key: Int,
    onOpenReplyFile: ((ChatReplyFile) -> Unit)?, galleryFiles: MutableMap<Any, Set<Int>>) {
    val c = MossTheme.colors
    val reply = LocalReplyInterface.current
    val grouped = style == ReplyStyle.Bubbles && segments.any { it is MarkdownParser.Segment.Visual }
    val surface = if (grouped) Modifier.fillMaxWidth().background(c.botBubble, BUBBLE_SHAPE).padding(horizontal = BubbleSize.horizontal, vertical = BubbleSize.vertical) else Modifier
    val titled = if (first) segments.indexOfFirst { it is MarkdownParser.Segment.Words || it is MarkdownParser.Segment.Prose && it.text.isNotBlank() } else -1
    Column(surface, verticalArrangement = Arrangement.spacedBy(if (grouped) 12.dp else 6.dp)) {
        segments.forEachIndexed { n, segment ->
            when (segment) {
                is MarkdownParser.Segment.Words -> Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    message.title.takeIf { n == titled }?.let { Text(it, style = MossType.small, fontWeight = FontWeight.SemiBold, color = c.secondary, modifier = Modifier.clearAndSetSemantics {}) }
                    MarkdownBlocks(segment.blocks, speaker = message.title ?: speaker, bubble = style == ReplyStyle.Bubbles, across = style == ReplyStyle.FullWidth)
                }
                is MarkdownParser.Segment.Prose -> if (segment.text.isNotBlank()) {
                    val title = message.title.takeIf { n == titled }
                    val said = @Composable { MarkdownText(segment.text, speaker = message.title ?: speaker, tables = style == ReplyStyle.Bubbles, across = style == ReplyStyle.FullWidth) }
                    if (grouped) Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        title?.let { Text(it, style = MossType.small, fontWeight = FontWeight.SemiBold, color = c.secondary, modifier = Modifier.clearAndSetSemantics {}) }
                        said()
                    } else WordsBubble(style, remember(segment.text) { wideWords(MarkdownParser.parse(segment.text)) }, title, words = said)
                }
                // A component stands on its own (`replyPieces`): here it is one that can't be drawn, as its words.
                is MarkdownParser.Segment.Visual -> if (segment.botPart || reply == null) MarkdownBlockView(MdBlock.Code("moss-bot", segment.code))
                else CompositionLocalProvider(LocalGifMessage provides message) { VisualBlock(
                    code = segment.code, key = message.id + "#" + (key + n), coding = style == ReplyStyle.FullWidth, files = message.files,
                    onOpenFile = onOpenReplyFile, onGallery = { tile, shown ->
                        if (shown.isEmpty()) galleryFiles.remove(tile) else galleryFiles[tile] = shown
                    },
                    live = reply.running && reply.newestReplyId == message.id,
                    canSend = reply.canPress, send = reply.send, blocks = reply.blocks,
                    fallback = { MarkdownBlockView(MdBlock.Code(VisualLibrary.FENCE_TAG, segment.code)) },
                    width = if (style == ReplyStyle.FullWidth) VisualWidth.of(segment.code) else VisualWidth.Fill,
                ) }
            }
        }
    }
}

/**
 * A question where it was asked: the question and its options as asked, in the bot's own box, and below it, apart, the
 * phone's own line saying how it ended. An open one is answered in the composer's place; this row takes no answer.
 */
@Composable
internal fun AskedQuestionRow(question: AskedQuestion, asker: String, modifier: Modifier = Modifier) {
    val c = MossTheme.colors
    val shape = RoundedCornerShape(14.dp)
    val status = question.state.status
    val parts = question.parts.ifEmpty { if (question.text.isNotEmpty()) listOf(AskedQuestion.Part(question.header, question.text, question.options)) else emptyList() }
    val said = status?.let { s -> s.detail?.let { "${phoneText(s.title)}: $it" } ?: phoneText(s.title) } ?: phoneText("Waiting for your answer")
    val spokenText = parts.joinToString(" ") { it.text }.ifEmpty { question.text }
    // A long one is kept short in the conversation; a press shows the rest of it.
    var whole by rememberSaveable(question.callId) { mutableStateOf(false) }
    Column(
        modifier.fillMaxWidth().padding(end = 32.dp).clip(shape).border(0.5.dp, c.stroke, shape).testTag("asked-question")
            .clickable(onClickLabel = if (whole) phoneText("Show less") else phoneText("Show all of it")) { whole = !whole }
            .semantics(mergeDescendants = true) { contentDescription = phoneText("{0} asked: {1}. {2}", asker, spokenText, said) },
    ) {
        if (parts.isNotEmpty()) {
            // The bot's words, in their own box: nothing in them can pass for the status below.
            Column(Modifier.fillMaxWidth().background(c.botBubble).padding(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                parts.forEach { part ->
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        part.header?.let { Text(it, style = MossType.caption, fontWeight = FontWeight.SemiBold, color = c.secondary) }
                        FadingText(part.text, MossType.body, c.text, maxLines = if (whole) Int.MAX_VALUE else 6)
                        if (part.options.isNotEmpty()) {
                            FadingText(part.options.joinToString(" · "), MossType.footnote, c.secondary, maxLines = if (whole) Int.MAX_VALUE else 3)
                        }
                    }
                }
            }
            HorizontalDivider(color = c.stroke)
        }
        // The phone's own footer: how the question ended.
        Column(Modifier.fillMaxWidth().background(c.softButton).padding(horizontal = 12.dp, vertical = 8.dp).testTag("questionStatus"),
            verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(status?.let { phoneText(it.title) } ?: phoneText("Waiting for your answer below"), style = MossType.footnote, fontWeight = FontWeight.SemiBold, color = c.secondary)
            // The plugin's id, small and as plain text.
            status?.detail?.let { FadingText(it, MossType.small, c.secondary, maxLines = 1, softWrap = false) }
        }
    }
}

/**
 * A coding session's question that is over, where it was asked: a thin frame, the question in grey, and what the person gave in a filled
 * row of its own under it, with a tick in its middle. Several choices and own words are one text; without an answer the row says why in grey.
 */
@Composable
internal fun AnsweredQuestionRow(question: AskedQuestion, asker: String, modifier: Modifier = Modifier) {
    val c = MossTheme.colors
    val given = question.given.orEmpty()
    val parts = question.parts.ifEmpty { given.map { AskedQuestion.Part(text = it.question) } }
    val rows = parts.map { p -> given.firstOrNull { it.question == p.text }?.answer?.takeIf { it.isNotEmpty() }?.let(p::given) }
    val answered = rows.any { it != null }
    val ended = question.state.status?.let { phoneText(it.title) } ?: phoneText("Closed")
    // Why there is none: at each question left out of an answer, or once under the last.
    fun none(i: Int) = when { parts.getOrNull(i)?.plan != null && rows[i] == null -> phoneText("Not started"); rows.getOrNull(i) != null -> null; answered -> phoneText("Skipped"); i >= parts.lastIndex -> ended; else -> null }
    // A long answer is kept short in the conversation; a press shows the rest of it.
    var whole by rememberSaveable(question.callId) { mutableStateOf(false) }
    val said = if (parts.isEmpty()) ended else parts.indices.joinToString(" ") { i -> parts[i].text + " " + (rows[i] ?: none(i) ?: "") }
    Column(
        modifier.widthIn(max = 480.dp).fillMaxWidth().border(1.dp, c.text.copy(alpha = if (c.dark) .12f else .1f), RoundedCornerShape(18.dp))
            .testTag("answered-question")
            .clickable(interactionSource = null, indication = null, onClickLabel = if (whole) phoneText("Show less") else phoneText("Show all of it")) { whole = !whole }
            .semantics(mergeDescendants = true) { contentDescription = phoneText("{0} asked: {1}", asker, said) }
            .padding(start = 6.dp, top = 12.dp, end = 6.dp, bottom = 6.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (parts.isEmpty()) AnswerRow(ended, given = false, whole)
        parts.forEachIndexed { i, part ->
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                // A finished plan opens in place with the same formatting as the waiting plan.
                if (part.plan != null) Box(Modifier.padding(start = 10.dp, end = 10.dp, bottom = 3.dp).then(if (whole) Modifier else Modifier.heightIn(max = 140.dp)).clipToBounds()) { PlanText(part.plan) }
                else Text(part.text, style = MossType.body, color = c.secondary, modifier = Modifier.padding(start = 10.dp, end = 10.dp, bottom = 3.dp))
                rows[i]?.let { AnswerRow(it, given = true, whole) }
                none(i)?.let { AnswerRow(it, given = false, whole) }
            }
        }
    }
}

@Composable
private fun AnswerRow(text: String, given: Boolean, whole: Boolean) {
    val c = MossTheme.colors
    Row(
        Modifier.fillMaxWidth().background(c.text.copy(alpha = if (c.dark) .1f else .06f), RoundedCornerShape(12.dp))
            // One line is 45 high, two are 54.
            .heightIn(min = 45.dp).padding(start = 10.dp, top = 6.dp, end = 14.dp, bottom = 6.dp)
            .testTag(if (given) "answer-given" else "answer-none"),
        horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically,
    ) {
        FadingText(text, MossType.body, if (given) c.text else c.secondary, Modifier.weight(1f), maxLines = if (whole) Int.MAX_VALUE else 8)
        if (given) Icon(MossIcon.Check.vector, null, tint = c.secondary, modifier = Modifier.size(17.dp))
    }
}

/** A file a message carries, as its own card: a tile for its kind, its name and what the engine says about it. */
@Composable
private fun FileCard(file: ChatFile) = Box(Modifier.width(IntrinsicSize.Max)) {
    FileBlock(file.name, null, Modifier.semantics(mergeDescendants = true) { contentDescription = phoneText("File: {0}, {1}", file.name, file.detail) })
}

/** How large a picture of this size stands in a message, in dp: as large as fits 280 by 320, in its own shape. */
internal fun pictureFits(shown: ChatReplyFile.Shown): Pair<Float, Float> {
    val by = minOf(280f / shown.width, 320f / shown.height)
    return maxOf(1f, shown.width * by) to maxOf(1f, shown.height * by)
}

/** The files of a message, under its words: a picture from its preview inline, any other as a card with its name and, under it, where it is and how
 *  large. A press gets it (`onOpen`) and opens it; one that can't be had now says why. Two pictures or more of a bot's are one row to swipe through, the
 *  other files under it. */
@Composable
internal fun ReplyFilesRow(message: ChatMessage, onOpen: ((ChatReplyFile) -> Unit)?) {
    val row = PhotoRows.row(message)
    if (row.isEmpty()) { FilesInAColumn(message, onOpen); return }
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        message.replyCaption?.let { Text(it, style = MossType.footnote, color = MossTheme.colors.quiet) }
        PhotoRow(row, message, onOpen)
        val others = message.files.filter { !it.picture }
        if (others.isNotEmpty()) FilesInAColumn(message.copy(files = others, replyCaption = null), onOpen)
    }
}

@Composable
private fun FilesInAColumn(message: ChatMessage, onOpen: ((ChatReplyFile) -> Unit)?) {
    val c = MossTheme.colors
    val shown = LocalKeptFiles.current
    val library = shown ?: remember { com.waifucave.moss.phone.vm.KeptFiles(null) }
    val ids = message.files.mapNotNull { it.file }
    val context = LocalContext.current
    LaunchedEffect(shown, ids) { shown?.let { it.onThisPhone(context); it.follow(ids) } }
    // (Again when the environment it lies on is back.)
    LaunchedEffect(shown, ids, ids.map { library.states[it]?.state == com.waifucave.moss.phone.model.KeptFile.State.away }) {
        shown?.let { it.onThisPhone(context); message.files.forEach { f -> it.look(f) } }
    }
    Column(verticalArrangement = Arrangement.spacedBy(4.dp), horizontalAlignment = if (message.role == MessageRole.user) Alignment.End else Alignment.Start) {
        message.replyCaption?.let { Text(it, style = MossType.footnote, color = c.quiet) }
        // The cards that stand under each other are all as wide as the widest of them.
        val cards = ArrayList<ChatReplyFile>()
        message.files.forEachIndexed { n, f ->
            val small = f.file?.let { library.small[it] }
            val film = zoomKind(f.name) == ZoomKind.Film
            val bitmap = remember(f.picture, f.preview, small) { pictureOf(f, small) }
            // The place of a sent picture has its own shape before the picture is here, so nothing below it moves.
            val place = f.shown?.takeIf { bitmap != null || library.pictured(f) }
            val gif = f.picture && isGif(f.name) && !library.shut(f)
            val pictured = bitmap != null || place != null || gif
            if (!pictured) cards.add(f)
            if ((pictured || n == message.files.lastIndex) && cards.isNotEmpty()) {
                FileCards(cards.toList(), message, library, onOpen)
                cards.clear()
            }
            if (pictured) {
                val key = com.waifucave.moss.phone.vm.KeptFiles.key(f, message)
                val coming = library.coming[key]
                val said = (if (coming != null) phoneText("Stop getting ") else if (film) phoneText("Film: ") else phoneText("Picture: ")) + f.name
                val download = coming == null && !library.shut(f) && onOpen != null && key !in library.here
                val press = Modifier.zoomPlace(ZoomedFile.place(f.n, message.rowId), BUBBLE_RADIUS).clip(BUBBLE_SHAPE).bubbleRim().clickable(enabled = (!library.shut(f) || coming != null) && onOpen != null) { if (coming != null) library.stop(key) else onOpen?.invoke(f) }
                if (place != null) {
                    val (width, height) = pictureFits(place)
                    Box(Modifier.widthIn(max = width.dp).aspectRatio(width / height).then(press).background(c.softButton).semantics { contentDescription = said }) {
                        if (bitmap != null || gif) ReplyPicture(bitmap?.asImageBitmap(), null, Modifier.fillMaxSize(), f, message, androidx.compose.ui.layout.ContentScale.Crop, small)
                        if (download) DownloadSign()
                    }
                } else if (bitmap != null || gif) Box(contentAlignment = Alignment.Center) {
                    ReplyPicture(bitmap?.asImageBitmap(), said, Modifier.widthIn(max = 280.dp).heightIn(max = 320.dp).then(press), f, message, small = small)
                    if (film && coming == null) PlaySign()
                    if (download) DownloadSign()
                }
                f.title?.let { Text(it, style = MossType.chat, color = c.text) }
                f.caption?.let { Text(it, style = MossType.footnote, color = c.quiet) }
                (library.word(f) ?: library.line(f, message).takeIf { coming != null } ?: library.refused[key])?.let { Text(it, style = MossType.footnote, color = c.quiet) }
            }
        }
    }
}

@Composable
private fun FileCards(files: List<ChatReplyFile>, message: ChatMessage, library: com.waifucave.moss.phone.vm.KeptFiles, onOpen: ((ChatReplyFile) -> Unit)?) {
    Column(Modifier.width(IntrinsicSize.Max), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        files.forEach { f ->
            val key = com.waifucave.moss.phone.vm.KeptFiles.key(f, message)
            val coming = library.coming[key]
            val shut = library.shut(f)
            val line = library.line(f, message)
            Held(message, "f${f.n}", f.name, Modifier.fillMaxWidth(), inReply = f.name, outgoing = message.role == MessageRole.user) { FileBlock(f.title ?: f.name, listOfNotNull(f.caption, line).joinToString(" · ").ifEmpty { null }, Modifier.fillMaxWidth().zoomPlace(ZoomedFile.place(f.n, message.rowId), BUBBLE_RADIUS).clip(BUBBLE_SHAPE)
                .clickable(enabled = onOpen != null && (!shut || coming != null)) { if (coming != null) library.stop(key) else onOpen?.invoke(f) }
                .semantics(mergeDescendants = true) { contentDescription = (if (coming == null) phoneText("File: ") else phoneText("Stop getting ")) + listOfNotNull(f.name, line).joinToString(" · ") },
                shut = shut, coming = coming, away = !shut && f.file !in library.here) }
        }
    }
}

/** A picture's small preview, or a still of a film ([small]: the one brought from the library), no larger in memory than it is drawn; null: it is neither, or has none. */
internal fun pictureOf(f: ChatReplyFile, small: ByteArray?): android.graphics.Bitmap? {
    if (!f.picture && zoomKind(f.name) != ZoomKind.Film || small == null && f.preview == null) return null
    return try {
        val bytes = small ?: Base64.decode(f.preview, Base64.DEFAULT)
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        if (bounds.outWidth in 1..4096 && bounds.outHeight in 1..4096) {
            bounds.inJustDecodeBounds = false
            while (maxOf(bounds.outWidth, bounds.outHeight) / bounds.inSampleSize.coerceAtLeast(1) > 1024) bounds.inSampleSize = bounds.inSampleSize.coerceAtLeast(1) * 2
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        } else null
    } catch (_: Exception) { null }
}

/**
 * The conversation's area: the composer measured first at the bottom, then the body under it and the overlay over it,
 * each given the composer's height in the same layout pass, as a scaffold does with its bars.
 */
@Composable
private fun ComposerOverlay(
    modifier: Modifier,
    /** Changes as something in the conversation grew by itself (a connector's page): then too it stays at its end. */
    grown: () -> Int,
    anchor: () -> Unit,
    body: @Composable (composerHeight: Dp) -> Unit,
    composer: @Composable () -> Unit,
    overlay: @Composable (composerHeight: Dp) -> Unit,
) {
    val previousRoom = remember { intArrayOf(-1, 0) }
    SubcomposeLayout(modifier) { constraints ->
        val width = constraints.maxWidth
        val height = constraints.maxHeight
        val loose = Constraints(minWidth = width, maxWidth = width, minHeight = 0, maxHeight = height)
        val bar = subcompose("composer", composer).map { it.measure(loose) }
        val barHeight = bar.maxOfOrNull { it.height } ?: 0
        val room = height - barHeight
        val grew = grown()
        if (previousRoom[0] >= 0 && (room != previousRoom[0] || grew != previousRoom[1])) anchor()
        previousRoom[0] = room; previousRoom[1] = grew
        val barDp = barHeight.toDp()
        val full = Constraints(minWidth = width, maxWidth = width, minHeight = height, maxHeight = height)
        val under = subcompose("body") { body(barDp) }.map { it.measure(full) }
        val over = subcompose("overlay") { overlay(barDp) }.map { it.measure(full) }
        layout(width, height) {
            under.forEach { it.place(0, 0) }
            bar.forEach { it.place(0, height - it.height) }
            over.forEach { it.place(0, 0) }
        }
    }
}

private fun ToolAction.stepTitle() = if (ownWords) phoneText(words) else words.replace('_', ' ')

@Composable
internal fun ActionRow(action: ToolAction, open: Boolean, running: Boolean, background: Boolean, toggle: () -> Unit) {
    val c = MossTheme.colors
    val nested = action.childCount > 0
    Column {
    Row(Modifier.fillMaxWidth().padding(start = (action.depth.coerceAtMost(5) * 16).dp)
        .then(if (nested) Modifier.clickable(role = androidx.compose.ui.semantics.Role.Button, onClick = toggle).semantics {
            stateDescription = if (open) phoneText("Open") else phoneText("Closed")
        } else Modifier)
        .heightIn(min = if (nested) 48.dp else 36.dp), verticalAlignment = Alignment.CenterVertically) {
        if (nested) Icon(if (open) MossIcon.ChevronDown.vector else MossIcon.ChevronRight.vector,
            if (open) phoneText("Collapse actions") else phoneText("Show actions"), tint = c.secondary)
        else if (action.depth > 0) Spacer(Modifier.width(24.dp))
        ToolGlyph(remember(action.name) { toolIcon(action.name.orEmpty()) }, running && action.failed == null)
        Spacer(Modifier.width(6.dp))
        if (action.starts) Text(phoneText(action.words), style = MossType.line, color = c.text, modifier = Modifier.weight(1f))
        else {
            if (action.sends) {
                val said = action.summary?.let(Sealed::visible)
                // A long line fades and gives way before the sentence does; the largest letters wrap instead.
                if (largeText()) Text(listOfNotNull(phoneText(action.words), said).joinToString(" · "), style = MossType.line, color = c.text, modifier = Modifier.weight(1f).testTag("sent-message"))
                else Row(Modifier.weight(1f).testTag("sent-message"), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    FadingText(phoneText(action.words), style = MossType.line, color = c.text, maxLines = 1, softWrap = false)
                    if (said != null) NameText(said, MossType.line, c.secondary, Modifier.weight(1f, fill = false))
                }
            } else if (action.longLabel) WorkName(LocalWork.current, "call:" + action.callId, action.words, Modifier.weight(1f))
            else FadingText(action.stepTitle(), MossType.line, c.text, Modifier.weight(1f), maxLines = if (largeText()) Int.MAX_VALUE else 1)
            val status = if (background) phoneText("Running in background") else when (action.failed) { true -> phoneText("Failed"); false -> phoneText("Done"); null -> phoneText("Started") }
            Text(if (nested) "${action.childCount} · $status" else status, color = c.secondary, style = MossType.footnote)
        }
    }
    if (action.page) ConnectorPageRow(SentPage(action.callId, ""), LocalAskForPage.current)
    }
}

internal fun replyViewer(context: android.content.Context, file: java.io.File, picture: Boolean): Intent {
    val uri = FileProvider.getUriForFile(context, context.packageName + ".replyfiles", file)
    return Intent(Intent.ACTION_VIEW).setDataAndType(uri, replyMime(file.extension.lowercase(), picture))
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
}

internal fun replyMime(extension: String, picture: Boolean): String =
    MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension)?.takeUnless { it == "application/octet-stream" } ?: when (extension) {
        "docx" -> "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        "xlsx" -> "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        "pptx" -> "application/vnd.openxmlformats-officedocument.presentationml.presentation"
        "svg" -> "image/svg+xml"
        "glb" -> "model/gltf-binary"
        "gltf" -> "model/gltf+json"
        "md" -> "text/markdown"
        "mp4" -> "video/mp4"
        "webm" -> "video/webm"
        "mp3" -> "audio/mpeg"
        "wav" -> "audio/wav"
        "pdf" -> "application/pdf"
        "txt", "log" -> "text/plain"
        "csv" -> "text/csv"
        "jpg", "jpeg" -> "image/jpeg"
        "png" -> "image/png"
        "zip" -> "application/zip"
        else -> if (picture) "image/*" else "application/octet-stream"
    }

internal suspend fun openAttachment(context: android.content.Context, model: ConversationModel, message: ChatMessage, file: ChatReplyFile) {
    val dir = java.io.File(context.cacheDir, "reply-files")
    val fetched = model.fetchReplyFile(file, message, dir)
    if (fetched != null) view(context, fetched, file.picture) // else its card says why
}
internal fun view(context: android.content.Context, file: java.io.File, picture: Boolean) {
    fun failure(text: String) = android.widget.Toast.makeText(context, text, android.widget.Toast.LENGTH_SHORT).show()
    try { context.startActivity(replyViewer(context, file, picture)) }
    catch (_: android.content.ActivityNotFoundException) { failure(phoneText("No app can open this file.")) }
    catch (_: IllegalArgumentException) { failure(phoneText("Couldn’t open this file.")) }
    catch (_: SecurityException) { failure(phoneText("Couldn’t open this file.")) }
}

/** A coding session over what points to it: the whole screen, with a way back. */
@Composable
internal fun LinkedSession(session: ConversationModel?, cards: CardsModel, onBack: () -> Unit) {
    if (session != null) androidx.compose.ui.window.Dialog(onDismissRequest = onBack,
        properties = androidx.compose.ui.window.DialogProperties(usePlatformDefaultWidth = false, dismissOnClickOutside = false)) {
        ZoomsFiles { ConversationScreen(session, cards, onBack = onBack) }
    }
}

/** The panels of the session on the screen, each by its key: the iPad's, with Ctrl and Shift. */
@Composable
private fun SessionKeys(session: SessionRow, model: ConversationModel, act: (CodeAction) -> Unit) {
    val features = model.engine.code.controls.collectAsState().value.features
    fun page(to: CodePage, letter: Char, offered: Boolean = true) = PhoneKey(phoneText(to.title), android.view.KeyEvent.KEYCODE_A + (letter - 'a'), PhoneKeys.CTRL_SHIFT, if (offered) ({ model.page = to }) else null)
    Shortcuts(phoneText("Panels"), listOf(
        page(CodePage.Overview, 'o', !session.chat), page(CodePage.Files, 'f'),
        PhoneKey(phoneText("Changes"), android.view.KeyEvent.KEYCODE_D, PhoneKeys.CTRL_SHIFT, if (session.chat) null else ({ act(CodeAction.Changes) })),
        page(CodePage.Tasks, 'b', !session.chat), page(CodePage.Terminal, 't', model.terminalOffered), page(CodePage.Browser, 'w', features.isNotEmpty()),
        page(CodePage.Simulator, 's', !session.chat && "simulator" in features), page(CodePage.Options, 'c', features.isNotEmpty()),
        page(CodePage.Plugins, 'p', "plugins" in features), page(CodePage.Connectors, 'k', "plugins" in features)))
}
