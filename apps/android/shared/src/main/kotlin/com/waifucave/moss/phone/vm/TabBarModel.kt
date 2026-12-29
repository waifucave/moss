package com.waifucave.moss.phone.vm

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.client.IconsNotKept
import com.waifucave.moss.phone.model.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.produceIn
import kotlinx.coroutines.launch

// MOSS Code's tab bar: icons for at most four sessions the person moves between. Until he first edits it, it shows the four
// sessions with the latest activity; from his first edit on it is his own list, kept on this phone per computer, of which the
// first four are drawn (a longer list kept from before stays as it is; the rest are in the sessions list).

/** Where the person's own bar is kept: session ids in order, per paired computer; `null` until he first edits it. */
interface BarStore {
    fun ids(computer: String): List<String>?
    fun save(ids: List<String>, computer: String)
    /** Whether the person was in a chat last, not in a session: a new one begins there. */
    var chatLast: Boolean
    /** What an unpair leaves of this app's own settings: nothing (the bar named that computer's sessions). */
    fun clearAll()
}

class MemoryBarStore(val lists: MutableMap<String, List<String>> = mutableMapOf(), override var chatLast: Boolean = false) : BarStore {
    override fun ids(computer: String): List<String>? = lists[computer]
    override fun save(ids: List<String>, computer: String) { lists[computer] = ids }
    override fun clearAll() { lists.clear(); chatLast = false }
}

/** The phone's own settings: one ordered string per computer (ids joined by newlines; a set would lose the order), scoped per host. */
class PrefsBarStore(context: Context, private val hostID: String = "default") : BarStore {
    private val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private fun key(computer: String) = if (hostID == "default") computer else "host.$hostID.$computer"
    override fun ids(computer: String): List<String>? = prefs.getString(key(computer), null)?.let { s -> if (s.isEmpty()) emptyList() else s.split('\n') }
    override fun save(ids: List<String>, computer: String) { prefs.edit().putString(key(computer), ids.joinToString("\n")).apply() }
    /** No environment is named so. */
    override var chatLast: Boolean
        get() = prefs.getBoolean(key("#chat"), false)
        set(on) { prefs.edit().putBoolean(key("#chat"), on).apply() }
    override fun clearAll() { clear(prefs, hostID) }

    companion object {
        private const val PREFS_NAME = "moss.code.bar"

        fun clear(context: Context, hostID: String) {
            clear(context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE), hostID)
        }

        private fun clear(prefs: android.content.SharedPreferences, hostID: String) {
            val edit = prefs.edit()
            val prefix = "host.$hostID."
            for (k in prefs.all.keys) {
                val match = if (hostID == "default") !k.startsWith("host.") else k.startsWith(prefix)
                if (match) edit.remove(k)
            }
            edit.apply()
        }

        fun clearEveryHost(context: Context) {
            context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit().clear().apply()
        }
    }
}

/** One item of the bar: a session, the icon it shows and whether it needs the person. */
data class BarItem(val row: SessionRow, val icon: String) {
    val id: String get() = row.id
    val needsYou: Boolean get() = (row.needsYou?.total ?: 0) > 0
    /** What TalkBack says: the session's title and where it runs. */
    val label: String get() = "${row.title ?: row.untitled}, ${row.computer}"
}

/** A computer's sessions in the picker. */
data class BarPickerSection(val computer: String, val rows: List<SessionRow>)

