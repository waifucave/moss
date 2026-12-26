package com.waifucave.moss.phone.client

import com.waifucave.moss.phone.model.EarlierShown

/**
 * A page of a session's log, read on back until it is of use: an engine's page is so many events, and hundreds of calls in a row hold nothing
 * the person is shown. With no `back`, until it holds a message; with one, until it reaches that place, so it joins what is shown there with
 * nothing missing between. Or to the log's beginning. But never on and on behind something to look at: after [MOST] pages what was read stands by
 * itself, and the person reads further back from there.
 */
object PageReach {
    /** 300 events, about a second and a half over a slow link. */
    const val MOST = 5

    /** [items]: oldest first, as in one page. */
    class Read<T>(val items: List<T>, val hasMore: Boolean, seq: (T) -> Long) {
        private val places = items.map(seq).filter { !EarlierShown.isShown(it) }
        /** Where the next page back ends: the oldest place in the log (a record shown as set aside has one of its own, past every place). */
        val low: Long? = places.minOrNull() ?: items.minOfOrNull(seq)
        /** The newest place in the log it holds. */
        val high: Long? = places.maxOrNull()
    }

    /** [page] reads one page that ends before a place (`null`: the newest). [said]: a message; [drawn]: anything the person is shown. */
    suspend fun <T> read(from: Long?, back: Long?, seq: (T) -> Long, said: (T) -> Boolean, drawn: (T) -> Boolean, page: suspend (Long?) -> Read<T>): Read<T> {
        val first = page(from)
        val parts = ArrayDeque(listOf(first.items))
        var low = first.low
        var hasMore = first.hasMore
        var found = back == null && first.items.any(said)
        var pages = 1
        var something = first.items.any(drawn)
        while (hasMore) {
            val at = low ?: break
            if (if (back != null) at <= back + 1 else found) break
            if (pages >= MOST && something) break
            val older = page(at)
            pages++
            hasMore = older.hasMore
            // (A page that goes no further back would be read for ever.)
            val next = older.low?.takeIf { it < at } ?: break
            something = something || older.items.any(drawn)
            found = back == null && older.items.any(said)
            parts.addFirst(older.items)
            low = next
        }
        return Read(parts.flatten(), hasMore, seq)
    }
}
