package com.waifucave.moss.phone.engine

/**
 * The cards read again after events were missed (the core's `Lagged`): the engine's list of pending card ids against the ones this
 * client holds. A held one the list no longer names was settled meanwhile (resolved on the screens); a listed one not held is
 * fetched through the core (which checks it) and drawn.
 */
object CardsAgain {
    data class Plan(val gone: List<String>, val fetch: List<String>)

    fun plan(held: Collection<String>, listed: List<String>): Plan {
        val named = listed.toSet()
        val have = held.toSet()
        return Plan(gone = held.filter { it !in named }, fetch = listed.filter { it !in have }.distinct())
    }
}
