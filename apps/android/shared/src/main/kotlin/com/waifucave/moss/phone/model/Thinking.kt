package com.waifucave.moss.phone.model

import kotlin.math.roundToLong

/**
 * One reasoning block of a coding session, as its quiet row reads it (the desktop's `ThinkingRow`): the engine's title (the
 * provider's own action or note, else the engine's rule-based one), "Thinking" while it runs or "Thought" once done when
 * there is none, the time it took once done, and its text behind a press. The phone never derives a title from the text.
 * A bot's conversation has no such rows.
 */
data class ThinkingBlock(
    val blockId: String,
    /** It still streams (`thinking_delta`); the closing block (`thinking_block`) replaces it. */
    val live: Boolean,
    val title: String? = null,
    /** The block's reasoning, on the closed block only. */
    val text: String = "",
    /** The provider kept the reasoning hidden. */
    val hidden: Boolean = false,
    /** The engine kept only the start of a long block. */
    val truncated: Boolean = false,
    val durationMs: Long? = null,
) {
    /** Whether the row shows as running: a live block in a turn that runs. A block whose turn ended without closing reads as done. */
    fun isRunning(turnRunning: Boolean): Boolean = live && turnRunning

    /** What the row says. */
    fun label(turnRunning: Boolean): String {
        val running = isRunning(turnRunning)
        val t = title?.trim()
        if (!t.isNullOrEmpty()) return if (running || durationMs == null) t else "$t · ${duration(durationMs)}"
        if (running) return RUNNING
        return durationMs?.let { doneFor(duration(it)) } ?: DONE
    }

    /** Whether a press opens it: done, and with text to show (or hidden, which says so). */
    fun canOpen(turnRunning: Boolean): Boolean = !isRunning(turnRunning) && (hidden || text.isNotBlank())

    /** What an opened row shows. */
    val body: String get() = text.trim().let { if (hidden || it.isEmpty()) HIDDEN else it }

    /**
     * What is held, with a newer event of the same block: the closing block replaces a live one (keeping the title it had when
     * the block names none); a live event updates a live one's title (absent: unchanged) and kind; anything after the block
     * closed changes nothing.
     */
    fun merged(newer: ThinkingBlock): ThinkingBlock {
        if (!live && newer.live) return this
        val base = if (newer.live) copy(hidden = newer.hidden) else newer
        return base.copy(title = newer.title ?: title)
    }

    companion object {
        const val RUNNING = "Thinking"
        const val DONE = "Thought"
        const val HIDDEN = "The provider kept this reasoning hidden."
        const val TRUNCATED = "Cut short: the rest was too long to keep."
        fun doneFor(duration: String) = "Thought it through · $duration"

        /** A block's row is one row by its block id, live and closed, on a page and heard (a live event's seq is not its own). */
        fun messageId(session: String, block: String) = "$session#thinking:$block"

        /** "12s", "3 min", "1 h 5 min": the desktop's. */
        fun duration(ms: Long): String {
            val minute = 60_000L
            val hour = 60 * minute
            if (ms < minute) return "${maxOf(1L, (ms / 1000.0).roundToLong())}s"
            if (ms < hour) return "${(ms.toDouble() / minute).roundToLong()} min"
            val h = ms / hour
            val m = ((ms - h * hour).toDouble() / minute).roundToLong()
            return if (m == 0L) "$h h" else "$h h $m min"
        }
    }
}
