package com.waifucave.moss.phone.vm

import android.content.Context
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.*
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.flow.produceIn

/** The phone's own copy of the person's order of one environment's bots. The environment keeps it (`bot.order`); an older one
 *  doesn't, and then this is the order. */
interface PinStore {
    var pinned: List<String>
    var others: List<String>?
    /** Whether the environment still has to be told of this copy; `null`: it never had it (pins made before it kept any). */
    var owed: Boolean?
}
var PinStore.order: BotOrder
    get() = BotOrder(pinned, others)
    set(value) { pinned = value.pinned; others = value.others }

class MemoryPinStore(override var pinned: List<String> = emptyList()) : PinStore {
    override var others: List<String>? = null
    override var owed: Boolean? = null
}

/** Per-host pinned bot ids in app preferences (never holds keys or pairing data). */
class PrefsPinStore(context: Context, private val hostID: String = "default") : PinStore {
    private val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    override var pinned: List<String>
        get() = prefs.getString(keyFor(hostID), null)?.let { s -> if (s.isEmpty()) emptyList() else s.split('\n') } ?: emptyList()
        set(value) { prefs.edit().putString(keyFor(hostID), value.joinToString("\n")).apply() }
    override var others: List<String>?
        get() = prefs.getString(keyFor(hostID) + ORDER, null)?.let { s -> if (s.isEmpty()) emptyList() else s.split('\n') }
        set(value) { prefs.edit().putString(keyFor(hostID) + ORDER, value?.joinToString("\n")).apply() }
    override var owed: Boolean?
        get() = if (prefs.contains(keyFor(hostID) + OWED)) prefs.getBoolean(keyFor(hostID) + OWED, false) else null
        set(value) { prefs.edit().run { if (value == null) remove(keyFor(hostID) + OWED) else putBoolean(keyFor(hostID) + OWED, value) }.apply() }

    companion object {
        private const val PREFS_NAME = "moss.pins"
        private const val ORDER = ".order"
        private const val OWED = ".owed"
        private fun keyFor(hostID: String) = if (hostID == "default") "pinned" else "host.$hostID.pinned"

        fun clear(context: Context, hostID: String) {
            context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit().remove(keyFor(hostID)).remove(keyFor(hostID) + ORDER).remove(keyFor(hostID) + OWED).apply()
        }

        fun clearAll(context: Context) {
            context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit().clear().apply()
        }
    }
}

/** One line of the bots list. */
data class BotRow(val bot: Bot, val summary: BotSummary?, val statusLine: String?, val activity: BotMood? = null) {
    val id: String get() = bot.id
    val unread: Boolean get() = summary?.unread ?: false
    val lastAt: Long get() = summary?.last?.at ?: 0
}

/**
 * Runs a model's listener once: subscribes, loads, then applies events until the caller's coroutine ends. A second call while
 * one runs returns at once (the iPhone's `listener == nil` guard).
 */
internal class Listener {
    private var running = false
    suspend fun run(client: EngineClient, load: suspend () -> Unit, apply: suspend (EngineEvent) -> Unit) {
        if (running) return
        running = true
        try {
            coroutineScope {
                val events = client.events().produceIn(this)
                load()
                for (e in events) apply(e)
            }
        } finally { running = false }
    }
}

const val UNREACHABLE_TEXT = "Can't reach your environment."

class BotsListModel(private val client: EngineClient, private val store: PinStore) {
    var rows by mutableStateOf<List<BotRow>>(emptyList())
        private set
    var loaded by mutableStateOf(false)
        private set
    var errorText by mutableStateOf<String?>(null)
        private set
    var connection by mutableStateOf<ConnectionState>(ConnectionState.Connected)
        private set
    val loadFailed: Boolean get() = errorText != null
    var order by mutableStateOf(store.order)
        private set

    private var bots: List<Bot> = emptyList()
    private val summaries = mutableMapOf<String, BotSummary>()
    private val activity = mutableMapOf<String, BotActivity>()
    private val lines = mutableMapOf<String, String>()   // by main session id
    private val listener = Listener()

    /** The pinned bots, in the person's order: they stand on top. */
    val pinned: List<BotRow> get() = order.arrange(rows).pinned
    /** The rest: newest conversation first, until the person moves one. */
    val others: List<BotRow> get() = order.arrange(rows).others
    val unreadCount: Int get() = rows.count { it.unread }

