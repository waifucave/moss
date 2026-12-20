package com.waifucave.moss.phone.vm

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.*
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import kotlinx.coroutines.flow.produceIn

/** Where the phone keeps which bots the person pinned (the engine has no such field, so it is the phone's own). */
interface PinStore {
    var pinned: List<String>
}

class MemoryPinStore(override var pinned: List<String> = emptyList()) : PinStore

/** Per-host pinned bot ids in app preferences (never holds keys or pairing data). */
class PrefsPinStore(context: Context, private val hostID: String = "default") : PinStore {
    private val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    override var pinned: List<String>
        get() = prefs.getString(keyFor(hostID), null)?.let { s -> if (s.isEmpty()) emptyList() else s.split('\n') } ?: emptyList()
        set(value) { prefs.edit().putString(keyFor(hostID), value.joinToString("\n")).apply() }

    companion object {
        private const val PREFS_NAME = "moss.pins"
        private fun keyFor(hostID: String) = if (hostID == "default") "pinned" else "host.$hostID.pinned"

        fun clear(context: Context, hostID: String) {
            context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit().remove(keyFor(hostID)).apply()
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
/** A question call two of whose questions read the same: one answer would stand for both, so it is answered on the computer. */
const val SAME_TEXT = "Answer this one on your environment: two of its questions read the same."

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
    var pinnedIDs by mutableStateOf(store.pinned)
        private set

    private var bots: List<Bot> = emptyList()
    private val summaries = mutableMapOf<String, BotSummary>()
    private val activity = mutableMapOf<String, BotActivity>()
    private val lines = mutableMapOf<String, String>()   // by main session id
    private val listener = Listener()

    /** The pinned bots, in the order the person pinned them: the large faces on top. */
    val pinned: List<BotRow> get() = pinnedIDs.mapNotNull { id -> rows.firstOrNull { it.id == id } }
    /** The rest, newest conversation first. */
    val others: List<BotRow>
        get() = rows.filter { it.id !in pinnedIDs }.sortedWith(compareByDescending<BotRow> { it.lastAt }.thenBy { it.bot.name })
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
            try { client.botActivity().forEach(::updateActivity) }
            catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { /* State fallback. */ }
            summaries.clear(); sums.forEach { summaries[it.id] = it }
            errorText = null
        } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) {
            errorText = UNREACHABLE_TEXT
        }
        loaded = true
        rebuild()
    }

    suspend fun run() = listener.run(client, ::load) { apply(it) }

    fun savedLook(entry: SettingsEntry) {
        bots = bots.map { it.withLook(entry) }
        rebuild()
    }

    private fun updateActivity(row: BotActivity) {
        if (bots.any { it.id == row.id } && (activity[row.id]?.since ?: Long.MIN_VALUE) <= row.since) activity[row.id] = row
    }

    /** Search each bot's newest page before reading the next round of older pages. */
    suspend fun search(text: String, found: (Bot, ChatMessage) -> Unit): Boolean {
        var complete = true
        var pages = rows.map { it.bot to (null as Long?) }
        while (pages.isNotEmpty()) {
            val next = mutableListOf<Pair<Bot, Long?>>()
            for ((bot, before) in pages) {
                kotlinx.coroutines.yield()
                try {
                    val (messages, cursor) = client.searchPage(bot.id, before)
                    for (m in messages.asReversed()) {
                        if (m.role != MessageRole.note && m.role != MessageRole.thinking && m.text.contains(text, true)) found(bot, m)
                    }
                    if (cursor != null && (before == null || cursor < before)) next.add(bot to cursor)
                } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { complete = false }
            }
            pages = next
        }
        return complete
    }

    fun togglePin(id: String) {
        pinnedIDs = if (id in pinnedIDs) pinnedIDs - id else pinnedIDs + id
        store.pinned = pinnedIDs
    }
    fun isPinned(id: String) = id in pinnedIDs

    fun apply(event: EngineEvent) {
        when (event) {
            is EngineEvent.Activity -> updateActivity(event.row)
            is EngineEvent.BotChanged -> bots = if (bots.any { it.id == event.bot.id }) bots.map { if (it.id == event.bot.id) event.bot else it } else bots + event.bot
            is EngineEvent.BotSummaryChanged -> summaries[event.summary.id] = event.summary
            is EngineEvent.BotRemoved -> {
                val gone = bots.firstOrNull { it.id == event.id }
                bots = bots.filter { it.id != event.id }
                summaries.remove(event.id)
                activity.remove(event.id)
                gone?.let { lines.remove(it.mainSession) }
                if (event.id in pinnedIDs) {
                    pinnedIDs = pinnedIDs - event.id
                    store.pinned = pinnedIDs
                }
            }
            is EngineEvent.StatusLine -> if (event.line == null) lines.remove(event.subject) else lines[event.subject] = event.line
            is EngineEvent.Message -> {
                val b = bots.firstOrNull { it.mainSession == event.subject }
                val m = event.message
                // A note, or a record that only closes a question, is not the conversation's last word.
                if (b != null && m.role != MessageRole.note && m.question?.closing != true) {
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
class SessionsListModel(private val client: EngineClient) {
    var sessions by mutableStateOf<List<SessionRow>>(emptyList())
        private set
    var loaded by mutableStateOf(false)
        private set
    var errorText by mutableStateOf<String?>(null)
        private set
    var connection by mutableStateOf<ConnectionState>(ConnectionState.Connected)
        private set
    val loadFailed: Boolean get() = errorText != null
    private val listener = Listener()

    /** Groups ordered by their newest session; sessions inside newest first. Archived sessions and bots' own threads stay out. */
    val groups: List<SessionGroup>
        get() {
            val visible = sessions.filter { it.archived != true && it.bot == null && it.parent == null }
            return visible.groupBy { it.project }
                .map { (k, v) -> SessionGroup(k.ifEmpty { "No folder" }, v.sortedByDescending { it.updatedAt }) }
                .sortedWith(compareByDescending<SessionGroup> { it.sessions.firstOrNull()?.updatedAt ?: 0 }.thenBy { it.project })
        }
    suspend fun organize(id: String, edit: SessionEdit) {
        client.organizeSession(id, edit)
        sessions = sessions.map { if (it.id == id) it.edited(edit) else it }
    }

    suspend fun memberActivity(id: String): String? = try { client.memberActivity(id) }
        catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { null }

    suspend fun finishProject(id: String) {
        client.finishProject(id)
        // The confirmation is authoritative even when the next list refresh is delayed.
        sessions = sessions.map { row ->
            if (row.codingProject?.id != id) row else row.copy(codingProject = null,
                status = if (row.isProjectLead) SessionStatus.stopped else row.status)
        }
        load()
    }

    suspend fun changes(id: String) = client.sessionChanges(id)
    suspend fun folder(id: String, path: String, offset: Long) = client.sessionFiles(id, path, offset)
    suspend fun file(id: String, path: String) = client.readSessionFile(id, path)

    val needsYouCount: Int get() = sessions.sumOf { it.needsYou?.total ?: 0 }

    suspend fun load() {
        connection = client.connectionState()
        try { sessions = client.sessions(); errorText = null }
        catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) { errorText = UNREACHABLE_TEXT }
        loaded = true
    }
    suspend fun run() = listener.run(client, ::load) { apply(it) }

    fun apply(event: EngineEvent) {
        when (event) {
            is EngineEvent.SessionChanged -> sessions =
                if (sessions.any { it.id == event.session.id }) sessions.map { if (it.id == event.session.id) event.session else it } else sessions + event.session
            is EngineEvent.SessionRemoved -> sessions = sessions.filter { it.id != event.id }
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

    suspend fun dismiss(id: String) {
        notices = notices.filter { it.id != id }
        try { client.noticesDismiss(id) } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) { load() }
    }

    suspend fun dismissAll() {
        notices = emptyList()
        try { client.noticesDismiss(null) } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) { load() }
    }
}
