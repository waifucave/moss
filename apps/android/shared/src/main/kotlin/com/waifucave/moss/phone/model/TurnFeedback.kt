package com.waifucave.moss.phone.model

/** The activity feed is authoritative. A numbered live turn end is the fallback on an older host. */
class TurnFeedback {
    private val last = mutableMapOf<String, BotActivity>()
    private val ended = mutableMapOf<String, Long>()
    @Synchronized fun snapshot(): List<BotActivity> = last.values.toList()
    @Synchronized fun reset() { last.clear(); ended.clear() }
    @Synchronized fun activity(row: BotActivity, live: Boolean): Boolean {
        val old = last[row.id]
        if (old != null && (old.since > row.since || old == row)) return false
        last[row.id] = row
        return live && row.mood == BotMood.done && old?.mood in
            setOf(BotMood.thinking, BotMood.working, BotMood.listening, BotMood.asking)
    }
    @Synchronized fun turn(subject: String, session: String, seq: Long): Boolean {
        if (subject in last || EarlierShown.isShown(seq) || seq <= (ended[session] ?: 0L)) return false
        ended[session] = seq
        return true
    }
}