    suspend fun load() {
        connection = client.connectionState()
        try {
            // Read whole before anything shown is replaced: a read that fails half way leaves the list as it was.
            val read = client.bots()
            val sums = client.botSummaries()
            withContext(kotlinx.coroutines.Dispatchers.Default) {
                read.take(32).forEach { com.waifucave.moss.phone.ui.FaceLooks.get(it.name, it.face) }
            }
            bots = read
            // A status heard before the gap must not outlive the bot or the turn it named.
            lines.keys.retainAll(read.filter { it.state == null || it.state == BotState.thinking }.map { it.mainSession }.toSet())
            activity.keys.retainAll(read.map { it.id }.toSet())
            try { client.botActivity().forEach(::updateActivity) }
            catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { /* State fallback. */ }
            summaries.clear(); sums.forEach { summaries[it.id] = it }
            errorText = null
            readOrder()
        } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) {
            errorText = UNREACHABLE_TEXT
        }
        loaded = true
        rebuild()
    }

    suspend fun run() = coroutineScope {
        val telling = launch { acts.collect { if (it > 0) tell() } }
        try {
            listener.run(client, ::load) { event ->
                apply(event)
                // Individual changes cannot tell us what disappeared, the order, or whether the list is complete.
                if (event is EngineEvent.EventsMissed || event is EngineEvent.Connection && event.state == ConnectionState.Connected) load()
            }
        } finally { telling.cancel() }
    }

    /** The person's own acts, each told to the environment while the model runs. */
    private val acts = MutableStateFlow(0)
    private var telling = 0
    /** Shown and kept here at once. Not reached, it is owed to the environment until it is. */
    private fun keep(next: BotOrder) {
        if (next == order) return
        order = next
        store.order = next; store.owed = true
        acts.value++
    }
    internal suspend fun tell() {
        telling++
        try {
            val said = order
            // No answer (not reached, or an older environment, where the phone's copy is the order): still owed.
            val kept = asked { client.setBotOrder(said) } ?: return
            // Changed again meanwhile: the last word counts, and is on its way.
            if (order != said) return
            store.owed = false
            take(kept)
        } finally { telling-- }
    }
    private suspend fun readOrder() {
        if (store.owed == true) return tell()
        val kept = asked { client.botOrder() } ?: return
        if (telling > 0) return
        // Pins from before the environment kept an order go to it once, where it has none of its own.
        if (store.owed == null && kept == BotOrder() && order != kept) return tell()
        store.owed = false
        take(kept)
    }
    private suspend fun asked(call: suspend () -> BotOrder?): BotOrder? =
        try { call() } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { null }
    private fun take(kept: BotOrder) { order = kept; store.order = kept }

    fun savedLook(entry: SettingsEntry) {
        bots = bots.map { it.withLook(entry) }
        rebuild()
    }

    private fun updateActivity(row: BotActivity) {
        if (bots.any { it.id == row.id } && (activity[row.id]?.since ?: Long.MIN_VALUE) <= row.since) activity[row.id] = row
    }

    /** Search each bot's newest page before reading the next round of older pages. */
    suspend fun search(text: String, found: (Bot, ChatMessage) -> Unit): Boolean =
        everythingSaid { bot, page -> for (m in page) if (m.text.contains(text, true)) found(bot, m) }

    /** Everything that was said to and by every bot, a page at a time and the newest page of each first; false: some of it couldn't be read. */
    suspend fun everythingSaid(page: (Bot, List<ChatMessage>) -> Unit): Boolean {
        var complete = true
        var pages = rows.map { it.bot to (null as Long?) }
        while (pages.isNotEmpty()) {
            val next = mutableListOf<Pair<Bot, Long?>>()
            for ((bot, before) in pages) {
                kotlinx.coroutines.yield()
                try {
                    val (messages, cursor) = client.searchPage(bot.id, before)
                    page(bot, messages.asReversed().filter { it.role != MessageRole.note && it.role != MessageRole.thinking && !it.forBot })
                    if (cursor != null && (before == null || cursor < before)) next.add(bot to cursor)
                } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { complete = false }
            }
            pages = next
        }
        return complete
    }

    fun togglePin(id: String) = keep(order.pinning(id, !isPinned(id), rows))
    fun isPinned(id: String) = id in order.pinned
    fun place(id: String, at: BotOrder.Place) = keep(order.placing(id, at, rows))
    /** One place up or down, for TalkBack. */
    fun step(id: String, by: Int) { order.step(id, by, rows)?.let { place(id, it) } }
    fun canStep(id: String, by: Int) = order.step(id, by, rows) != null

    fun apply(event: EngineEvent) {
        when (event) {
            is EngineEvent.Activity -> if (event.kind == "bots") updateActivity(event.row)
            is EngineEvent.BotChanged -> bots = if (bots.any { it.id == event.bot.id }) bots.map { if (it.id == event.bot.id) event.bot else it } else bots + event.bot
            is EngineEvent.BotSummaryChanged -> summaries[event.summary.id] = event.summary
            is EngineEvent.BotOrderChanged -> if (telling == 0 && store.owed != true) { store.owed = false; take(event.order) }
            is EngineEvent.BotRemoved -> {
                val gone = bots.firstOrNull { it.id == event.id }
                bots = bots.filter { it.id != event.id }
                summaries.remove(event.id)
                activity.remove(event.id)
                gone?.let { lines.remove(it.mainSession) }
                // Off the phone's copy; its place stays with the environment, for when it comes back.
                take(BotOrder(order.pinned - event.id, order.others?.minus(event.id)))
            }
            is EngineEvent.StatusLine -> if (event.line == null) lines.remove(event.subject) else lines[event.subject] = event.line
            is EngineEvent.Message -> {
                val b = bots.firstOrNull { it.mainSession == event.subject }
                val m = event.message
                // A note, or a record that only closes a question, is not the conversation's last word.
                if (b != null && !m.takenBack && m.role != MessageRole.note && m.question?.closing != true) {
                    summaries[b.id] = BotSummary(b.id, BotSummary.Last(m.text, if (m.role == MessageRole.user) BotSummary.From.user else BotSummary.From.bot, m.at), unread = m.role != MessageRole.user)
                }
            }
            is EngineEvent.Connection -> connection = event.state
            else -> {}
        }
        rebuild()
    }

    private fun rebuild() {
        rows = bots.map { BotRow(it, summaries[it.id], lines[it.mainSession], activity[it.id]?.mood) }
    }
}

