package com.waifucave.moss.phone.vm

/** The clock what comes in a conversation is timed by, in ms; a test puts its own in. */
internal object Uptime {
    var now: () -> Long = { System.nanoTime() / 1_000_000 }
}

/**
 * What a bot's thinking bubble says, and when. A step stands at least [READS] once it is written; of the ones that come faster only the
 * newest is shown.
 * A message takes the bubble at once, whatever it says, and the next bubble comes only when nothing has come for [SOON]: a bot that
 * just writes on has none. Pure: the clock (ms) goes in, when to look again comes out; nothing is due while it stands. The desktop's
 * `thinkingLine.ts` and the iPhone's `ThinkingBubble.swift` hold the same rules.
 */
class ThinkingLine {
    /** The words that stand in the bubble; none: there is no bubble. */
    var shown: String? = null
        private set
    private var newest: String? = null
    private var since = 0L
    private var quietUntil = 0L

    /** The newest step there is; none once the bot answered. */
    fun step(words: String?, now: Long): Long? { newest = words; return look(now) }
    /** A message came: it was the bubble. */
    fun said(now: Long): Long? { shown = null; quietUntil = now + SOON; return look(now) }

    /** What stands at [now] is in [shown]; returned: how long until it changes by itself. */
    fun look(now: Long): Long? {
        val words = newest
        if (words == null) { shown = null; return null }
        if (shown == words) return null
        val due = if (shown == null) quietUntil else since + READS
        if (now < due) return due - now
        since = now + com.waifucave.moss.phone.ui.WrittenStep.takes(shown?.length ?: 0, words.length).toLong()
        shown = words
        return null
    }

    companion object {
        const val READS = 700L
        /** Longer than any pause between two bubbles: none stands between them. */
        const val SOON = (BubblePace.PAUSE * BubblePace.LONG).toLong() + 50
    }
}
