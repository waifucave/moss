package com.waifucave.moss.phone.model

/**
 * The sessions the phone follows live (`session.attach`), in the order the oldest is let go when there are too many: the
 * least recently touched first. Following a session again (or touching one the tab bar keeps) moves it to the newest end, so
 * a bar session is never the one evicted while sessions the person only opened once are older. Not thread-safe: the caller
 * holds its own lock.
 */
class FollowSet(private val cap: Int = MAX_FOLLOWED) {
    companion object {
        /** The tab bar holds at most 16 sessions; the rest is room for the ones the person opens off the bar. */
        const val MAX_FOLLOWED = 32
    }

    private val seqs = LinkedHashMap<String, Long>()

    val size: Int get() = seqs.size
    operator fun contains(session: String): Boolean = session in seqs
    /** Oldest first. */
    val order: List<String> get() = seqs.keys.toList()
    fun lastSeq(session: String): Long? = seqs[session]

    /**
     * Follows `session` (or follows it again: it takes the newest place and keeps the larger seq). Returns the session let go
     * when this one made the set too big, else `null`.
     */
    fun follow(session: String, lastSeq: Long?): String? {
        val known = seqs.remove(session)
        seqs[session] = maxOf(known ?: 0L, lastSeq ?: 0L)
        if (seqs.size <= cap) return null
        val oldest = seqs.keys.first()
        seqs.remove(oldest)
        return oldest
    }

    /**
     * The tab bar keeps this session: it takes the newest place without being attached again (it already is). Says whether the
     * session was followed; one that was already let go is not brought back here (reading its page follows it again).
     */
    fun touch(session: String): Boolean {
        val seq = seqs.remove(session) ?: return false
        seqs[session] = seq
        return true
    }

    /** An event of a followed session was heard: its last seq moves up (its place does not change). */
    fun heard(session: String, seq: Long) {
        val known = seqs[session] ?: return
        if (seq > known) seqs[session] = seq
    }

    fun forget(session: String) { seqs.remove(session) }
    fun clear() = seqs.clear()

    /**
     * What the link coming back follows again: every followed session with the last seq heard of it, in one pass, in the
     * order they were followed. The count is `size`: none twice and none left out.
     */
    fun catchUp(): List<Pair<String, Long>> = seqs.entries.map { it.key to it.value }
}