/** How a session row says what it is doing, in one word. */
enum class SessionBadge(val text: String) {
    needsYou("Needs you"), running("Running"), waiting("Waiting"), stopped("Stopped"), failed("Failed"), none("")
}

data class SessionGroup(val project: String, val sessions: List<SessionRow>) {
    val id: String get() = project
}

/** Needs you wins, then what the session is doing (`sessionMotion`). */
val SessionRow.badge: SessionBadge
    get() {
        if ((needsYou?.total ?: 0) > 0) return SessionBadge.needsYou
        return when (motion) {
            SessionMotion.running -> SessionBadge.running
            SessionMotion.waiting -> SessionBadge.waiting
            SessionMotion.ended -> if (status == SessionStatus.failed) SessionBadge.failed else SessionBadge.stopped
            SessionMotion.still -> SessionBadge.none
        }
    }

/** The sessions list, grouped as the desktop's sidebar groups it: by project folder, a session's own title and mark on each row. */
class SessionsListModel(internal val client: EngineClient) {
    var removedIDs by mutableStateOf(emptySet<String>())
        private set
    private val deleting = mutableSetOf<String>()

    fun offersDeletion(row: SessionRow): Boolean {
        val controls = client.code.controls.value
        // A side chat: of a session that could be deleted itself, where the environment takes that from a phone.
        val may = if (row.sideOf == null) row.canDeleteFromCode && "deleteSession" in controls.features
            else row.kind == "coding" && "deleteSideChats" in controls.features && sessions.any { it.id == row.sideOf && it.canDeleteFromCode }
        return connection == ConnectionState.Connected && may && row.id !in removedIDs && row.id !in controls.privateChats
    }

