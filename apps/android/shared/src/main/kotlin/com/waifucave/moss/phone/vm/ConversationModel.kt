package com.waifucave.moss.phone.vm

import com.waifucave.moss.phone.ui.PhoneWords
import com.waifucave.moss.phone.ui.phoneText
import com.waifucave.moss.phone.ui.told

import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.client.LevelNotOffered
import com.waifucave.moss.phone.client.MessageBoxNotOffered
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.openui.ReplyBlocks
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.util.UUID

private const val NOT_WAITING = "That message isn't waiting any more."

/** Said when a press of a reply's interface did not go. */
const val PRESS_FAILED = "Your choice wasn't sent."
/** The most one message carries of pictures, and of one file where the environment doesn't say (the engine's own bounds). */
internal const val PICTURES_MOST = 20
private const val FILES_MOST = 10
private const val FILE_MOST = 50L * 1024 * 1024

/** The cards of a bot's chat, errors and warnings alike: any message after one, the bot's or the person's, takes it away, and of each kind only the newest stands. */
internal fun settled(all: List<ChatMessage>): List<ChatMessage> {
    if (all.none { it.isCard }) return all
    val said = all.indexOfLast { it.role == MessageRole.user || it.role == MessageRole.bot }
    return all.filterIndexed { i, m -> !m.isCard || i > said && all.subList(i + 1, all.size).none { it.isCard && it.warning == m.warning } }
}

