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

    companion object {
        /** The one [row] stands under now, when it is there to stand under. */
        fun upper(row: SessionRow, rows: List<SessionRow>): SessionRow? =
            if (!row.nests || row.pinned) null else rows.firstOrNull { it.id == row.standsUnder && (it.nests || it.isBots && it.archived != true) }

        /** Those of the lists it can be put under, the last used first: not itself, and none that stands below it. */
        fun places(row: SessionRow, rows: List<SessionRow>): List<SessionRow> {
            if (!row.nests) return emptyList()
            val byId = rows.associateBy { it.id }
            fun below(one: SessionRow): Boolean {
                val seen = mutableSetOf<String>()
                var at: SessionRow? = one
                while (at != null && seen.add(at.id)) {
                    if (at.id == row.id) return true
                    at = at.standsUnder?.let(byId::get)
                }
                return false
            }
            return rows.filter { it.nests && it.isListed && !below(it) }.sortedWith(compareByDescending<SessionRow> { it.updatedAt }.thenBy { it.id })
        }
    }
}