    suspend fun delete(row: SessionRow, confirmed: Boolean): List<String> {
        if (!confirmed || !offersDeletion(row) || (if (row.sideOf == null) rows else listed).none { it.id == row.id && it.title == row.title &&
                it.computer == row.computer && offersDeletion(it) } || !deleting.add(row.id)) {
            throw com.waifucave.moss.phone.model.EnvironmentRefused("Check the session in your list and try again.")
        }
        try {
            val later = client.deleteCodingSession(row.id, confirmed)
            apply(EngineEvent.SessionRemoved(row.id))
            return later
        } finally { deleting.remove(row.id) }
    }
    /** Every row as the environment lists it. */
    private var listed by mutableStateOf<List<SessionRow>>(emptyList())
    val beside: SideChats by derivedStateOf { SideChats(listed) }
    /** The sessions, with no side chat among them: one is its session's ([beside]). A session whose side chat needs the person says so. */
    val sessions: List<SessionRow> by derivedStateOf { beside.speakFor(listed) }
    /** The session on the screen: of a chat's versions, that one stands in the lists. */
    var shown by mutableStateOf<String?>(null)
    /** As every list shows them: a chat's versions are one chat. */
    val rows: List<SessionRow> by derivedStateOf { ChatVersions.oneOfEach(sessions, shown) }
    /** The side chat to show once its session is on the screen: a notification or a card led to it. */
    var openingSideChat by mutableStateOf<String?>(null)
    /** A side chat's conversation, read and answered as any session's. */
    fun conversation(chat: SessionRow): ConversationModel {
        // A send may have ended with the panel away: nothing from before its answer comes back.
        sideDrafts.values.removeAll { !it.hasSideDraft }
        sideDrafts.remove(chat.id)?.let { return it }
        return ConversationModel(ConversationModel.Source.OfSession(chat), client).also { m -> firstQuestions.remove(chat.id)?.let(m::restoreQuestion) }
    }
    private val firstQuestions = mutableMapOf<String, SideAskModel.Pending>()
    /** A side chat's first question that wasn't answered for when the chat was begun: it waits in its box, under its own id. */
    fun keepQuestion(question: SideAskModel.Pending?, chat: String) { if (question != null && chat !in removedIDs) firstQuestions[chat] = question }
    private val sideDrafts = mutableMapOf<String, ConversationModel>()
    /** What is written or attached in a side chat waits for it: its panel may be left. */
    fun keepSideDraft(model: ConversationModel) {
        if (model.sessionID in removedIDs) return
        if (model.hasSideDraft) sideDrafts[model.sessionID] = model else sideDrafts.remove(model.sessionID)
    }
    /** The question being written before a side chat exists, and the answer it quotes, by session. */
    internal val askKept = mutableMapOf<String, Pair<String, String?>>()
    private val broadcasts = mutableMapOf<String, ProjectMessage>()
    /** The message to every session of a project: one for each project, wherever its page is. */
    fun projectMessage(id: String) = broadcasts.getOrPut(id) { ProjectMessage() }

    /** The private chats the environment holds for this phone, the newest last. No list has them: the start page offers them again. */
    var privates by mutableStateOf<List<SessionRow>>(emptyList())
        private set
    /** One was deleted while the phone was away for longer than the environment keeps it. */
    var privateGone by mutableStateOf(false)
        private set
    private var away = false
    fun saidGone() { privateGone = false }
    /** A session by its id, a private chat too. */
    fun known(id: String): SessionRow? = sessions.firstOrNull { it.id == id } ?: privates.firstOrNull { it.id == id }

    /**
     * What the environment says of this phone's private chats, each time the phone is connected. Without a connection it says nothing: they are
     * still there for a minute, and stay here until it has answered again. Returns the ones that are gone.
     */
    fun hold(controls: PhoneControls, computer: String): List<String> {
        if (controls.features.isEmpty()) { away = privates.isNotEmpty(); return emptyList() }
        val gone = privates.map { it.id } - controls.privateChats
        if (gone.isNotEmpty() && away) privateGone = true
        away = false
        privates = controls.privateChats.map { id -> privates.firstOrNull { it.id == id } ?:
            SessionRow(id, computer = computer, status = SessionStatus.ready, startedAt = 0, updatedAt = 0, backend = NewSessionModel.MOSS_CODE, chat = true, isPrivate = true) }
        return gone
    }

