package com.waifucave.moss.phone.model

/**
 * Which rows of a list stand under which: one that stands under another of the list follows it, a step further in. A pinned one stands by itself, and one
 * whose session isn't in the list (archived, deleted, filtered away) stands at the top level, so none is out of sight.
 */
class SessionNest(rows: List<SessionRow>) {
    val tops: List<SessionRow>
    private val below = mutableMapOf<String, MutableList<SessionRow>>()
    private val steps = mutableMapOf<String, Int>()

    init {
        val byId = rows.associateBy { it.id }
        fun upper(row: SessionRow) = if (row.pinned) null else row.standsUnder?.let(byId::get)
        tops = rows.filter { row ->
            // Two environments can hold a round between them for a moment: whatever leads into it stands at the top.
            val seen = mutableSetOf(row.id)
            var at = upper(row)
            var round = false
            while (at != null && !round) {
                round = !seen.add(at.id)
                at = upper(at)
            }
            val over = upper(row)
            if (over == null || round) true
            else {
                below.getOrPut(over.id) { mutableListOf() } += row
                steps[row.id] = seen.size - 1
                false
            }
        }
    }

    /** [rows], each followed by what stands under it. */
    fun opened(rows: List<SessionRow>): List<SessionRow> = rows.flatMap { listOf(it) + opened(below[it.id].orEmpty()) }
    /** How many steps in a row stands. */
    fun depth(row: SessionRow): Int = steps[row.id] ?: 0
}
