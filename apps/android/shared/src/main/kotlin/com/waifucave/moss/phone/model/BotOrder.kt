package com.waifucave.moss.phone.model

import com.waifucave.moss.phone.vm.BotRow

/** The person's own order of their bots, as their environment keeps it (`bot.order`): the pinned ones on top; the others by their
 *  last message until one is moved, from then on in this order, and a bot it doesn't name (a new one) at the end. The same rules
 *  as `packages/protocol/src/bot-order.ts`, held to the same cases (`packages/protocol/test/bot-order-cases.json`). */
data class BotOrder(val pinned: List<String> = emptyList(), val others: List<String>? = null) {
    /** `index` is counted without the bot itself. */
    data class Place(val pinned: Boolean, val index: Int)
    data class Arranged(val pinned: List<BotRow>, val others: List<BotRow>)

    fun arrange(rows: List<BotRow>): Arranged {
        val left = rows.toMutableList()
        fun take(ids: List<String>) = ids.mapNotNull { id -> left.firstOrNull { it.id == id }?.also { left.remove(it) } }
        val top = take(pinned)
        if (others == null) return Arranged(top, left.sortedWith(compareByDescending<BotRow> { it.lastAt }.thenBy { it.bot.name }))
        val placed = take(others)
        return Arranged(top, placed + left)
    }

    fun placing(id: String, at: Place, rows: List<BotRow>): BotOrder {
        val now = arrange(rows)
        val top = now.pinned.map { it.id }.filter { it != id }.toMutableList(); val rest = now.others.map { it.id }.filter { it != id }.toMutableList()
        val group = if (at.pinned) top else rest
        group.add(at.index.coerceIn(0, group.size), id)
        return BotOrder(top, rest)
    }

    /** Pin puts a bot last among the pinned, Unpin first among the others. Neither is a move. */
    fun pinning(id: String, pin: Boolean, rows: List<BotRow>): BotOrder {
        if (others != null) return placing(id, Place(pin, if (pin) Int.MAX_VALUE else 0), rows)
        val top = pinned.filter { it != id }
        return BotOrder(if (pin) top + id else top)
    }

    /** One place up or down (`by` -1 or 1); past the line under the pinned it is let go, or pinned. `null` where there is no further. */
    fun step(id: String, by: Int, rows: List<BotRow>): Place? {
        val now = arrange(rows)
        val i = now.pinned.indexOfFirst { it.id == id }
        if (i >= 0) return when {
            by > 0 && i == now.pinned.lastIndex -> Place(false, 0)
            i + by < 0 -> null
            else -> Place(true, i + by)
        }
        val j = now.others.indexOfFirst { it.id == id }
        return when {
            j < 0 -> null
            by < 0 && j == 0 -> if (now.pinned.isEmpty()) null else Place(true, now.pinned.size)
            j + by > now.others.lastIndex -> null
            else -> Place(false, j + by)
        }
    }
}