    var loaded by mutableStateOf(false)
        private set
    var errorText by mutableStateOf<String?>(null)
        private set
    var connection by mutableStateOf<ConnectionState>(ConnectionState.Connected)
        private set
    val loadFailed: Boolean get() = errorText != null
    private val listener = Listener()

    /** What the lists show: the person's sessions, and one a bot started when one of theirs stands under it. */
    val inLists: List<SessionRow>
        get() {
            val open = rows.filter { it.archived != true }
            val over = open.filter { it.isListed && !it.pinned }.mapNotNullTo(mutableSetOf()) { it.standsUnder }
            return open.filter { it.isListed || it.isBots && it.id in over }
        }

    /** Groups ordered by their newest session; sessions inside newest first. Archived sessions and bots' own threads stay out ([inLists]). */
    val groups: List<SessionGroup>
        get() {
            val visible = inLists
            return visible.groupBy { it.project }
                .map { (k, v) -> SessionGroup(k.ifEmpty { "No folder" }, v.sortedByDescending { it.updatedAt }) }
                .sortedWith(compareByDescending<SessionGroup> { it.sessions.firstOrNull()?.updatedAt ?: 0 }.thenBy { it.project })
        }
    suspend fun organize(id: String, edit: SessionEdit) {
        client.organizeSession(id, edit)
        listed = listed.map { if (it.id == id) it.edited(edit) else it }
    }

    suspend fun memberActivity(id: String): String? = try { client.memberActivity(id) }
        catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { null }

    suspend fun finishProject(id: String) {
        client.finishProject(id)
        // The confirmation is authoritative even when the next list refresh is delayed.
        listed = listed.map { row ->
            if (row.codingProject?.id != id) row else row.copy(codingProject = null,
                status = if (row.isProjectLead) SessionStatus.stopped else row.status)
        }
        load()
    }

    /** Moves a session to another environment. */
    fun moving(row: SessionRow) = MoveModel(row, client)
    /** The folders a session works in beside its own. */
    fun folders(row: SessionRow) = FoldersModel(row, client)
    /** The first question of a new side chat of this session. */
    fun asking(session: String, about: String?) = SideAskModel(session, about, client)
    /** A new session that goes on from an answer of this one. */
    fun branching(row: SessionRow, seq: Long?, from: BranchesFrom) = BranchModel(row.id, seq, Branches.places(row, from), client)
    suspend fun changes(id: String) = client.sessionChanges(id)
    suspend fun options(id: String) = client.sessionOptions(id)
    suspend fun setOption(id: String, change: SessionOption) = client.setSessionOption(id, change)
    private var trail by mutableStateOf(emptyList<CodeVisit>())
    private var position by androidx.compose.runtime.mutableIntStateOf(-1)

    fun visited(place: CodeVisit) {
        val current = trail.getOrNull(position)
        if (current == place) return
        // Android Back can pop an overlay or the session itself without going through the drawer.
        // Keep the place that was popped ahead of the return point, including on a deep-link launch.
        if (current != null && place.tab == current.tab && place.panel == null &&
            (current.panel != null && current.session == place.session || current.session != null && place.session == null)) {
            if (trail.getOrNull(position - 1) == place) position--
            else {
                val inserted = trail.take(position) + place + trail.drop(position)
                trail = inserted.takeLast(50)
                if (inserted.size > 50) position--
            }
            return
        }
        trail = (trail.take(position + 1) + place).takeLast(50)
        position = trail.lastIndex
    }

    private fun nextPlace(delta: Int): Int? {
        require(delta == 1 || delta == -1)
        var i = position + delta
        while (i in trail.indices) {
            val id = trail[i].session
            if (id == null || rows.any { it.id == id && it.archived != true }) return i
            i += delta
        }
        return null
    }
    fun neighbour(delta: Int): CodeVisit? = nextPlace(delta)?.let { trail[it] }
    fun travel(delta: Int): CodeVisit? {
        position = nextPlace(delta) ?: return null
        return trail[position]
    }
    private val recentFiles = mutableMapOf<String, List<String>>()
    fun recentFiles(id: String) = recentFiles[id].orEmpty()
    fun viewed(id: String, path: String) { recentFiles[id] = (listOf(path) + recentFiles(id)).distinct().take(12) }
    suspend fun folder(id: String, path: String, offset: Long) = client.sessionFiles(id, path, offset)
    suspend fun file(id: String, path: String) = client.readStampedFile(id, path)
    /** The files that are being changed, each with what isn't saved yet: they stay while the panel is closed or drawn anew. */
    private val edits = mutableStateMapOf<Pair<String, String>, FileEdit>()
    fun edit(id: String, path: String): FileEdit? = edits[id to path]
    fun beginEdit(id: String, path: String, file: SessionFile): Boolean {
        edits[id to path] = edits[id to path] ?: FileEdit.of(client, id, path, file) ?: return false
        return true
    }
    fun endEdit(id: String, path: String) { edits.remove(id to path) }

