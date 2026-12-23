package com.waifucave.moss.phone.vm

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.waifucave.moss.phone.model.ChatMessage
import com.waifucave.moss.phone.model.EarlierShown
import com.waifucave.moss.phone.model.MessageRole
import kotlinx.coroutines.CancellationException

/**
 * What is new to the person in a coding session, as on the desktop (`fresh.tsx`) and the iPhone: the line "New" stands before the first thing
 * that came since they last saw the end, and the way down counts the answers they haven't read. How far they have seen the session is the
 * session's own (`SessionRow.seen`), so every device agrees; what they read past that is this visit's.
 */
class FreshMarks {
    /** A row of the conversation. `seq`: its place in the log; `null` for one that has none of its own (a thinking block). */
    data class Row(val id: String, val seq: Long?, val mine: Boolean = false, val reply: Boolean = false) {
        companion object {
            fun of(m: ChatMessage) = Row(
                m.rowId, EarlierShown.seqOfMessage(m.id)?.takeUnless { EarlierShown.isShown(it) }, m.role == MessageRole.user,
                // The session's own answers: another agent's report has a title.
                m.role == MessageRole.agent && m.title == null && (m.files.isNotEmpty() || m.text.isNotBlank()))
        }
    }
    /** `line`: the row the line stands before. `count`: the answers not read yet; `next`: the first new row. */
    data class Shown(val line: String? = null, val count: Int = 0, val next: String? = null)

    private var opened = false
    /** Seen to here: the end as it was when they last looked at it. */
    private var end = -1L
    /** Read to here since: the last row that came into view. */
    private var read = -1L
    /** The person's own last message. */
    private var wrote = -1L
    /** What `end` was as something new came: the line stands after it. */
    private var line: Long? = null
    /** What they looked at the end of here, and what of it was told. */
    private var looked = -1L
    private var told = -1L

    fun settle(rows: List<Row>, seen: Long?, atEnd: Boolean) {
        val newest = rows.mapNotNull { it.seq }.maxOrNull() ?: return
        val own = rows.filter { it.mine }.mapNotNull { it.seq }.maxOrNull() ?: -1
        val known = maxOf(seen ?: -1, told)
        if (!opened) {
            opened = true
            // Opened for the first time (or an older environment, which doesn't keep it): nothing is marked.
            end = if (known < 0) newest else known
            read = end; wrote = own
            line = end.takeIf { first(rows, it) >= 0 }
        }
        // They wrote, or saw more of it on another device: what was marked is behind them.
        val beyond = maxOf(known, if (own > wrote) own else -1)
        wrote = maxOf(wrote, own)
        if (beyond > end) { end = beyond; read = maxOf(read, beyond); line = null }
        if (atEnd) { end = newest; read = newest; looked = newest }
        else if (first(rows, end) >= 0) line = end
    }

    /** A row came into view. */
    fun sees(seq: Long) { if (opened) read = maxOf(read, seq) }

    /** What is to be told now, once. */
    fun tells(seen: Long?): Long? {
        if (looked <= maxOf(told, seen ?: -1)) return null
        told = looked
        return looked
    }
    /** It didn't go: it is told again. */
    fun untold(upTo: Long) { if (told == upTo) told = -1 }
    /** The visit is over: the next one begins from what was seen. */
    fun leaves() { opened = false; line = null; looked = -1 }

    fun shown(rows: List<Row>, hasEarlier: Boolean): Shown {
        if (!opened) return Shown()
        val stands = line
        // With the pages before it not read yet, the line's place isn't known.
        val placed = stands != null && (!hasEarlier || rows.any { (it.seq ?: Long.MAX_VALUE) <= stands })
        return Shown(if (placed) rows.getOrNull(first(rows, stands!!))?.id else null,
            rows.count { it.reply && (it.seq ?: -1) > read }, rows.getOrNull(first(rows, read))?.id)
    }

    /** The first row that came after `seq`, never the person's own; one with no place of its own that stands right before it came with it. */
    private fun first(rows: List<Row>, seq: Long): Int {
        var i = rows.indexOfFirst { !it.mine && (it.seq ?: -1) > seq }
        while (i > 0 && rows[i - 1].seq == null && !rows[i - 1].mine) i--
        return i
    }
}

/** The marks of one open coding session, and the telling of what was seen. */
class SessionFresh(seen: Long?, private val tell: suspend (Long) -> Unit) {
    var shown by mutableStateOf(FreshMarks.Shown())
        private set
    /** How far the person has seen the session, as the environment says it. */
    private var seen = seen
    private val marks = FreshMarks()
    private var rows: List<FreshMarks.Row> = emptyList()
    private var hasEarlier = false
    private var here = false
    /** The last row in view: read once the person has the conversation before them. */
    private var inView = -1L

    /** The conversation as it stands: `here`, the person has it before them; `atEnd`, at its end. */
    fun look(messages: List<ChatMessage>, hasEarlier: Boolean, here: Boolean, atEnd: Boolean) {
        rows = messages.map(FreshMarks.Row::of)
        this.hasEarlier = hasEarlier
        this.here = here
        marks.settle(rows, seen, here && atEnd)
        if (here) marks.sees(inView)
        draw()
    }
    /** The environment says how far it was seen, on any device. */
    fun saw(upTo: Long?) {
        if (upTo == null || upTo <= (seen ?: -1)) return
        seen = upTo
        if (rows.isEmpty()) return
        marks.settle(rows, seen, atEnd = false)
        draw()
    }
    /** A row came into view. */
    fun sees(seq: Long) {
        inView = seq
        if (!here) return
        marks.sees(seq)
        draw()
    }
    /** Tells what they looked at the end of, if it wasn't yet: once the work is done, or as they leave. */
    suspend fun say() {
        val upTo = marks.tells(seen) ?: return
        try { tell(upTo) } catch (e: CancellationException) { marks.untold(upTo); throw e } catch (e: Exception) { marks.untold(upTo) }
    }
    /** The conversation is left. */
    fun leaves() { marks.leaves(); rows = emptyList(); inView = -1; draw() }

    private fun draw() { shown = marks.shown(rows, hasEarlier) }
}
