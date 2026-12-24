package com.waifucave.moss.phone.model

/**
 * The sessions the phone follows live (`session.attach`), in the order the oldest is let go when there are too many: the
 * least recently used first. Following a session again moves it to the newest end. The tab bar's sessions are pinned: room is
 * made from the oldest that is not pinned (and never the one just followed), so a bar session is never let go for another
 * conversation. Not thread-safe: the caller holds its own lock.
 */
class FollowSet(private val cap: Int = MAX_FOLLOWED) {
    companion object {
        /** Twice the tab bar's 16: the bar's sessions (pinned) and the conversations the person opens beside them. */
        const val MAX_FOLLOWED = 32
    }

    private val seqs = LinkedHashMap<String, Long>()
    private var pinned: Set<String> = emptySet()

    val size: Int get() = seqs.size
    operator fun contains(session: String): Boolean = session in seqs
    /** Oldest first. */
    val order: List<String> get() = seqs.keys.toList()
    fun lastSeq(session: String): Long? = seqs[session]
    fun isPinned(session: String): Boolean = session in pinned

    /**
     * Follows `session` (or follows it again: it takes the newest place and keeps the larger seq). Returns the sessions let go
     * to make room, oldest first (none when there was room, or when everything else is pinned).
     */
    fun follow(session: String, lastSeq: Long?): List<String> {
        val known = seqs.remove(session)
        // A record the computer shows as set aside ([EarlierShown]) has no place in the log: never the seq followed from.
        seqs[session] = maxOf(known ?: 0L, lastSeq?.takeUnless { EarlierShown.isShown(it) } ?: 0L)
        val gone = ArrayList<String>()
        while (seqs.size > cap) {
            val oldest = seqs.keys.firstOrNull { it != session && it !in pinned } ?: break
            seqs.remove(oldest)
            gone.add(oldest)
        }
        return gone
    }

    /**
     * The tab bar's sessions (`sessions`, the last the newest): pinned against being let go, and each followed one takes the
     * newest place without being attached again (it already is). One not followed is not brought in here (reading its page
     * follows it).
     */
    fun pin(sessions: List<String>) {
        pinned = sessions.toSet()
        for (s in sessions) { val seq = seqs.remove(s); if (seq != null) seqs[s] = seq }
    }

    /** A conversation the bar let go of: no longer followed. Says whether it was followed and may be let go (a pinned one is kept). */
    fun stop(session: String): Boolean {
        if (session in pinned) return false
        return seqs.remove(session) != null
    }

    /** An event of a followed session was heard: its last seq moves up (its place does not change). */
    fun heard(session: String, seq: Long) {
        val known = seqs[session] ?: return
        if (EarlierShown.isShown(seq)) return
        if (seq > known) seqs[session] = seq
    }

    /**
     * Where following goes on behind the newest page, whose last event is at `pageSeq`: the newest place in the log read or heard. A page that ends on a
     * record shown as set aside is followed from that one: the computer knows how far back such a reader is. `null`: from now.
     */
    fun since(session: String, pageSeq: Long?): Long? = if (pageSeq != null && EarlierShown.isShown(pageSeq)) pageSeq else pageSeq?.let { seqs[session] }

    fun forget(session: String) { seqs.remove(session) }
    fun clear() { seqs.clear(); pinned = emptySet() }

    /**
     * What the link coming back follows again: every followed session with the last seq heard of it, in one pass, in the
     * order they were followed. The count is `size`: none twice and none left out.
     */
    fun catchUp(): List<Pair<String, Long>> = seqs.entries.map { it.key to it.value }
}