    val needsYouCount: Int get() = sessions.sumOf { it.needsYou?.total ?: 0 }

    suspend fun load() {
        connection = client.connectionState()
        try { listed = client.sessions().filterNot { it.id in removedIDs }; errorText = null }
        catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) { errorText = UNREACHABLE_TEXT }
        loaded = true
    }
    private var home: kotlinx.coroutines.CoroutineScope? = null
    suspend fun run() = coroutineScope { home = this; try { listener.run(client, ::load) { apply(it) } } finally { home = null } }
    /** Something that is to end by itself where the page it was begun on is left: on [here] only while the list isn't followed. */
    internal fun beyond(here: kotlinx.coroutines.CoroutineScope, work: suspend () -> Unit) { (home ?: here).launch { work() } }

    fun apply(event: EngineEvent) {
        when (event) {
            is EngineEvent.SessionChanged -> if (event.session.id !in removedIDs) listed =
                if (listed.any { it.id == event.session.id }) listed.map { if (it.id == event.session.id) event.session else it } else listed + event.session
            is EngineEvent.SessionRemoved -> {
                removedIDs = removedIDs + event.id
                listed = listed.filter { it.id != event.id }
                if (shown == event.id) shown = null
                firstQuestions.remove(event.id)
                sideDrafts.remove(event.id)
                askKept.remove(event.id)
                broadcasts.remove(event.id)
            }
            is EngineEvent.Connection -> connection = event.state
            else -> {}
        }
    }
}

/**
 * The engine's notices ("From MOSS"): read when the list opens and after every reconnect, kept current by `notice_changed`.
 * Seen and dismiss are the engine's one list, shared with the desktop; the phone marks its own screen at once and tells the engine.
 */
class NoticesModel(private val client: EngineClient) {
    var dismissalError by mutableStateOf<String?>(null)
        private set
    var notices by mutableStateOf<List<EngineNotice>>(emptyList())
        private set
    var loaded by mutableStateOf(false)
        private set
    val unseen: Int get() = notices.count { !it.seen }
    private val listener = Listener()

    suspend fun load() {
        try { notices = client.notices().take(NOTICES_MAX) } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) { /* keeps what it has */ }
        loaded = true
    }
    suspend fun run() = listener.run(client, ::load) { apply(it) }

    fun apply(event: EngineEvent) {
        when (event) {
            is EngineEvent.NoticesChanged -> notices = notices.applying(event.notices, event.gone)
            is EngineEvent.NoticesListed -> notices = event.notices.take(NOTICES_MAX)
            else -> {}
        }
    }

    /** The person opened the list: every notice is seen (as the desktop does). */
    suspend fun openedList() {
        if (unseen == 0) return
        notices = notices.map { it.copy(seen = true) }
        // The engine must get it even when the screen leaves meanwhile.
        try { withContext(NonCancellable) { client.noticesSeen(null) } } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) { /* the engine's list stays; the next read shows it */ }
    }

    suspend fun dismiss(id: String) = dismissShown(id)
    suspend fun dismissAll() = dismissShown(null)

    private suspend fun dismissShown(id: String?) {
        val shown = notices.filter { id == null || it.id == id }
        dismissalError = null
        withContext(NonCancellable) {
            try {
                client.noticesDismiss(id)
                notices = notices.filterNot { it in shown }
            } catch (e: kotlinx.coroutines.CancellationException) { throw e }
            catch (e: Exception) {
                load()
                if (notices.any { it in shown }) dismissalError = (e as? EnvironmentRefused)?.words
                    ?: com.waifucave.moss.phone.ui.phoneText("That didn't work.")
            }
        }
    }
}
