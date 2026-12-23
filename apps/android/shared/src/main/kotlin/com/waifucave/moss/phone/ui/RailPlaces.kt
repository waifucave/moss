package com.waifucave.moss.phone.ui

import com.waifucave.moss.phone.model.BotOrder

/** Where the side panel's bots stand, and where a held one would land: rows of one height under each other, a thin line under the
 *  pinned ones. Worked out over the list as it stood when the hold began, so nothing wanders while a bot is on its way. In pixels
 *  from the list's own start. */
internal data class RailPlaces(val count: Int, val pinned: Int, val row: Float, val gap: Float, val line: Float) {
    val lined get() = pinned in 1 until count
    data class Landing(val at: Int, val place: BotOrder.Place)

    fun middle(i: Int, pinned: Int = this.pinned) = i * (row + gap) + (if (lined && i >= pinned) line + gap else 0f) + row / 2

    fun landing(from: Int, y: Float): Landing {
        val at = (0 until count).count { it != from && y > middle(it) }
        val above = pinned - if (from < pinned) 1 else 0
        // Right at the line the line decides. With nobody pinned there is none, and nothing to join.
        val lineY = pinned * (row + gap) + line / 2
        val top = at < above || (at == above && if (lined) y < lineY else pinned > 0 && from < pinned)
        return Landing(at, BotOrder.Place(top, if (top) at else at - above))
    }

    companion object {
        /** How fast the list moves on with the finger at `y`, `most` a second at the edge itself. */
        fun drift(y: Float, height: Float, reach: Float, most: Float) = when {
            y < reach -> -((reach - y) / reach).coerceAtMost(1f) * most
            y > height - reach -> ((y - height + reach) / reach).coerceAtMost(1f) * most
            else -> 0f
        }
    }
}