/** One conversation: a bot's single one, or a coding session's. A turn shows as ONE plain status line, never its tool calls. */
class ConversationModel(
    val source: Source,
    private val client: EngineClient,
    private val makeID: () -> String = { UUID.randomUUID().toString() },
    private val autoSend: String? = null,
    private val hostID: String = "default",
    private val draftStore: HostDraftStore? = null,
) {
    sealed class Source {
        data class OfBot(val bot: Bot) : Source()
        data class OfSession(val session: SessionRow) : Source()
    }

    /** The computer it uses now (`AroundScreen`). */
    internal val computer = ComputerInUse(when (source) { is Source.OfBot -> ScreenWorker.OfBot(source.bot.id); is Source.OfSession -> ScreenWorker.OfSession(source.session.id) }, client, changes = { movedRevision++ })

    /** What the library says of the files in this conversation. */
    val keptFiles = KeptFiles(client)

    var currentSession by mutableStateOf((source as? Source.OfSession)?.session)
        private set
    private var kept by mutableStateOf<List<ChatMessage>>(emptyList())
    /** What the conversation shows: a message that waits stands over the box, not in it. */
    val messages: List<ChatMessage> by derivedStateOf {
        val above = box?.waiting.orEmpty().map { "$sessionID#${it.seq}" }.toSet()
        // A bot's chat leaves out what only the bot is told; an agent it started is there as its session's block, and of a message that was
        // taken back its outline.
        val bot = source is Source.OfBot
        val shown = kept.filter { m -> m.id !in above && !(bot && m.forBot) && (bot || !m.takenBack) }
        if (bot) settled(shown) else QuietLines.fold(shown, ownSession)
    }
    /** A coding session of the person's, none that a bot or another agent began. */
    private val ownSession: Boolean get() = (source as? Source.OfSession)?.session?.kind == "coding"
    /** The newest message but for background tasks that ended after it: what a turn that failed can be tried again from. */
    val newest: ChatMessage? get() = messages.lastOrNull { it.quiet !is QuietLine.Tasks }
    /** The provider is asked again for the running turn; never read from a page. The open conversation ends it ([retryOver]) when nothing more is heard. */
    var retry by mutableStateOf<TurnRetry?>(null)
        private set
    fun retryOver(of: TurnRetry) { if (retry === of) retry = null }
    /** When the running turn began, by the environment's clock; `null`: that isn't among what is held. */
    val turnBegan: Long? by derivedStateOf { kept.lastOrNull { it.quiet == QuietLine.Began }?.at }
    /** The turn's own line ("Alpha is thinking"), as the computer says it. */
    // Only live insertions count. Loading history or reconnecting must not announce an old answer.
    /** The bot's record was told again: its character may be another, or gone. */
    var characterRevision by mutableStateOf(0L)
        private set
    var answerRevision by mutableStateOf(0L)
        private set
    var sentRevision by mutableStateOf(0L)
        private set
    var turnLine by mutableStateOf<String?>(null)
        private set
    /** What the bot is doing, as the engine says it, until the turn ends: the words of its thinking bubble, and when they change. */
    private val thinking = ThinkingLine()
    private var thinkingWords by mutableStateOf<String?>(null)
    /** When the bubble's words are looked at again ([uptime]); the open conversation does it. */
    var thinkAt by mutableStateOf<Long?>(null)
        private set
    /** A step of this turn was heard: whatever comes now comes while the person is here. */
    private var heard = false
    /** Nothing of a turn was heard yet since the conversation opened: a bot at work says "Thinking". */
    private var heardAny by mutableStateOf(false)
    /** The words of the bot's thinking bubble now; `null`: there is none (it answered, or its last message only just came). A coding session has none. */
    val stepLine: String? get() = if (source !is Source.OfBot) null else if (heardAny) thinkingWords else phoneText("Thinking")
    /** Counts what comes and goes here while the person is in the conversation: the bubbles make room for it. */
    var movedRevision by mutableStateOf(0L)
        private set
    /** What is new to the person in this coding session; a bot's conversation has none, nor has an archived session. */
    val fresh: SessionFresh? = (source as? Source.OfSession)?.session?.takeIf { it.archived != true }?.let { s -> SessionFresh(s.seen) { client.markSeen(s.id, it) } }
    /** A bot's echo can come before or after send returns. It only controls the bubble animation. */
    private var awaitingEcho = 0
    private var sending by mutableStateOf(false)
    // History may contain unfinished calls. Only IDs observed live in this turn can animate.
    internal var runningActions by mutableStateOf<Set<String>>(emptySet())
        private set
    /** The app's link (its root's): while the link comes back, the conversation stays as it was with a quiet line under it. */
    var link: LinkKeeper? = null
    /** The link is coming back: the screen shows "Reconnecting…" in a fixed place under its top. */
    val reconnecting: Boolean get() = link?.reconnecting == true
    /** The turn's line, or "Reconnecting…" while the link comes back (the conversation draws the two apart). */
    val statusLine: String? get() = turnLine ?: if (link?.reconnecting == true) RECONNECTING_TEXT else null
    var hasEarlier by mutableStateOf(false)
        private set
    var errorText by mutableStateOf<String?>(null)
        private set
    /** A message that did not go: its words stay in the composer, and Retry sends it again under the same id (never twice). */
    private data class Outgoing(val session: String, val text: String, val images: List<String>, val files: List<String>,
                                val reply: String?, val on: HeldBubble?)
    private data class Failed(val message: Outgoing, val id: String, val waits: Boolean)
    private var failed by mutableStateOf<Failed?>(null)
    private fun markOfMessage(it: Outgoing) = markOf(listOf(it.session, it.text, it.images.joinToString("\u0002"), it.files.joinToString("\u0002")).joinToString("\u0001"))
    /** The try that [now] is another try of, if it is one: it goes under that try's id, and answers what that answered. */
    private fun failedFor(now: Outgoing): Failed? = failed?.takeIf { it.message == now }
        ?: carried?.takeIf { it.mark == markOfMessage(now) && (answering == null || now.reply == it.reply) }
            ?.let { Failed(now.copy(reply = it.reply, on = it.piece?.let { piece -> HeldBubble(piece, it.pieceWords) }), it.id, it.waits) }
    val failedSend: Pair<String, String>? get() = (if (anew == null && question == null) failedFor(outgoing()) else null)?.let { it.message.text to it.id }
    private var failedTurn by mutableStateOf<Long?>(null)
    private var retriedThrough = -1L
    var retryingTurn by mutableStateOf(false)
        private set
    var retryNotice by mutableStateOf<String?>(null)
        private set
    val canRetryTurn: Boolean get() {
        val row = currentSession ?: return false
        return row.kind == "coding" && row.sideOf == null && row.bot == null && row.archived != true &&
            row.status == SessionStatus.idle && canPress && !reconnecting && failedSend == null && !sending &&
            box?.waiting.isNullOrEmpty() && newest?.shortenChat != true && failedTurn != null && !retryingTurn && client.code.controls.value.features.isNotEmpty()
    }

    /** The environment identifies the original input. Never replay a phone draft or any attachments. */
    suspend fun retryTurn() {
        val at = failedTurn ?: return
        if (!canRetryTurn) return
        retryingTurn = true
        retryNotice = null
        try {
            val seq = client.code.resend(sessionID)
            retriedThrough = maxOf(at, seq)
            if (failedTurn == at) failedTurn = null
        } catch (e: CancellationException) { throw e }
        catch (_: Exception) {
            if (failedTurn == at) retryNotice = "The environment couldn’t retry this turn. Check the conversation before sending again."
        } finally { retryingTurn = false }
    }
    private val draftSessionID: String = when (source) {
        is Source.OfBot -> source.bot.mainSession
        is Source.OfSession -> source.session.id
    }
    /** The message the next one answers (its [ChatMessage.id]), in a bot's conversation. */
    var answering by mutableStateOf<String?>(null)
    /** And the bubble of it that was held. */
    var answeringOn by mutableStateOf<HeldBubble?>(null)
        private set
    /** The environment keeps reactions to this message and what answers it. Without that neither is offered: a reply is a message with the words it answers. */
    fun keepsReplies(id: String): Boolean = source is Source.OfBot && kept.lastOrNull { it.id == id }?.message != null
    private val read by derivedStateOf { com.waifucave.moss.phone.ui.readQuestions(messages) }
    /** The thread of replies that is open, by its first message, and what of it isn't loaded here. [answering]: the message that is answered in it; none: its last. */
    var openThread by mutableStateOf<String?>(null)
        private set
    private var elsewhere by mutableStateOf<List<ChatMessage>>(emptyList())
    /** It was asked to close: its messages go back to their places first ([threadGone]). */
    var threadCloses by mutableStateOf(false)
        private set
    /** Opens the thread a message is in; [answer]: to write a reply to that message, or to the one bubble [on] of it. */
    suspend fun openThread(id: String, answer: Boolean = false, on: HeldBubble? = null) {
        threadCloses = false
        val root = read.root(id)
        openThread = root; elsewhere = emptyList()
        answering = if (answer) id else null; answeringOn = on.takeIf { answer }
        wholeThread(id)?.let { if (openThread == root) elsewhere = it }
    }
    fun closeThread() { if (openThread != null) threadCloses = true; answering = null; answeringOn = null }
    fun threadGone() { openThread = null; elsewhere = emptyList(); threadCloses = false; answering = null; answeringOn = null }
    /** The newest message is the bot's and stands beside the open thread: the chat goes on. */
    val saidBeside: Boolean get() {
        val root = openThread ?: return false
        val last = messages.lastOrNull()?.takeIf { it.role != MessageRole.user } ?: return false
        return read.root(last.id) != root
    }
    /** The open thread's messages, in order, and what was picked in its questions. */
    class OpenThread(val messages: List<ChatMessage>, val given: Map<String, List<QuestionAnswer>>)
    val thread: OpenThread by derivedStateOf {
        val root = openThread ?: return@derivedStateOf OpenThread(emptyList(), emptyMap())
        val here = read.messages.filter { read.root(it.id) == root }
        val known = here.map { it.id }.toSet()
        val more = elsewhere.filter { it.id !in known }
        OpenThread(if (more.isEmpty()) here else com.waifucave.moss.phone.ui.PhotoRows.joined((more + here).sortedBy { it.at }), read.given)
    }
    /** Which bubbles of the thread's messages are answered in it, by the messages' ids: the one that is being answered alone, else each one a reply names. */
    val answered: Map<String, Set<String>> by derivedStateOf {
        val messages = thread.messages; val to = answering; val on = answeringOn
        val all = if (to != null && on != null) listOf(to to on.piece) else messages.filter { !it.takenBack }.mapNotNull { m -> m.replyTo?.let { a -> m.repliedOn?.let { a to it.piece } } }
        val out = HashMap<String, Set<String>>()
        for ((message, piece) in all) {
            // The files sent with it stand beside it, as a row of their own.
            val named = messages.firstOrNull { it.id == message }?.message
            for (m in messages) if (m.id == message || named != null && m.message == named) out[m.id] = out[m.id].orEmpty() + piece
        }
        out
    }
    var quote by mutableStateOf(draftStore?.quote(hostID, draftSessionID))
        private set
    fun replyTo(message: ChatMessage?) {
        quote = message?.let { MessageQuote.excerpt(it.text) }?.takeIf { it.isNotBlank() }
        draftStore?.setQuote(quote, hostID, draftSessionID)
    }

    /** What was on its way when the app was ended: its id and what it answered. Its words are the ones in the box. */
    private var carried by mutableStateOf(draftStore?.sending(hostID, draftSessionID))
    private var _draft by mutableStateOf(draftStore?.draft(hostID, draftSessionID) ?: "")
    var draft: String
        get() = _draft
        set(value) {
            _draft = value
            draftStore?.setDraft(value, hostID, draftSessionID)
        }
    /** What the composer's picker may offer here; `null` until read. */
    var offers by mutableStateOf<ComposerOffers?>(null)
        private set
    /** The question waiting in this conversation: the composer's place is taken by it. */
    var question by mutableStateOf<AskQuestion?>(null)
        private set
    private var _staged by mutableStateOf<List<StagedImage>>(emptyList())
    var staged: List<StagedImage>
        get() = _staged
        private set(value) { _staged = value; keepAttached() }
    private var _stagedFiles by mutableStateOf<List<StagedFile>>(emptyList())
    var stagedFiles: List<StagedFile>
        get() = _stagedFiles
        private set(value) { _stagedFiles = value; keepAttached() }
    var isInterrupting by mutableStateOf(false)
        private set
    /** The tab this conversation drives on the computer, if the computer offers watching and there is one: the Browser button shows only then. */
    var browserTab by mutableStateOf<ViewableTab?>(null)
        private set
    private var turnRunning = false
    /** A chat: no work is done in a folder of the person's. */
    val isChat: Boolean get() = (source as? Source.OfSession)?.session?.chat == true
    /** The coding session's own approval level as the computer last said it (an id of [PermissionLevel]); `null`: it follows its computer's. */
    var level by mutableStateOf((source as? Source.OfSession)?.session?.level?.takeIf { PermissionLevel.of(it) != null })
        private set
    /** The computer that runs the session: with no level given, the session follows that computer's level. */
    var computerName by mutableStateOf((source as? Source.OfSession)?.session?.computer)
        private set
    /** What the last approval-level change said: it applies when the running turn ends, or why it could not be made. Cleared by the next. */
    var permissionNote by mutableStateOf<String?>(null)
        private set
    /** What a change of model or effort made during a turn says: when it takes effect. Cleared by the next one. */
    var changeNote by mutableStateOf<String?>(null)
        private set
    /** The bot or conversation was deleted on the computer while open here: nothing more can be sent. */
    var gone by mutableStateOf(false)
        private set
    /** A read failed while the link was down: the conversation is read again when it is back. */
    private var readAgain = false

    internal var sessionID: String = when (source) {
        is Source.OfBot -> source.bot.mainSession
        is Source.OfSession -> source.session.id
    }
        private set
    private val listener = Listener()

    val kind: ConversationKind get() = if (source is Source.OfBot) ConversationKind.bot else ConversationKind.codingSession
    val title: String get() = when (source) {
        is Source.OfBot -> source.bot.name
        is Source.OfSession -> source.session.title ?: if (source.session.chat) source.session.untitled else "Session"
    }
    val isRunning: Boolean get() = turnLine != null
    val attached: Boolean get() = staged.isNotEmpty() || stagedFiles.isNotEmpty()
    val canSend: Boolean get() = !gone && !sending && adding == 0 &&
        (draft.isNotBlank() || (attached && quote == null && anew == null))

    /** What this conversation keeps of its replies' interfaces (the verdict on each block, what was typed in it); in memory only. */
    val blocks = ReplyBlocks()
    /** A press of a reply's interface is on its way to the engine: no second one starts. */
    var pressInFlight by mutableStateOf(false)
        private set
    /** A reply's interface may send a press now: the turn is not running, no question waits and no press is on its way. */
    val canPress: Boolean get() = !isRunning && question == null && !pressInFlight && !gone
    var shortenedAfter by mutableStateOf<String?>(null)
        private set
    suspend fun shortenChat(after: String) {
        val last = newest ?: return
        if (!canPress || shortenedAfter == after || last.id != after || !last.shortenChat) return
        pressInFlight = true
        try {
            client.act(sessionID, BoxAct.Compact)
            shortenedAfter = after
            errorText = null
            readBox()
        } catch (e: CancellationException) { throw e } catch (_: Exception) {
            errorText = phoneText("MOSS couldn't shorten this chat. Send a shorter message or use a new chat.")
        } finally { pressInFlight = false }
    }
    val placeholder: String get() = when (source) {
        is Source.OfBot -> if (openThread != null) "Reply" else "Message ${source.bot.name}"
        is Source.OfSession -> if (source.session.chat) "Reply" else "Message"
    }

    private suspend fun page(before: Long?, from: Long? = null, back: Long? = null): com.waifucave.moss.phone.client.MessagePage = when (source) {
        is Source.OfBot -> if (from == null && back == null) client.conversation(source.bot.id, before, 60) else client.conversation(source.bot.id, before, 60, from, back)
        is Source.OfSession -> if (from == null && back == null) client.history(source.session.id, before, 60) else client.history(source.session.id, before, 60, from, back)
    }

    /** Where what is shown begins in the log, and up to where nothing of it is missing; `null` where the client doesn't say. */
    private var low: Long? = null
    private var whole: Long? = null
    /** Something may be missing after [whole]: it stands still until a page was read. */
    private var behind = false
    /** The log was set back at this place, or before it: what is shown from there on is read again. */
    private var setBack: Long? = null

    /**
     * The newest page and what is shown before it. Within its stretch the page is right: what was changed, taken back or deleted there is so here as
     * well. What lies before it stays, but only where the page reaches it ([back]): never two pieces with something missing between them (where too much was
     * missed the page stands alone, and "Show earlier messages" goes on from it), and nothing
     * of a log that is no longer that long. [coming]: the bubbles of an answer being written stay after it.
     */
    private fun join(p: com.waifucave.moss.phone.client.MessagePage, back: Long?, coming: Boolean) {
        val from = p.low
        val to = p.high
        val first = p.messages.firstOrNull()?.id
        val before: List<ChatMessage> = when {
            p.session != sessionID || !p.hasMore -> emptyList()
            from != null && to != null -> if (back != null && from <= back + 1 && to >= back) {
                // (A reasoning row names no place: it stays with the ones around it.)
                val read = p.messages.mapTo(HashSet()) { it.id }
                kept.takeWhile { m -> !m.coming && seqOf(m.id).let { it == null || it < from } }.filter { it.id !in read }
            } else emptyList()
            else -> kept.take(kept.indexOfFirst { it.id == first }.coerceAtLeast(0))
        }
        sessionID = p.session
        failedTurn = p.failedTurn?.takeIf { it > retriedThrough }
        retryNotice = null
        kept = ChatMessage.named(foldQuestions(before + if (coming) withComing(p.messages) else p.messages))
        if (before.isEmpty()) { hasEarlier = p.hasMore; low = from }
        whole = to
        behind = false
    }

    var firstRead by mutableStateOf(false)
        private set
    val initialLoadFailed get() = kept.isEmpty() && errorText == UNREACHABLE_TEXT

    /** Reads the newest page. What is heard while it is on its way waits its turn, so the page never takes its place. */
    suspend fun load() { turn.withLock { read() }; fill() }

    /**
     * A coding session that has worked long shows its newest calls and reasoning first; the messages before them come in above, as far as 300 calls
     * back. (A bot's page holds a message, or the conversation has none.)
     */
    private suspend fun fill() {
        repeat(2) { if (source is Source.OfSession && hasEarlier && kept.none { it.role == MessageRole.user || it.role == MessageRole.agent }) loadEarlier() }
    }

    private suspend fun read() {
        try {
            val back = whole
            join(page(null, back = back), back, coming = false)
            firstRead = true
            readAgain = false
            if (errorText == UNREACHABLE_TEXT) errorText = null
            val s = source
            if (s is Source.OfBot) runCatching { client.markRead(s.bot.id) }
        } catch (e: CancellationException) { throw e } catch (e: Exception) {
            // What it already shows stays, with no error under it: it is read again when the link is back.
            readAgain = true
            if (kept.isEmpty()) errorText = UNREACHABLE_TEXT else behind = true
        }
    }

    /**
     * Reads the newest page again and joins it to what is shown ([join]). Until it arrives (or when it fails) what is shown
     * stays: the conversation is never blank. Events heard meanwhile are applied after it, in order.
     */
    suspend fun reread() {
        val back = setBack?.let { minOf(whole ?: it, it - 1) } ?: whole
        try {
            join(page(null, back = back), back, coming = true)
            firstRead = true
            readAgain = false
            if (errorText == UNREACHABLE_TEXT) errorText = null
            setBack = null
            fill()
        } catch (e: CancellationException) { throw e } catch (e: Exception) {
            // Kept as it is: something is missing in it until it is read again, at the latest when the link is back.
            behind = true
            readAgain = true
        }
    }

    /** `arriving` is said right before the page goes in above what is shown: the screen keeps the reader where they are. */
    suspend fun loadEarlier(arriving: () -> Unit = {}) {
        if (!hasEarlier || readingEarlier) return
        readingEarlier = true
        try {
            while (hasEarlier) {
                val from = low
                // (With nothing shown the place alone says where to go on.)
                val p = page(kept.firstOrNull()?.at ?: Long.MAX_VALUE, from)
                // Read again meanwhile, it begins elsewhere now.
                if (low != from) continue
                arriving()
                val known = kept.mapTo(HashSet()) { it.id }
                val earlier = p.messages.filter { it.id !in known }
                kept = ChatMessage.named(foldQuestions(earlier + kept))
                hasEarlier = p.hasMore
                p.low?.let { low = it }
                if (earlier.any { !(source is Source.OfBot && it.forBot) && it.quiet != QuietLine.Began } || low == from) break
            }
        } catch (e: CancellationException) { throw e } catch (e: Exception) { errorText = UNREACHABLE_TEXT } finally { readingEarlier = false }
    }
    private var readingEarlier = false

    private var fileHistory by mutableStateOf<List<ChatMessage>>(emptyList())
    val fileMessages: List<ChatMessage>
        get() = (kept.asReversed() + fileHistory).filter { it.role in setOf(MessageRole.bot, MessageRole.agent) && it.files.isNotEmpty() }
            .distinctBy { it.id }.sortedByDescending { it.at }

    /** Read attachment-bearing history separately, leaving chat pagination and read receipts untouched. */
    suspend fun loadFiles() {
        val bot = (source as? Source.OfBot)?.bot ?: return
        val found = mutableListOf<ChatMessage>()
        var cursor: Long? = null
        do {
            kotlinx.coroutines.yield()
            val (items, next) = client.searchPage(bot.id, cursor)
            found += items.asReversed().filter { it.role in setOf(MessageRole.bot, MessageRole.agent) && it.files.isNotEmpty() }
            if (next == null || next >= (cursor ?: Long.MAX_VALUE)) break
            cursor = next
        } while (!gone)
        fileHistory = found
    }

    /**
     * Fetches a file of a message, to open it: one a reply listed (by the message's own seq and the entry's `n`), or one the person attached (by its
     * id in the library); the computer checks it again. One the library keeps is got once. `null` when it isn't here: its card says why.
     */
    suspend fun fetchReplyFile(file: ChatReplyFile, inMessage: ChatMessage, dir: java.io.File): java.io.File? {
        fun plain(f: ChatReplyFile) = f.copy(title = null, caption = null, of = null)
        if (gone || inMessage.files.none { it.of == file.of && plain(it) == plain(file) } || (file.state !in setOf("ok", "unchecked", "attached") && file.file == null)) return null
        // The event that lists it, which has none of what the row it is drawn in says of it (`PhotoRows`).
        val id = file.of ?: inMessage.id
        fun lists(m: ChatMessage) = m.id == id && m.files.any { plain(it) == plain(file) }
        if (kept.none(::lists) && fileHistory.none(::lists)) return null
        val seq = id.substringAfterLast('#', "").toLongOrNull() ?: return null
        if (seq < 0 || id != "$sessionID#$seq" || file.n !in 1..20) return null
        keptFiles.fetched = com.waifucave.moss.phone.client.FetchedFiles(java.io.File(dir, "kept"))
        val at = if (file.state == "attached") FileAt.Attached(sessionID, seq, file.file ?: return null) else FileAt.Reply(sessionID, seq, file.n)
        return keptFiles.fetch(KeptFiles.key(file, inMessage), file.file != null, file.name, at)
    }

    /**
     * An owner (the tab bar) reads this conversation once and hands it the events: the screen showing it neither reads it again
     * nor stops it, and leaving the screen does not close its reply blocks. Set before the first [prepare].
     */
    var ownerDriven = false
    private var prepared = false

    /** The first reading of an owner-driven conversation: its first page, the composer's offers and the tab. Once. */
    suspend fun prepare() {
        if (prepared) return
        prepared = true
        readFirst()
    }

    suspend fun reopen() {
        load()
        loadComposer()
        computer.list()
        refreshBrowser()
    }

    private suspend fun readFirst() {
        reopen()
        autoSend?.let { draft = it; send() }
    }

    suspend fun run() {
        if (ownerDriven) return
        try {
            coroutineScope {
                launch { while (true) { val wait = showDue(); if (wait == null) nudge.receive() else withTimeoutOrNull(wait) { nudge.receive() } } }
                listener.run(client, ::readFirst) { hears(it) }
            }
        } finally {
            // Whoever leaves finds everything that came when the conversation is opened again.
            withContext(NonCancellable) { turn.withLock { flush() } }
        }
    }

    /** The person looks at the end of this conversation: only then a bubble waits for the one before it ([BubblePace]). */
    var watched = false
        set(v) { field = v; if (!v) nudge.trySend(Unit) }
    private val pace = BubblePace<EngineEvent>()
    private val nudge = Channel<Unit>(Channel.CONFLATED)
    /** One event is applied after the other, whoever applies it. */
    private val turn = Mutex()
    private var hurry = false
    /** The answer as far as it was heard: some of it may still wait. */
    private var ahead = ""

    /** Shows at once what still waits: the person writes. */
    private fun showAll() { hurry = true; nudge.trySend(Unit) }
    private suspend fun flush() { hurry = false; for (e in pace.all()) apply(e) }
    /** Shows what is due; returned: how long until the next. */
    private suspend fun showDue(): Long? = turn.withLock {
        if (hurry || !watched) { flush(); return@withLock null }
        var wait = pace.wait(uptime())
        while (wait == 0L) { apply(pace.take(uptime())); wait = pace.wait(uptime()) }
        wait
    }

    /** What the engine says, shown when its turn comes. What follows a bubble that waits stays after it. */
    internal suspend fun hears(event: EngineEvent) = turn.withLock {
        val now = uptime()
        when {
            event is EngineEvent.ReplyBubble && event.subject == sessionID -> {
                // The first thing heard of a turn that ran already stands at once.
                val begins = !event.first || heard || !pace.isEmpty
                ahead = if (event.first) event.text else ahead + event.text
                if (!watched || !begins) { flush(); apply(event); return@withLock }
                BubblePace.parts(event.text, ::bubbles).forEachIndexed { i, part ->
                    pace.come(EngineEvent.ReplyBubble(sessionID, part, event.first && i == 0, event.answers), part.length, now)
                }
            }
            event is EngineEvent.Message && event.subject == sessionID && source is Source.OfBot -> {
                val m = event.message
                val begun = ahead.trim()
                ahead = ""
                if (!watched || m.role == MessageRole.user || kept.any { it.id == m.id }) { flush(); apply(event); return@withLock }
                if (m.role != MessageRole.bot || m.text.isEmpty() || !(heard || !pace.isEmpty) || !m.text.startsWith(begun)) pace.come(event, m.text.length, now)
                else {
                    val rest = m.text.drop(begun.length).trimStart()
                    val parts = BubblePace.parts(rest, ::bubbles)
                    parts.dropLast(1).forEachIndexed { i, part -> pace.come(EngineEvent.ReplyBubble(sessionID, part, begun.isEmpty() && i == 0, m.replyTo?.let { ReplyLink(it, m.thread ?: it, m.replied) }), part.length, now) }
                    pace.come(event, if (rest.isEmpty()) 0 else parts.last().length, now)
                }
            }
            !pace.isEmpty && (event is EngineEvent.StatusLine && event.subject == sessionID || event is EngineEvent.TurnStep && event.subject == sessionID ||
                event is EngineEvent.Delivered && event.subject == sessionID || event is EngineEvent.Corrected && event.subject == sessionID || event is EngineEvent.Reacted && event.subject == sessionID || event is EngineEvent.QuestionChanged && event.subject == sessionID) -> pace.come(event, 0, now)
            else -> { if (event is EngineEvent.EventsMissed) flush(); apply(event); return@withLock }
        }
        nudge.trySend(Unit)
        Unit
    }
    private fun bubbles(text: String): Int = com.waifucave.moss.phone.ui.bubblesOf(ChatMessage("", MessageRole.bot, text, 0))

    suspend fun apply(event: EngineEvent) {
        when (event) {
            is EngineEvent.Message -> if (event.subject == sessionID) {
                val m = event.message
                if (m.role == MessageRole.user) waits(m)
                val held = kept.firstOrNull { it.id == m.id }
                val newer = m.thinking
                val place = EarlierShown.seqOfMessage(m.id)?.takeIf { !EarlierShown.isShown(it) }
                when {
                    // A reasoning block's row, heard again (its title changed, or it closed): updated where it is.
                    m.role == MessageRole.thinking && newer != null && held != null ->
                        kept = kept.map { if (it.id == m.id) it.copy(thinking = it.thinking?.merged(newer) ?: newer) else it }
                    // Another record at a place this conversation holds: the computer's log was set back there (what it held was set
                    // aside for the computer running it). The page is read again; what is shown stays until then.
                    held != null -> if (held.at != m.at || held.device != m.device) { setBack = listOfNotNull(setBack, place).minOrNull(); reread() }
                    // A record the computer shows as set aside, which this conversation never read: its page is read again, back over all that is
                    // shown, for the place in the log it was set aside from isn't said.
                    EarlierShown.isShown(EarlierShown.seqOfMessage(m.id)) -> { setBack = low ?: setBack; reread() }
                    else -> {
                        whole?.let { if (place != null && place > it && !behind) whole = place }
                        if (m.role == MessageRole.user || m.role == MessageRole.agent) {
                            failedTurn = null
                            retryNotice = null
                        }
                        hear(m)
                        if (isRunning) m.action?.let {
                            runningActions = if (it.failed == null) runningActions + it.callId else runningActions - it.callId
                        }
                        if (m.role == MessageRole.bot || m.role == MessageRole.agent) answerRevision++
                        if (m.role == MessageRole.user) sentRevision++
                    }
                }
                if (m.role == MessageRole.user) refreshBox()
            }
            is EngineEvent.ScreenWorkChanged -> computer.changed(event.worker, event.computer, event.now)
            is EngineEvent.Retrying -> if (event.subject == sessionID && ownSession) retry = event.retry?.takeIf { isRunning }
            is EngineEvent.BotRecordChanged -> if ((source as? Source.OfBot)?.bot?.id == event.bot) characterRevision++
            is EngineEvent.EventsMissed -> {
                runningActions = emptySet()
                retry = null
                characterRevision++
                recover(missed = true)
            }
            // Back after a failed read: read now what was missed. (Away, whether a request is still tried again isn't known: the next one says.)
            is EngineEvent.Connection -> if (event.state != ConnectionState.Connected) retry = null else { characterRevision++; recover(missed = false) }
            is EngineEvent.Delivered -> if (event.subject == sessionID) {
                // Taken back in a bot's conversation, its place stays, and the files sent with it go.
                kept = if (event.mark == Delivery.TakenBack) kept.mapNotNull { if (it.id != event.id) it else if (it.message == null || it.withMessage) null else it.tookBack() } else kept.map { if (it.id == event.id) it.copy(delivery = event.mark) else it }
                // "Seen" can come well after its message: what stands over it makes room as it does for a new one.
                if (source is Source.OfBot && event.mark != Delivery.TakenBack) movedRevision++
                if (event.mark != Delivery.Queued) box = box?.let { b -> b.copy(waiting = b.waiting.filter { it.seq != seqOf(event.id) }) }
                refreshBox()
            }
            is EngineEvent.Corrected -> if (event.subject == sessionID) kept = kept.map { if (it.id == event.id) it.corrected(event.text) else it }
            is EngineEvent.Reacted -> if (event.subject == sessionID) kept = kept.map { if (it.id == event.id) it.reacted(event.mine, event.piece, event.emoji) else it }
            is EngineEvent.StatusLine -> if (event.subject == sessionID) {
                if (event.completed != null || event.line != null) {
                    failedTurn = event.completed?.takeIf { event.failed && it > retriedThrough }
                    retryNotice = null
                }
                if (event.line == null || turnLine == null) runningActions = emptySet()
                if (event.line == null) { think { step(null, it) }; heard = false; comingEnded = true }
                else if (!heard) { heard = true; think { step(phoneText("Thinking"), it) } }
                turnLine = event.line
                if (event.line == null) retry = null
                // A turn starting or ending is when a tab opens or closes: every other status line leaves the tabs alone.
                if ((event.line != null) != turnRunning) {
                    turnRunning = event.line != null
                    nextHint()
                    refreshBox()
                    refreshBrowser()
                }
            }
            is EngineEvent.TurnStep -> if (event.subject == sessionID) {
                heard = true
                think { step(event.text?.let { words -> PhoneWords.told(event.told, words) }, it) }
            }
            is EngineEvent.ReplyBubble -> if (event.subject == sessionID) bubble(event.text, event.first, event.answers)
            // Asked or closed here or on another device: the composer's place shows what is open now.
            is EngineEvent.QuestionChanged -> if (event.subject == sessionID) refreshQuestion()
            // The computer's own answer for this session: the Mac and the phone show the same level and model.
            is EngineEvent.SessionChanged -> if (source is Source.OfSession && event.session.id == sessionID) {
                currentSession = event.session
                fresh?.saw(event.session.seen)
                level = event.session.level?.takeIf { PermissionLevel.of(it) != null }
                computerName = event.session.computer
                val m = event.session.model
                val o = offers
                if (m != null && o != null && m != o.model) offers = o.copy(model = m, efforts = o.models.firstOrNull { it.id == m }?.efforts ?: o.efforts)
            }
            is EngineEvent.BotRemoved -> if (source is Source.OfBot && event.id == source.bot.id) {
                markGone("This bot was deleted on your environment.")
            }
            is EngineEvent.SessionRemoved -> if (event.id == sessionID) {
                markGone(if (source is Source.OfBot) "This bot was deleted on your environment." else "This conversation was deleted on your environment.")
            }
            else -> {}
        }
    }

    private var comings = 0
    private var comingEnded = false
    private fun uptime() = Uptime.now()

    /** Changes the thinking bubble's words, now or when they are due. */
    private fun think(change: ThinkingLine.(Long) -> Long?) {
        if (source !is Source.OfBot) return
        val now = uptime()
        val next = thinking.change(now)
        heardAny = true
        if ((thinking.shown == null) != (thinkingWords == null)) movedRevision++
        thinkingWords = thinking.shown
        thinkAt = next?.let { now + it }
    }
    /** Looks at the thinking bubble's words again once they are due. */
    suspend fun thinkAgain() {
        val at = thinkAt ?: return
        kotlinx.coroutines.delay((at - uptime()).coerceAtLeast(0) + 1)
        think { look(it) }
    }

    /** A message that comes while the person is here: where its first bubbles stand already, it takes their place. */
    private fun hear(message: ChatMessage) {
        var m = message
        val coming = if (m.role == MessageRole.bot && m.text.isNotEmpty()) kept.lastOrNull { it.coming } else null
        if (source is Source.OfBot) {
            if (m.role == MessageRole.user && m.device == null && awaitingEcho > 0) { m = m.copy(sent = true); awaitingEcho-- }
            if (m.role == MessageRole.bot) m = came(m, coming) else { m = m.copy(cameAt = uptime()); movedRevision++ }
        }
        if (coming != null) m = m.copy(row = coming.rowId)
        kept = ChatMessage.named(foldQuestions(if (coming == null) kept + m else kept.map { if (it === coming) m else it }))
        // The answer never waits for the bubble's words.
        if (m.role == MessageRole.bot && isRunning) think { step(null, it) }
    }

    /** The bubbles a message of the bot's gains now: the first of them is the thinking bubble, when there is one. */
    private fun came(m: ChatMessage, before: ChatMessage?): ChatMessage {
        // The answer is complete and says nothing new: what stands stays as it is.
        if (before != null && before.text.trim() == m.text.trim()) return m.copy(cameAt = before.cameAt, stood = before.stood, became = before.became)
        val out = m.copy(cameAt = uptime(), became = stepLine, stood = before?.let { com.waifucave.moss.phone.ui.bubblesOf(it) } ?: 0)
        movedRevision++
        think { said(it) }
        return out
    }

    /** The next whole bubbles of the answer being written: one message that grows, until the answer takes its place. */
    private fun bubble(text: String, first: Boolean, answers: ReplyLink?) {
        // Bubbles of a turn that ended without its answer (it runs again): the new turn's begin anew.
        if (first && comingEnded) kept = kept.filterNot { it.coming }
        comingEnded = false
        val coming = kept.lastOrNull { it.coming }
        kept = when {
            coming != null -> {
                val grown = if (first) coming.copy(text = text).answers(answers) else coming.copy(text = coming.text + text)
                val now = if (first) grown else came(grown, coming)
                kept.map { if (it === coming) now else it }
            }
            first -> {
                val m = ChatMessage("$sessionID#coming${comings++}", MessageRole.bot, text, System.currentTimeMillis(), coming = true).answers(answers)
                // The first thing heard of a turn that ran already: it was there before this phone came, so it stands.
                kept + if (heard) came(m, null) else m
            }
            else -> return
        }
        if (!first || coming == null) answerRevision++
    }

    /** The bubbles of an answer being written are in no page: they stay after it, until the page holds the answer they begin. */
    private fun withComing(page: List<ChatMessage>): List<ChatMessage> {
        val coming = kept.lastOrNull { it.coming } ?: return page
        val i = page.indexOfLast { it.role == MessageRole.bot && it.text.startsWith(coming.text.trim()) && it.at >= coming.at - 600_000 }
        if (i < 0 || page.drop(i + 1).any { it.role == MessageRole.user }) return page + coming
        return page.mapIndexed { n, m -> if (n == i) m.copy(row = coming.rowId) else m }
    }

    private fun markGone(notice: String) {
        gone = true
        turnLine = null
        runningActions = emptySet()
        asks(null)
        failed = null
        carried = null
        errorText = notice
    }

    /** The person reacts to one piece of a message ([ChatMessage.reactions]), or takes that back (`null`). [words]: what the piece says, for the bot. It stands at
     *  once, and goes again when the environment didn't take it. */
    suspend fun react(emoji: String?, id: String, piece: String, words: String) {
        val m = kept.firstOrNull { it.id == id } ?: return
        val was = m.reactions[piece]
        if (m.message == null || was == emoji) return
        fun stands(e: String?) { kept = kept.map { if (it.id == id) it.reacted(true, piece, e) else it } }
        stands(emoji)
        try { client.react(sessionID, m.message, piece, emoji, words) } catch (e: CancellationException) { throw e } catch (e: Exception) {
            if (kept.firstOrNull { it.id == id }?.let { it.reactions[piece] == emoji } == true) stands(was)
            errorText = if (e is MessageBoxNotOffered) "Update MOSS on your environment to react to a message." else "Your reaction wasn't sent."
        }
    }
    /** The whole thread of replies a message is in, oldest first, also what isn't loaded here; `null`: it can't be read now. */
    suspend fun wholeThread(id: String): List<ChatMessage>? {
        val message = kept.firstOrNull { it.id == id }?.message ?: return null
        return try { client.thread(sessionID, message).messages } catch (e: CancellationException) { throw e } catch (_: Exception) { null }
    }

    private fun outgoing(): Outgoing {
        val inThread = thread.messages
        val to = answering ?: inThread.lastOrNull { it.message != null && !it.takenBack }?.id
        val reply = to?.let { at -> (kept + inThread).firstOrNull { it.id == at }?.message }
        return Outgoing(sessionID, MessageQuote.compose(quote, draft.trim()), staged.map { it.path },
            stagedFiles.map { it.path }, reply, answeringOn)
    }

    /**
     * Sends the draft. The field clears only when the send was accepted: a refused prompt stays in it (and so does a picture).
     * [queue]: it waits for the running turn's end, also where the agent would take it now.
     */
    suspend fun send(queue: Boolean = false): Boolean {
        if (!canSend) return false
        val body = draft.trim()
        anew?.let { return sendAnew(body, it) }
        var waits = queue && isRunning && box != null
        // (A first question such as "/compact" was sent as words, though it reads as a command.)
        if (quote == null && failed?.message?.text != body) SlashCommands.meant(body, commands)?.let { (command, rest) ->
            // A command of the agent's own is only ever a message of its own.
            val does = command.does as? SlashCommand.Does.Agent ?: return run(command, rest)
            waits = waits || (does.own && isRunning)
        }
        return deliver(waits)
    }

    private suspend fun deliver(waits: Boolean): Boolean {
        sending = true
        return try { sendDraft(waits) } finally { sending = false }
    }

    private suspend fun sendDraft(waits: Boolean): Boolean {
        showAll()
        val body = draft.trim()
        // What is written while a bot's question waits is its answer. Pictures, files and a quote can't go in one: they are a message.
        val asked = question
        if (source is Source.OfBot && asked != null && staged.isEmpty() && stagedFiles.isEmpty() && quote == null && answering == null && openThread == null) {
            val taken = draft
            // These words leave the field like any others.
            awaitingEcho++
            if (!answerQuestion(asked.callId, runOf(asked).withWords(body))) { awaitingEcho = (awaitingEcho - 1).coerceAtLeast(0); return false }
            sentRevision++
            draft = if (draft == taken) "" else draft.removePrefix(taken)
            return true
        }
        val sent = draft
        val sentQuote = quote
        val to = answering
        val written = outgoing()
        val before = failedFor(written)
        val message = before?.message ?: written
        val id = before?.id ?: makeID()
        // Held before it goes: the app may be ended before the environment answers, and it must not arrive twice.
        carried = null
        draftStore?.setSending(Sending(id, markOfMessage(message), waits, message.reply, message.on?.piece, message.on?.words), hostID, draftSessionID)
        val previousFailure = failedTurn
        val sentImages = staged
        val sentFiles = stagedFiles
        return try {
            if (source is Source.OfBot) awaitingEcho++
            with(message) {
                if (waits) client.sendWaiting(session, text, id, images, files)
                else if (reply != null) client.send(session, text, id, images, files, reply, on)
                else client.send(session, text, id, images, files)
            }
            if (failedTurn == previousFailure) { failedTurn = null; retryNotice = null }
            if (answering == to) { answering = null; answeringOn = null }
            sentRevision++
            if (draft.trim() == body) draft = ""
            // The keyboard stays up, so the next message may already have been begun behind this one: only its words are left.
            else if (draft.startsWith(sent)) draft = draft.removePrefix(sent)
            if (quote == sentQuote) replyTo(null)
            staged = staged.filterNot { image -> sentImages.any { it === image } }
            stagedFiles = stagedFiles.filterNot { file -> sentFiles.any { it === file } }
            dropCopies()
            errorText = null
            failed = null
            draftStore?.setSending(null, hostID, draftSessionID)
            nextHint()
            true
        } catch (e: Exception) {
            awaitingEcho = (awaitingEcho - 1).coerceAtLeast(0)
            if (!gone) {
                failed = Failed(message, id, waits)
                errorText = if (e is EnvironmentRefused && e.words == EnvironmentRefused.ARCHIVED_SESSION) e.words
                    else "Your message wasn't sent. It is still here."
            }
            if (e is CancellationException) throw e
            false
        }
    }

    /** The coding sessions of this environment as they are now: what a bot's block says of the ones it points to. Read while the
     *  conversation points to one (`KeepSessions`). */
    val linkedSessions: SessionsListModel? = if (source is Source.OfBot) SessionsListModel(client) else null

    /**
     * A press of a reply's interface: [text] goes as the person's message, once. It leaves the composer's words and files
     * as they are. Says whether it went; when it didn't, the person is told and may press again.
     */
    suspend fun linkedConversation(id: String): ConversationModel? {
        if (source !is Source.OfBot) return null
        return sessionConversation(id, client, hostID, draftStore)?.also { it.link = link }
    }

    suspend fun openPage(call: String): ConnectorPage = client.openPage(sessionID, call)
    suspend fun pageMessage(call: String, message: String, pressed: Boolean): ConnectorPageReply = client.pageMessage(sessionID, call, message, pressed)
    suspend fun putAway(card: String) = client.putAway(sessionID, card)
    suspend fun sendPress(text: String): Boolean {
        if (gone) return false
        val words = text.trim()
        if (words.isEmpty() || pressInFlight) return false
        pressInFlight = true
        return try {
            client.send(sessionID, words, makeID(), emptyList(), emptyList())
            sentRevision++
            if (errorText == PRESS_FAILED) errorText = null
            true
        } catch (e: CancellationException) { throw e } catch (e: Exception) {
            errorText = PRESS_FAILED
            false
        } finally { pressInFlight = false }
    }

    // The message box (a coding session's)

    /** What the box can do now; `null` in a bot's conversation, and where the environment doesn't say (an older MOSS): nothing is offered then. */
    // A message written anew (a chat's)

    /** The person writes one of their messages anew: what is sent next goes in its place, in another version of the chat. [kept]: what stood in the
     *  box before; it is back there afterwards. */
    class Anew(val seq: Long, val kept: String)
    var anew by mutableStateOf<Anew?>(null)
        private set
    /** The place in the log a version is opened at; the end otherwise. */
    var startsAt by mutableStateOf<Long?>(null)
    /** Until we reach the shared prefix, a later question could look like the one that was edited. */
    val needsVersionPage: Boolean get() {
        val at = startsAt ?: return false
        return firstRead && hasEarlier && (messages.firstNotNullOfOrNull { seqOf(it.id) } ?: Long.MAX_VALUE) > at
    }
    /** The message that stands there, once it is read. */
    val startsAtMessage: String? get() = startsAt?.takeUnless { needsVersionPage }?.let { at ->
        messages.firstOrNull { it.role == MessageRole.user && (seqOf(it.id) ?: -1) >= at }?.id
    }

    /** In a chat at rest: the person's first message after an answer, and the chat's first. */
    fun canWriteAnew(m: ChatMessage): Boolean {
        if (!isChat || sideChat || isRunning || gone || box == null || staged.isNotEmpty() || stagedFiles.isNotEmpty()) return false
        if (m.role != MessageRole.user || m.answersQuestion != null || seqOf(m.id) == null || MessageBox.wordsOf(m.text).isEmpty()) return false
        val i = messages.indexOfFirst { it.id == m.id }
        if (i < 0) return false
        // Where the chat goes on above what is read, nobody knows what stood before the first message here.
        val before = messages.subList(0, i).lastOrNull { it.role == MessageRole.user || it.role == MessageRole.bot || it.role == MessageRole.agent } ?: return !hasEarlier
        return before.role != MessageRole.user
    }
    /** The message of each place that has versions, as far as it is read. */
    fun versions(places: List<ChatVersions.Place>): Map<String, ChatVersions.Place> {
        if (places.isEmpty()) return emptyMap()
        val first = messages.firstNotNullOfOrNull { seqOf(it.id) } ?: return emptyMap()
        val mine = messages.filter { it.role == MessageRole.user }
        return places.filter { !hasEarlier || first < it.at }.mapNotNull { p -> mine.firstOrNull { (seqOf(it.id) ?: -1) >= p.at }?.let { it.id to p } }.toMap()
    }
    fun writeAnew(m: ChatMessage) {
        if (!canWriteAnew(m)) return
        anew = Anew(seqOf(m.id) ?: return, anew?.kept ?: draft)
        replyTo(null)
        draft = MessageBox.wordsOf(m.text)
        errorText = null
    }
    fun leaveAnew() {
        val was = anew ?: return
        anew = null
        draft = was.kept
        errorText = null
    }
    /** The side panel can be left while something is sent, or before it is: its composer keeps the words, what is attached and the result. */
    val hasSideDraft: Boolean get() = sending || failed != null || draft.isNotEmpty() || quote != null || answering != null || staged.isNotEmpty() || stagedFiles.isNotEmpty()
    /** The first question was sent before this conversation had a composer: another try is the same message. */
    fun restoreQuestion(question: SideAskModel.Pending) {
        failed = Failed(Outgoing(sessionID, question.words, emptyList(), emptyList(), null, null), question.id, false)
        putBack(question.words)
    }
    /** Words that didn't go when this version was begun: they are in its box. */
    fun putBack(words: String) { draft = words; errorText = "Your message wasn't sent. It is still here." }
    private var sendingAnew = false
    private suspend fun sendAnew(body: String, at: Anew): Boolean {
        if (isRunning) { errorText = "It can be sent when this turn ends."; return false }
        if (sendingAnew) return false
        sendingAnew = true
        try {
            val id = client.act(sessionID, BoxAct.Anew(at.seq)) ?: throw MessageBoxNotOffered()
            // The version is there: words that didn't go wait in its own box.
            val unsent = try { client.send(id, body, makeID()); null } catch (e: CancellationException) { throw e } catch (_: Exception) { body }
            if (anew === at) leaveAnew()
            opens = BoxPanel.Version(id, null, unsent)
            return true
        } catch (e: CancellationException) { throw e }
        catch (_: MessageBoxNotOffered) { errorText = "Update MOSS on your environment to edit a message from here." }
        catch (_: Exception) { errorText = "It could not be sent. Try again." }
        finally { sendingAnew = false }
        return false
    }

    var box by mutableStateOf<MessageBox?>(null)
        private set
    /** The grey words of the empty box: one of the hints that are true now. */
    var hint by mutableStateOf<BoxHint?>(null)
        private set
    private var hintsSeen = emptyList<BoxHint>()
    /** What a command opens: the composer's sheets, or a panel of the session's. */
    var opens by mutableStateOf<BoxPanel?>(null)
    var page by mutableStateOf<CodePage?>(null)
    /** The session's panels that are open, whichever of them is shown. */
    val panels = OpenPanels()
    /** The plugin's panel that is shown. */
    var pluginPanel by mutableStateOf<PluginPanel?>(null)
    /** What the session's own menu opened: a panel, or an edit of its row. */
    internal var panelAction by mutableStateOf<com.waifucave.moss.phone.ui.CodeAction?>(null)
    var turnInfo by mutableStateOf(TurnInfo())
    var terminal by mutableStateOf<String?>(null)
    private val watch = Mutex()
    /** On a quick return, the preceding pause must finish before joining again. A close is a separate, explicit action. */
    internal suspend fun watchTerminal(tab: String, ready: () -> Unit): Unit = watch.withLock {
        val session = sessionID
        try {
            client.code.joinTerminal(session, tab)
            ready()
            kotlinx.coroutines.awaitCancellation()
        } finally {
            withContext(NonCancellable) {
                try { client.code.pauseTerminal(session, tab) }
                catch (_: Exception) { /* Already closed or disconnected. */ }
            }
        }
    }
    var shells by mutableStateOf(emptyList<String>())
    var requestedPanel by mutableStateOf<PanelRequest?>(null)
    var targetSeq by mutableStateOf<Long?>(null)
    internal val engine get() = client
    suspend fun reloadBox() { box = client.messageBox(sessionID) }
    suspend fun compactNow() { client.act(sessionID, BoxAct.Compact); reloadBox() }
    suspend fun suggestions(): List<String> {
        val place = currentSession?.computer ?: return emptyList()
        val entry = client.settingsList(place).firstOrNull { it.computer == place }?.entries
            ?.firstOrNull { it.id == "plugin:moss/composer.nextMessages" } ?: return emptyList()
        return if ((entry.value as? SettingValue.Bool)?.value == true) client.code.suggestions(sessionID) else emptyList()
    }

    private val sideChat = (source as? Source.OfSession)?.session?.sideOf != null

    // Going on from an answer in a new session

    /** The session's agent, as its own environment knows it: what it can do beside the session is that one's to say. Null until it is read. */
    var agent by mutableStateOf<AgentBackend?>(null)
        private set
    /** Another session can be shown from where this conversation stands (the session's own screen; not where a bot's conversation shows it). */
    var opensSessions by mutableStateOf(false)
    /** The person asked for it: from the answer at [seq], or from the last one. */
    class Branching(val seq: Long?)
    var branching by mutableStateOf<Branching?>(null)

    private suspend fun readAgent() {
        val s = (source as? Source.OfSession)?.session ?: return
        if (agent != null || box == null || sideChat || s.backend == null) return
        suspend fun known(at: String?) = try { client.backends(at) } catch (e: CancellationException) { throw e } catch (_: Exception) { null }
        // Where that environment can't be asked, this one's own word: the same agent, and the new session's start says the rest.
        agent = (known(s.computer) ?: known(null))?.firstOrNull { it.id == s.backend }
    }
    /** What this session's agent offers; null: nothing. */
    val branches: BranchesFrom? get() = if (!opensSessions || sideChat || gone || box == null || (source as? Source.OfSession)?.session?.kind != "coding") null else agent?.branches
    /** A side chat can be begun beside this session, and shown from here. */
    val asksBeside: Boolean get() = opensSessions && !sideChat && !gone && box?.sideChats == true && (source as? Source.OfSession)?.session?.kind == "coding"
    fun canBranch(m: ChatMessage): Boolean = branches?.let { from -> Branches.can(m, kept, isRunning, from) { seqOf(it.id) } } ?: false
    fun branch(m: ChatMessage) { if (canBranch(m)) branching = Branching(seqOf(m.id)) }

    var terminalOffered by mutableStateOf(false)
    val commands: List<SlashCommand> by derivedStateOf { box?.let { SlashCommands.all(it, offers ?: ComposerOffers(), sideChat, agent.takeIf { opensSessions && !gone }, opensSessions && !gone, isChat, terminalOffered) }.orEmpty().filter { !isChat || it.name != "diff" } }
    /** The commands for what is typed after a `/`. */
    val commandRows: List<SlashCommand> by derivedStateOf { SlashCommands.found(draft, commands) }

    /** Reads it again: a turn began or ended, a message began or stopped waiting. One that said it has none is asked again only with [asking]. */
    private suspend fun refreshBox(asking: Boolean = false) {
        if (!(asking || box != null)) return
        boxAgain = true
        if (boxReading) return
        boxReading = true
        // Beside the events, never before the next of them.
        CoroutineScope(currentCoroutineContext()).launch { try { while (boxAgain) { boxAgain = false; readBox(asking = true) } } finally { boxReading = false } }
    }
    private var boxReading = false
    private var boxAgain = false
    private suspend fun readBox(asking: Boolean = false) {
        if (kind != ConversationKind.codingSession || gone || !(asking || box != null)) return
        val could = canHint
        box = try { client.messageBox(sessionID) } catch (e: CancellationException) { throw e } catch (_: MessageBoxNotOffered) { null } catch (_: Exception) { return }
        val can = canHint
        if (hint !in can || (BoxHint.Compact in can && BoxHint.Compact !in could)) nextHint()
        readAgent()
    }

    private val canHint get() = BoxHint.can(box, commands, isRunning, isChat)
    private fun nextHint() {
        hint = BoxHint.next(canHint, hintsSeen)
        hint?.let { now -> hintsSeen = hintsSeen.filter { it != now } + now }
    }

    /** A message of the person's came: one that waits stands over the box at once. */
    private fun waits(m: ChatMessage) {
        val b = box ?: return
        val seq = seqOf(m.id) ?: return
        if (m.delivery == Delivery.Queued && b.waiting.none { it.seq == seq }) box = b.copy(waiting = b.waiting + MessageBox.Waiting(seq, m.text))
    }
    private fun seqOf(id: String): Long? = id.takeIf { it.startsWith("$sessionID#") }?.removePrefix("$sessionID#")?.toLongOrNull()

    /** A waiting message leaves the line; its words are back in the box, before what is typed there. */
    suspend fun takeBack(m: MessageBox.Waiting) {
        try {
            val words = MessageBox.wordsOf(client.act(sessionID, BoxAct.TakeBack(m.seq)) ?: m.text)
            box = box?.let { b -> b.copy(waiting = b.waiting.filter { it.seq != m.seq }) }
            kept = kept.filter { it.id != "$sessionID#${m.seq}" }
            if (words.isNotEmpty()) draft = if (draft.isEmpty()) words else "$words\n$draft"
            errorText = if (m.images + m.files > 0) "Its words are back in the box. Add its files again." else null
        } catch (e: CancellationException) { throw e } catch (e: Exception) { errorText = stillWaits(e) }
        readBox()
    }
    /** A waiting message goes now: into the running turn, or in its place where the agent takes none. */
    suspend fun sendNow(m: MessageBox.Waiting) {
        try { client.act(sessionID, BoxAct.SendNow(m.seq)); errorText = null }
        catch (e: CancellationException) { throw e } catch (e: Exception) { errorText = stillWaits(e) }
        readBox()
    }
    /** That it isn't waiting any more is said only where the environment says so: without the link nobody knows. */
    private fun stillWaits(e: Exception) = if (e is MessageNotWaiting) NOT_WAITING else (e as? EnvironmentRefused)?.words ?: "That didn't work."

    /** One of MOSS's own commands, or a plugin's: it is no message. What is typed stays when it didn't work. */
    private suspend fun run(command: SlashCommand, rest: String): Boolean {
        val typed = draft
        fun done() { if (draft == typed) draft = ""; errorText = null; nextHint() }
        command.off?.let { errorText = it; return false }
        try {
            when (val does = command.does) {
                is SlashCommand.Does.Show -> page = does.page
                SlashCommand.Does.Plan -> if (!isChat && offers?.plans == true) setPermission(PermissionLevel.Plan) else return false
                SlashCommand.Does.Model -> opens = BoxPanel.Model
                SlashCommand.Does.Permissions -> opens = BoxPanel.Permissions
                SlashCommand.Does.Changes -> opens = BoxPanel.Changes
                SlashCommand.Does.Branch -> branching = Branching(null)
                is SlashCommand.Does.Plugin -> client.runCommand(sessionID, does.id)
                SlashCommand.Does.Compact -> {
                    if (isRunning) { errorText = "It can be compacted when this turn ends."; return false }
                    // It takes as long as a turn: the box is free meanwhile.
                    done()
                    client.act(sessionID, BoxAct.Compact)
                    readBox()
                    return true
                }
                SlashCommand.Does.Rename -> {
                    if (rest.isEmpty() || rest.length > 200) { errorText = if (rest.isEmpty()) "Write the new name after /rename." else "That name is too long."; return false }
                    client.organizeSession(sessionID, SessionEdit.Title(rest))
                }
                SlashCommand.Does.SideChat -> {
                    val begun = SideAskModel.begin(client, sessionID, rest)
                    done()
                    opens = BoxPanel.SideChat(begun.chat, begun.unsent)
                    return true
                }
                is SlashCommand.Does.Agent -> return false
            }
            done()
            return true
        } catch (e: CancellationException) { throw e } catch (e: Exception) {
            errorText = (e as? EnvironmentRefused)?.words ?: "/${command.name} didn't work."
            return false
        }
    }

    // Browser

    /** The other environment that tab is on. */
    private var browserOn: String? = null

    /** Reads the tabs again: the one this conversation drives (a held tab is still watchable), or none when the computer offers no watching. */
    suspend fun refreshBrowser(prefer: String? = null) {
        val found = tabs()
        if (found == null) { browserTab = null; return }
        browserOn = found.second
        val mine = found.first.firstOrNull { it.id == (prefer ?: browserTab?.id) } ?: found.first.firstOrNull()
        if (mine != browserTab) browserTab = mine
    }

    /** The tab a card is about, watched where the card is ([at]) and nowhere else; [tab]: the one that is meant, where it has several. [shown]: the watching there is, kept while it is that tab's. */
    internal suspend fun watchCard(at: String, tab: String?, shown: TabWatchModel? = null): TabWatchModel? {
        val (owned, on) = tabs(at) ?: return null
        return owned.firstOrNull { tab == null || it.id == tab }?.let { if (it.id == shown?.tab?.id) shown else TabWatchModel(it, client, on = on, into = ::stagePointed) }
    }

    /** The tabs this conversation drives, and the other environment they are on; null: it can't be asked. [at]: the environment it is known to be on, and no other is asked. */
    private suspend fun tabs(at: String? = null): Pair<List<ViewableTab>, String?>? {
        // What another environment runs has its pages there: they come through the one this phone is connected to.
        val place = at ?: when (val s = source) { is Source.OfBot -> s.bot.computer; is Source.OfSession -> s.session.computer }
        var on = place?.takeIf { it.isNotEmpty() && client.hosts().firstOrNull { h -> h.isActive }?.name?.equals(it, ignoreCase = true) == false }
        suspend fun list(): List<ViewableTab>? = try { client.watchableTabs(on) } catch (e: CancellationException) { throw e } catch (_: Exception) { null }
        var tabs = list()
        // (That one's MOSS, or this one's, is older: the page is shown if it is here after all.)
        if (tabs == null && on != null && at == null) { on = null; tabs = list() }
        return tabs?.filter { t ->
            when (val s = source) {
                is Source.OfBot -> (t.owner as? ViewableTab.Owner.Bot)?.id == s.bot.id
                is Source.OfSession -> (t.owner as? ViewableTab.Owner.Session)?.id == s.session.id
            }
        }?.let { it to on }
    }

    /** The watching of the conversation's tab, for the Browser screen. */
    fun watchModel(): TabWatchModel? = browserTab?.let { TabWatchModel(it, client, on = browserOn, into = ::stagePointed) }

    /** A part of a page the person pointed at: its picture and the page's words, both or neither. */
    internal suspend fun stagePointed(part: PointedPart): Boolean {
        if (offers?.let { it.pictures && it.files } == false || staged.size >= PICTURES_MOST || stagedFiles.size >= minOf(offers?.fileCount ?: FILES_MOST, FILES_MOST)) return false
        val pictures = staged; val files = stagedFiles
        stage(part.picture, part.thumbnail)
        if (staged.size == pictures.size) error("not added")
        val words = part.words.encodeToByteArray()
        stageFile(part.file, words.size.toLong()) { words }
        if (stagedFiles.size == files.size) { staged = staged.filter { s -> pictures.any { it.path == s.path } }; error("not added") }
        return true
    }

    // Composer

    /** The link follows history again itself. A missed page and the composer's choices need separate reads. */
    private suspend fun recover(missed: Boolean) {
        if (gone) return
        if (!firstRead && kept.isEmpty()) { read(); fill() }
        else if (missed || readAgain || errorText == UNREACHABLE_TEXT) reread()
        loadComposer()
        computer.list()
        refreshBrowser()
    }

    suspend fun loadComposer() {
        try { offers = client.composerOffers(sessionID, kind) } catch (e: CancellationException) { throw e } catch (_: Exception) {}
        refreshQuestion()
        readBox(asking = true)
    }
    suspend fun setMode(mode: ComposerMode) {
        if (kind != ConversationKind.codingSession || mode.selected || offers?.modes?.contains(mode) != true) return
        try {
            client.setMode(sessionID, mode.option, mode.id)
            offers = client.composerOffers(sessionID, kind)
        } catch (e: CancellationException) { throw e } catch (e: Exception) { errorText = (e as? EnvironmentRefused)?.words ?: "Couldn’t change mode." }
    }

    suspend fun setEffort(effort: String) {
        val running = isRunning
        try { client.setModel(sessionID, null, effort); offers = offers?.copy(effort = effort); noteChange(running) }
        catch (e: CancellationException) { throw e } catch (e: Exception) { errorText = (e as? EnvironmentRefused)?.words ?: "That didn't work." }
    }
    suspend fun setModel(choice: ModelChoice) {
        val running = isRunning
        try {
            val current = offers?.effort
            val effort = if (current != null && current in choice.efforts) current else choice.efforts.firstOrNull()
            client.setModel(sessionID, choice.id, effort)
            offers = offers?.copy(model = choice.id, efforts = choice.efforts, effort = effort)
            noteChange(running)
        } catch (e: CancellationException) { throw e } catch (e: Exception) { errorText = (e as? EnvironmentRefused)?.words ?: "That didn't work." }
    }
    private fun noteChange(duringTurn: Boolean) { changeNote = if (duringTurn) PermissionLevel.TAKES_EFFECT_NEXT else null }

    /**
     * The phone sets the session's own approval level (`session.setLevel`). The computer's row comes back as `SessionChanged`; until
     * it does the level is shown as chosen. "Applies when this turn ends." shows only when the engine says `at-turn-end`; an older
     * engine says so plainly and nothing changes. Fully automatic is confirmed by the sheet first ([confirmed]): without that it is
     * not sent at all, and with it the call carries `confirmed: true`; no other level does.
     */
    suspend fun setPermission(chosen: PermissionLevel, confirmed: Boolean = false) {
        permissionNote = null
        if (chosen.needsConfirmation && !confirmed) return
        try {
            val result = client.setSessionLevel(sessionID, chosen.id, chosen.needsConfirmation && confirmed)
            // Planning, it goes on with the level it has now; the computer's row says so too.
            level = if (chosen == PermissionLevel.Plan) listOfNotNull(chosen.id, level?.takeIf { it.isNotEmpty() && PermissionLevel.of(it) != PermissionLevel.Plan }).joinToString(":") else chosen.id
            if (result.appliesWhenTurnEnds) permissionNote = PermissionLevel.APPLIES_LATER
        } catch (e: CancellationException) { throw e }
        catch (e: LevelNotOffered) { permissionNote = PermissionLevel.UPDATE_LINE }
        catch (e: Exception) { permissionNote = (e as? EnvironmentRefused)?.words ?: PermissionLevel.CHANGE_FAILED }
    }
    /** The level a session that plans goes on with once its plan is started: said beside the plan, and changed there. */
    suspend fun setPlanThen(chosen: PermissionLevel, confirmed: Boolean = false) {
        if (chosen.needsConfirmation && !confirmed) return
        val to = PermissionLevel.Plan.id + ":" + chosen.id
        try { client.setSessionLevel(sessionID, to, chosen.needsConfirmation); level = to }
        catch (e: CancellationException) { throw e } catch (e: LevelNotOffered) { errorText = PermissionLevel.UPDATE_LINE }
        catch (e: Exception) { errorText = (e as? EnvironmentRefused)?.words ?: PermissionLevel.CHANGE_FAILED }
    }
    suspend fun run(command: PluginCommand) {
        try { client.runCommand(sessionID, command.id) } catch (e: CancellationException) { throw e } catch (e: Exception) { errorText = (e as? EnvironmentRefused)?.words ?: "That didn't work." }
    }
    /** What is attached and can be shown whole, on this phone until it is sent or taken out. */
    private val copies = mutableStateMapOf<String, java.io.File>()
    fun copy(staged: String): java.io.File? = copies[staged]
    /** Where each staged picture's thumbnail is written: it is read back after the app was ended. */
    private val smalls = HashMap<String, java.io.File>()
    private suspend fun keepSmall(staged: String, data: ByteArray) {
        if (draftStore == null) return
        withContext(Dispatchers.IO) { runCatching { java.io.File.createTempFile("attached-small-", ".png").apply { writeBytes(data) } }.getOrNull() }?.let { smalls[staged] = it }
    }
    /** What is attached goes where the unsent words go, and for as long: by where it is, never its bytes. */
    private fun keepAttached() {
        draftStore?.setAttached(
            _staged.map { Attached(true, it.path, copy = copies[it.path]?.path.orEmpty(), small = smalls[it.path]?.path.orEmpty()) } +
                _stagedFiles.map { Attached(false, it.path, it.name, it.size, copies[it.path]?.path.orEmpty()) },
            hostID, draftSessionID,
        )
    }
    // What was attached before the app was ended: a few small files, read at once so that nothing can be sent without them.
    init {
        val kept = draftStore?.attached(hostID, draftSessionID).orEmpty()
        for (one in kept) {
            java.io.File(one.copy).takeIf { one.copy.isNotEmpty() && it.isFile }?.let { copies[one.path] = it }
            java.io.File(one.small).takeIf { one.small.isNotEmpty() && it.isFile }?.let { smalls[one.path] = it }
        }
        _staged = kept.filter { it.picture }.map { StagedImage(it.path, smalls[it.path]?.let { file -> runCatching { file.readBytes() }.getOrNull() } ?: ByteArray(0)) }
        _stagedFiles = kept.filter { !it.picture }.map { StagedFile(it.path, it.name, it.size) }
    }
    private suspend fun keepCopy(staged: String, name: String, data: ByteArray) {
        withContext(Dispatchers.IO) { runCatching { java.io.File.createTempFile("attached-", "." + name.substringAfterLast('.', "jpg")).apply { writeBytes(data) } }.getOrNull() }?.let { copies[staged] = it }
        dropCopies()
        keepAttached()
    }
    private fun dropCopies() {
        val here = staged.map { it.path }.toSet() + stagedFiles.map { it.path }.toSet()
        (copies.keys - here).forEach { copies.remove(it)?.delete() }
        (smalls.keys - here).forEach { smalls.remove(it)?.delete() }
    }
    // Include queued picks and the gaps between items. A press never races the last file into the message.
    private var adding by mutableStateOf(0)
    private val picking = Mutex()
    private suspend fun addingFiles(add: suspend () -> Unit) {
        adding++
        try { picking.withLock { add() } } finally { adding-- }
    }

    /** One still on its way to the environment: its file's name, or null for a picture without one. It stands in the box with a cross. */
    class Coming(val name: String?) { internal var going: kotlinx.coroutines.Job? = null }
    var coming by mutableStateOf(listOf<Coming>()); private set
    /** The cross: it leaves the box and stops going, so nothing waits for it. */
    fun stopComing(one: Coming) { coming = coming - one; one.going?.cancel() }
    /** What [add] puts into the box, unless the cross was pressed while it went. (One goes at a time, so what is new here is its own.) */
    private suspend fun onItsWay(name: String?, add: suspend () -> Unit) {
        val one = Coming(name)
        val had = (staged.map { it.path } + stagedFiles.map { it.path }).toSet()
        coming = coming + one
        try { kotlinx.coroutines.coroutineScope { one.going = launch { add() } } } finally {
            val stopped = one !in coming
            coming = coming - one
            if (stopped) { staged = staged.filter { it.path in had }; stagedFiles = stagedFiles.filter { it.path in had }; dropCopies() }
        }
    }

    suspend fun stage(data: ByteArray, thumbnail: ByteArray) = addingFiles { onItsWay(null) { addPicture(data, thumbnail) } }
    private suspend fun addPicture(data: ByteArray, thumbnail: ByteArray) {
        if (staged.size >= PICTURES_MOST) { errorText = "A message can carry $PICTURES_MOST pictures. Send these first."; return }
        try {
            val image = StagedImage(client.stageImage(sessionID, data), thumbnail)
            keepSmall(image.path, thumbnail)
            staged = staged + image
            errorText = null
            keepCopy(image.path, if (com.waifucave.moss.phone.ui.gifBytes(data)) "picture.gif" else "picture", data)
        }
        catch (e: CancellationException) { throw e } catch (e: Exception) { errorText = "That picture couldn't be added." }
    }
    /** A photo the person just took, in all its pixels. */
    suspend fun addPhoto(uri: android.net.Uri, from: HandedReader) = addingFiles {
        onItsWay(null) {
            val picture = from.picture(uri, FILE_MOST, whole = true)
            if (picture == null) errorText = "That picture couldn't be added." else addPicture(picture.full, picture.small)
        }
    }
    /** A picked file: refused with a plain line when it is over the limit, before any of it is read or sent. */
    suspend fun stageFile(name: String, size: Long, data: () -> ByteArray?) = addingFiles { onItsWay(name) { addFile(name, size) { data() } } }
    private suspend fun addFile(name: String, size: Long, data: suspend (Long) -> ByteArray?) {
        val count = minOf(offers?.fileCount ?: FILES_MOST, FILES_MOST)
        if (stagedFiles.size >= count) { errorText = "A message can carry $count files. Send these first."; return }
        val limit = minOf(offers?.fileLimit ?: FILE_MOST, FILE_MOST)
        if (size > limit) { errorText = "That file is too big. The limit is ${byteCount(limit)}."; return }
        val d = try { data(limit) }
            catch (e: CancellationException) { throw e }
            catch (_: Exception) { null }
        if (d == null) { errorText = "That file couldn't be read."; return }
        if (d.isEmpty()) { errorText = "That file is empty."; return }
        if (d.size > limit) { errorText = "That file is too big. The limit is ${byteCount(limit)}."; return }
        try {
            val file = client.stageFile(sessionID, name, d)
            stagedFiles = stagedFiles + file; errorText = null
            if (com.waifucave.moss.phone.ui.zoomKind(name) != null) keepCopy(file.path, name, d)
        }
        catch (e: FileTooLarge) { errorText = "That file is too big. The limit is ${byteCount(e.limit)}." }
        catch (e: CancellationException) { throw e } catch (e: Exception) { errorText = "That file couldn't be added." }
    }

    /** What something shared put into this box. */
    class TakenIn {
        var words = ""
        val pictures = mutableListOf<StagedImage>()
        val files = mutableListOf<StagedFile>()
    }

    /**
     * Something another app shared goes into the box behind what stands there already, unsent: its words, then each file as a picked one
     * would (a picture as a picture where the conversation takes them). What doesn't go in is said, and the rest goes in all the same.
     */
    suspend fun takeIn(what: Handed, from: HandedReader, put: TakenIn, whenReady: suspend () -> Unit = {}) {
        val words = what.words(first = draft.isBlank())
        if (words.isNotEmpty()) {
            put.words = words
            draft = if (draft.isBlank()) words else "$draft\n$words"
        }
        if (what.files.isEmpty()) return
        addingFiles {
            whenReady()
            addPicked(what.files, from, media = true, put = put)
        }
    }

    /** Photos can include a film where files are offered. The Files picker always keeps the original file. */
    suspend fun pick(uris: List<android.net.Uri>, from: HandedReader, media: Boolean) = addingFiles {
        addPicked(uris, from, media, null)
    }

    private suspend fun addPicked(uris: List<android.net.Uri>, from: HandedReader, media: Boolean, put: TakenIn?) {
        val takes = offers ?: ComposerOffers()
        val limit = minOf(takes.fileLimit ?: FILE_MOST, FILE_MOST)
        var said: String? = null
        for (uri in uris) {
            errorText = null
            val about = from.about(uri)
            onItsWay(about.name) {
                val asPicture = media && about.picture && takes.pictures
                val picture = if (asPicture && staged.size < PICTURES_MOST && about.size <= limit) from.picture(uri, limit) else null
                if (picture != null) {
                    val had = staged.size
                    addPicture(picture.full, picture.small)
                    put?.pictures?.addAll(staged.drop(had))
                } else if (asPicture && put == null) {
                    errorText = when {
                        staged.size >= PICTURES_MOST -> "A message can carry $PICTURES_MOST pictures. Send these first."
                        about.size > limit -> "That file is too big. The limit is ${byteCount(limit)}."
                        else -> "That picture couldn't be added."
                    }
                } else if (!takes.files) errorText = "Files can't be added here."
                else {
                    val had = stagedFiles.size
                    addFile(about.name, about.size) { from.bytes(uri, it, about.size) }
                    put?.files?.addAll(stagedFiles.drop(had))
                }
                Unit
            }
            said = said ?: errorText
        }
        errorText = said
    }

    /** It goes to another conversation instead: what it put here leaves, and what the person wrote or added themselves stays. */
    fun takeOut(put: TakenIn) {
        if (put.words.isNotEmpty()) draft = if (draft == put.words) "" else draft.removeSuffix("\n" + put.words)
        staged = staged.filter { it !in put.pictures }
        stagedFiles = stagedFiles.filter { it !in put.files }
        dropCopies()
        errorText = null
    }

    fun holds(put: TakenIn): Boolean {
        val text = draft; val pictures = staged; val files = stagedFiles
        return (put.words.isNotEmpty() && put.words in text) || pictures.any { it in put.pictures } || files.any { it in put.files }
    }

    fun unstageFile(file: StagedFile) { stagedFiles = stagedFiles.filter { it != file }; dropCopies() }
    fun unstage(image: StagedImage) { staged = staged.filter { it != image }; dropCopies() }
    /**
     * Answers the question call the composer drew (`callId`): refused when the open question is another one now (a refresh
     * between the press and the call), so one question's answers never go to another.
     */
    suspend fun answerQuestion(callId: String, answers: Map<String, String>): Boolean {
        val q = drawn(callId) ?: return false
        picks(QuestionAnswer.shown(q.questions.map { it.text }, answers.map { QuestionAnswer(it.key, it.value) }, false), callId)
        return try {
            withContext(NonCancellable) { client.answerQuestion(sessionID, q, answers) }
            answered(q)
        } catch (e: CancellationException) { throw e } catch (e: Exception) { picks(null, callId); failedOn(q, e); false }
    }
    /** What was picked in a bot's question stands on its card from the press on: the answer comes back as a message, a moment after the question is over. */
    private fun picks(given: List<QuestionAnswer>?, callId: String) {
        if (source is Source.OfBot) kept = kept.map { m -> m.question?.takeIf { it.callId == callId }?.let { m.copy(question = it.copy(given = given)) } ?: m }
    }

    /** How far a bot's open question is answered in the conversation. A new question begins anew: nothing picked for one is ever shown, or sent, for another. */
    fun runOf(of: AskQuestion): QuestionRun = begun(of) { QuestionRun(of) { movedRevision++ } }
    /** The same of an agent's question or its finished plan. */
    fun codeRunOf(of: AskQuestion): CodeQuestionRun = begun(of) { CodeQuestionRun(of) }
    /** The answer the card on show holds: it stands on it until the card has gone. */
    private var onCard: WaitingAnswer? = null
    /** With the drafts, so it stands when the person comes back to this conversation; else for as long as this one is held. */
    private val begunAnswers = draftStore ?: HostDraftStore()
    private inline fun <reified T : WaitingAnswer> begun(of: AskQuestion, begin: () -> T): T =
        listOf(onCard, begunAnswers.answer(hostID, draftSessionID)).firstNotNullOfOrNull { a -> (a as? T)?.takeIf { it.question.callId == of.callId } }?.also { onCard = it }
            ?: begin().also { onCard = it; if (question?.callId == of.callId) begunAnswers.setAnswer(it, hostID, draftSessionID) }
    /** The question that waits here now, as the environment says it. What was picked on another one, or on one that is over, goes. */
    private var questionRead = 0
    private fun asks(q: AskQuestion?) {
        questionRead++
        // A bot's question stands in its chat: the bubbles make room as it comes or goes.
        if (source is Source.OfBot && q?.callId != question?.callId) movedRevision++
        question = q
        if (begunAnswers.answer(hostID, draftSessionID)?.let { it.question.callId != q?.callId } == true) begunAnswers.setAnswer(null, hostID, draftSessionID)
    }
    suspend fun answer(run: QuestionRun, answers: Map<String, String>) {
        if (run.sending) return
        run.sending = true
        try { answerQuestion(run.question.callId, answers) } finally { run.sending = false }
    }

    /** The open question, if it is the one drawn; otherwise says the question changed and gives nothing. */
    private fun drawn(callId: String): AskQuestion? {
        val q = question
        if (q == null || q.callId != callId) { errorText = "That question changed while you answered. Read it again."; return null }
        return q
    }

    /** Whether the open question can be skipped: a bot's always (it holds nobody), an agent's where its environment takes a skip. */
    val canSkipQuestion: Boolean get() = source is Source.OfBot || question?.canSkip == true

    /** Skips the question call the composer drew: whoever asked is told it was skipped, and the composer is back. */
    suspend fun skipQuestion(callId: String): Boolean {
        if (!canSkipQuestion) return false
        val q = drawn(callId) ?: return false
        return try {
            withContext(NonCancellable) { client.skipQuestion(sessionID, q) }
            answered(q)
        } catch (e: CancellationException) { throw e } catch (e: Exception) { failedOn(q, e); false }
    }

    private fun answered(q: AskQuestion): Boolean {
        if (question?.callId == q.callId) asks(null)
        errorText = null
        return true
    }

    /** An answer or a skip that didn't go: if the question was closed elsewhere meanwhile, say so, not "still waiting". */
    private suspend fun failedOn(q: AskQuestion, error: Exception) {
        refreshQuestion()
        errorText = if (question?.callId == q.callId) (error as? EnvironmentRefused)?.words ?: "That didn't work. The question is still waiting."
            else "That question was answered or skipped on another device."
    }

    /** Reads the open question again. A read that fails keeps what is shown. */
    suspend fun refreshQuestion() {
        if (gone) return
        val read = ++questionRead
        try {
            val latest = client.pendingQuestion(sessionID)
            if (read == questionRead) asks(latest)
        } catch (e: CancellationException) { throw e } catch (_: Exception) {}
    }

    /** Only the very same message. A new question or a newly offered command must never take a retry. */
    suspend fun retry() {
        if (canSend && failedSend != null) deliver(failedFor(outgoing())?.waits == true && isRunning && box != null)
    }

    suspend fun stop() {
        isInterrupting = true
        try { client.stop(sessionID) } catch (e: CancellationException) { throw e } catch (e: Exception) { errorText = (e as? EnvironmentRefused)?.words ?: "That didn't work." }
        finally { isInterrupting = false }
    }
}

/** A coding session of this environment, to show beside what points to it. */
suspend fun sessionConversation(id: String, client: EngineClient, hostID: String, draftStore: HostDraftStore?): ConversationModel? {
    val rows = try { client.sessions() } catch (e: CancellationException) { throw e } catch (_: Exception) { return null }
    val row = rows.firstOrNull { it.id == id && it.kind == "coding" } ?: return null
    return ConversationModel(ConversationModel.Source.OfSession(row), client, hostID = hostID, draftStore = draftStore)
}