class TabBarModel(
    private val client: EngineClient,
    val sessions: SessionsListModel,
    private val store: BarStore,
    computer: String,
    private val scope: CoroutineScope,
    private val hostID: String = "default",
    private val draftStore: HostDraftStore? = null,
) {
    companion object {
        /** The bar holds four sessions, as the iPhone's system tab bar does: it does not scroll. */
        const val MAX_ITEMS = 4
        /** Four slots share the width; more scroll. */
        const val VISIBLE_SLOTS = 4
        const val ICON_FAILED = "The icon wasn't changed."
        const val FULL_LINE = "The bar holds 4 sessions. Remove one to add another."

        /** The width of one item: a quarter of the bar, and past four a 4.5th, so the fifth peeks and the bar scrolls. */
        fun slotWidth(count: Int, width: Float): Float = if (count > VISIBLE_SLOTS) width / (VISIBLE_SLOTS + 0.5f) else width / VISIBLE_SLOTS

        /**
         * `order` (the shown ids in their new order) put into the places the shown ids hold in the stored list: a stored id that is
         * not shown now (a session the computer has not listed, an archived one) keeps its place.
         */
        fun place(stored: List<String>, order: List<String>): List<String> {
            val shown = order.toSet()
            val next = stored.toMutableList()
            val slots = next.indices.filter { next[it] in shown }
            for ((slot, id) in slots.zip(order)) next[slot] = id
            return next
        }
    }

    /** The paired computer the bar is kept for. */
    var computer: String = computer
        set(value) { if (field != value) { field = value; reloadStored(); reconcile() } }

    /** A short line under a change that didn't go (the icon). */
    var errorLine by mutableStateOf<String?>(null)
        private set
    /** The person made the bar his own (it no longer follows the running sessions). */
    var edited by mutableStateOf(false)
        private set
    var storedIDs by mutableStateOf<List<String>>(emptyList())
        private set
    /** The session on screen (its conversation is kept even when it is not on the bar). */
    var shownID by mutableStateOf<String?>(null)
        private set
    /** An icon chosen here and not yet confirmed by a `SessionChanged`: "" is none (the default pick). */
    private val iconOverride = mutableStateMapOf<String, String>()

    private class Kept(val model: ConversationModel, val events: Channel<EngineEvent>, val job: Job)
    private val kept = LinkedHashMap<String, Kept>()
    private var requested: String? = null
    private var lastKept: List<String> = emptyList()
    /** Icons the computer accepted whose `SessionChanged` has not come yet. */
    private val iconConfirmed = HashSet<String>()
    private var loop: Job? = null

    init { reloadStored() }

    private fun reloadStored() {
        val ids = store.ids(computer)
        if (ids != null) { storedIDs = ids; edited = true } else { storedIDs = emptyList(); edited = false }
    }
    private fun persist() { store.save(storedIDs, computer) }

    // What is on the bar

    /** The sessions the bar may hold: not archived, not a bot's thread, not a child. */
    private val eligible: List<SessionRow> get() = sessions.rows.filter { it.archived != true && it.isListed }

    private val barRows: List<SessionRow>
        get() {
            if (edited) {
                val byID = eligible.associateBy { it.id }
                return storedIDs.mapNotNull { byID[it] }.take(MAX_ITEMS)
            }
            return eligible.sortedWith(compareByDescending<SessionRow> { it.updatedAt }.thenByDescending { it.id }).take(MAX_ITEMS)
        }

    fun shownIcon(row: SessionRow): String {
        iconOverride[row.id]?.let { o -> return SessionIcons.shown(o.ifEmpty { null }, row.id) }
        // The list's row is the current one (a row held by a screen may be older).
        val latest = sessions.sessions.firstOrNull { it.id == row.id } ?: row
        return SessionIcons.shown(latest.icon, row.id)
    }

    val items: List<BarItem> get() = barRows.map { BarItem(it, shownIcon(it)) }
    fun isOnBar(id: String): Boolean = barRows.any { it.id == id }
    val isFull: Boolean get() = barRows.size >= MAX_ITEMS

    /** The tab before (-1) or after (1) the one on the screen, round the bar. */
    fun besideShown(step: Int): SessionRow? {
        val rows = barRows
        if (rows.isEmpty()) return null
        val at = rows.indexOfFirst { it.id == shownID }
        return if (at < 0) (if (step > 0) rows.first() else rows.last()) else rows[(at + step + rows.size) % rows.size]
    }

    // Editing (the first edit makes the bar the person's own)

    private fun visibleIds(): List<String> = barRows.map { it.id }

    /** The first edit makes the bar the person's own: what is shown now is his list. */
    private fun materialize() {
        if (edited) return
        storedIDs = visibleIds()
        edited = true
    }
    private fun setStored(ids: List<String>) { storedIDs = ids; persist(); reconcile() }

    fun add(id: String) {
        if (isOnBar(id) || eligible.none { it.id == id }) return
        materialize()
        if (visibleIds().size >= MAX_ITEMS) return
        setStored(storedIDs.filter { it != id } + id)
    }
    fun remove(id: String) {
        materialize()
        setStored(storedIDs.filter { it != id })
    }
    fun removeAt(index: Int) {
        val ids = visibleIds()
        if (index !in ids.indices) return
        remove(ids[index])
    }
    fun canMove(id: String, step: Int): Boolean {
        val i = visibleIds().indexOf(id)
        return i >= 0 && (i + step) in barRows.indices
    }
    fun move(id: String, step: Int) {
        if (!canMove(id, step)) return
        materialize()
        val ids = visibleIds().toMutableList()
        val i = ids.indexOf(id)
        ids[i] = ids[i + step].also { ids[i + step] = ids[i] }
        setStored(place(storedIDs, ids))
    }
    /** The editor's list: the item at `from` goes to `to` (both places in the shown list). */
    fun moveTo(from: Int, to: Int) {
        val ids = visibleIds().toMutableList()
        if (from !in ids.indices || to !in ids.indices || from == to) return
        materialize()
        ids.add(to, ids.removeAt(from))
        setStored(place(storedIDs, ids))
    }

    // The picker (hundreds of sessions across the person's computers)

    /**
     * The sessions not on the bar, matching the words (title, folder, branch), in sections by computer: the computers with a
     * running session first, then by name; inside a section running first, then newest first.
     */
    fun pickerSections(query: String): List<BarPickerSection> {
        val q = query.trim().lowercase()
        val onBar = barRows.map { it.id }.toSet()
        val rows = eligible.filter { r ->
            if (r.id in onBar) return@filter false
            q.isEmpty() || (r.title ?: "").lowercase().contains(q) || (r.root ?: "").lowercase().contains(q) || (r.branch ?: "").lowercase().contains(q)
        }
        fun running(r: SessionRow) = r.motion == SessionMotion.running
        val sections = rows.groupBy { it.computer }.map { (computer, rs) ->
            BarPickerSection(computer, rs.sortedWith(
                compareByDescending<SessionRow> { running(it) }.thenByDescending { it.updatedAt }.thenBy { it.id }))
        }
        return sections.sortedWith(
            compareByDescending<BarPickerSection> { s -> s.rows.any { running(it) } }.thenBy(String.CASE_INSENSITIVE_ORDER) { it.computer })
    }

    // Icons

    /**
     * The person picked an icon (`null`: none, the default pick returns). It shows at once; a change that didn't go is put back
     * with a short line, and one that did is confirmed by the session's own `SessionChanged`.
     */
    suspend fun setIcon(id: String, icon: String?) {
        iconOverride[id] = icon ?: ""
        try {
            client.setSessionIcon(id, icon)
            if (iconOverride[id] != null) iconConfirmed.add(id)
        } catch (e: CancellationException) {
            iconOverride.remove(id); iconConfirmed.remove(id); throw e
        } catch (e: Exception) {
            iconOverride.remove(id); iconConfirmed.remove(id)
            errorLine = if (e is IconsNotKept) e.message else ICON_FAILED
        }
    }
    fun dismissError(line: String) { if (errorLine == line) errorLine = null }

    // Conversations, kept followed

    /**
     * The conversation of a session: read once, kept current by the bar's own listener whether or not it is on screen. A
     * session off the bar that is shown is kept while it is shown.
     */
    fun conversation(row: SessionRow, autoSend: String? = null): ConversationModel {
        requested = row.id
        kept[row.id]?.let { return it.model }
        return makeModel(row, autoSend)
    }
    fun hasConversation(id: String): Boolean = id in kept
    /** The app's link, handed to each conversation kept here (its quiet line while the link comes back). */
    var link: LinkKeeper? = null

    private fun makeModel(row: SessionRow, autoSend: String? = null): ConversationModel {
        val m = ConversationModel(
            ConversationModel.Source.OfSession(sessions.sessions.firstOrNull { it.id == row.id } ?: row),
            client,
            autoSend = autoSend,
            hostID = hostID,
            // Nothing of a private chat is kept on the phone.
            draftStore = draftStore.takeUnless { row.isPrivate },
        )
        m.ownerDriven = true
        m.link = link
        // Each kept conversation hears the events in order, on its own, so a slow call of one (a tab read) holds up no other.
        val ch = Channel<EngineEvent>(Channel.UNLIMITED)
        // A live answer can arrive after history was captured but before its page reaches the phone.
        // Queue it behind that page. Dropping this session also cancels its unfinished first read.
        val job = scope.launch {
            m.prepare()
            for (e in ch) m.hears(e)
        }
        kept[row.id] = Kept(m, ch, job)
        return m
    }

    /** The session on screen changed (`null`: the list). */
    fun show(id: String?) {
        shownID = id
        sessions.shown = id
        requested = id
        reconcile()
    }

    /** Every bar session has its conversation; one that is neither on the bar nor on screen is let go, but for a private chat that is still there. */
    private fun reconcile() {
        pruneDeleted()
        val bar = barRows
        val keep = bar.map { it.id }.toMutableSet()
        shownID?.let { keep.add(it) }
        requested?.let { keep.add(it) }
        // A private chat's unsent words are in no draft store: its conversation is held for as long as the chat is.
        sessions.privates.forEach { keep.add(it.id) }
        val dropped = kept.keys.filter { it !in keep }
        for (id in dropped) kept.remove(id)?.let { it.events.close(); it.job.cancel(); it.model.blocks.close() }
        for (row in bar) if (row.id !in kept) makeModel(row)
        // The client keeps the bar's sessions followed whatever else is opened, and lets go of what was dropped.
        val barIds = bar.map { it.id }
        if (barIds != lastKept || dropped.isNotEmpty()) {
            lastKept = barIds
            client.keepFollowing(barIds)
            for (id in dropped) scope.launch { client.stopFollowing(id) }
        }
    }

    /** A session that is gone from the computer's list drops out of the person's own bar (never while the list is not read). */
    private fun pruneDeleted() {
        if (!edited || !sessions.loaded || sessions.loadFailed) return
        val known = sessions.sessions.map { it.id }.toSet()
        val keptIds = storedIDs.filter { it in known }
        if (keptIds != storedIDs) { storedIDs = keptIds; persist() }
    }

    // Live

    /**
     * Follows the engine's events: every one goes to every kept conversation, so a session that is not on screen is current
     * when it is switched to. The subscription is made as the coroutine starts.
     */
    fun start() {
        if (loop != null) return
        loop = scope.launch {
            val stream = client.events().produceIn(this)
            launch { client.code.controls.collect { c -> for (id in sessions.hold(c, computer)) this@TabBarModel.apply(EngineEvent.SessionRemoved(id)) } }
            if (!sessions.loaded) sessions.load()
            reconcile()
            for (event in stream) this@TabBarModel.apply(event)
        }
    }
    fun stop() { loop?.cancel(); loop = null }

    fun apply(event: EngineEvent) {
        val reconnecting = sessions.connection != ConnectionState.Connected
        sessions.apply(event)
        if (event is EngineEvent.EventsMissed ||
            (event is EngineEvent.Connection && event.state == ConnectionState.Connected && (reconnecting || sessions.loadFailed))) {
            val before = sessions.sessions.filter { it.canDeleteFromCode }.map { it.id }.toSet()
            scope.launch {
                sessions.load()
                if (!sessions.loadFailed && sessions.connection == ConnectionState.Connected) {
                    for (id in before - sessions.sessions.map { it.id }.toSet()) apply(EngineEvent.SessionRemoved(id))
                    reconcile()
                }
            }
        }
        if (event is EngineEvent.SessionChanged) {
            val row = event.session
            // The person's icon stays until the session says it (or says anything once the computer accepted it).
            iconOverride[row.id]?.let { o -> if ((row.icon ?: "") == o || row.id in iconConfirmed) { iconOverride.remove(row.id); iconConfirmed.remove(row.id) } }
        } else if (event is EngineEvent.SessionRemoved) {
            draftStore?.setDraft("", hostID, event.id)
            iconOverride.remove(event.id)
            iconConfirmed.remove(event.id)
            if (edited && event.id in storedIDs) {
                storedIDs = storedIDs.filter { it != event.id }
                persist()
            }
        }
        for (k in kept.values) k.events.trySend(event)
        reconcile()
    }

    /**
     * The app came back to the front: dial the computer now. The client follows every session again from the last event it
     * heard in each, in one pass, and the conversations above hear what was missed.
     */
    suspend fun returnedToFront() {
        client.networkChanged()
        client.keepFollowing(barRows.map { it.id })
    }

    /** Drops what this computer's bar kept (unpair). */
    fun forgetAll() { store.clearAll(); storedIDs = emptyList(); edited = false }
}
