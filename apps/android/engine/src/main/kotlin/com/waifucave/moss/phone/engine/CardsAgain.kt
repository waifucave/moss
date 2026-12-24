package com.waifucave.moss.phone.engine

import com.waifucave.moss.phone.model.Card

/**
 * The cards read again after events were missed (the core's `Lagged`): the engine's list of pending card ids against the ones this
 * client holds. A held one the list no longer names was settled meanwhile (resolved on the screens); a listed one not held is
 * fetched through the core (which checks it) and drawn.
 */
object CardsAgain {
    /** `again`: held already and still pending. */
    data class Plan(val gone: List<String>, val fetch: List<String>, val again: List<String> = emptyList())

    fun plan(held: Collection<String>, listed: List<String>): Plan {
        val named = listed.toSet()
        val have = held.toSet()
        return Plan(gone = held.filter { it !in named }, fetch = listed.filter { it !in have }.distinct(), again = held.filter { it in named })
    }

    /** Whether the screens have to be given the card again. The hash alone doesn't say: `away` is beside what it covers. */
    fun changed(old: Card?, now: Card): Boolean = old != now
}
