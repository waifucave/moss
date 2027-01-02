package com.waifucave.moss.phone.model

import com.waifucave.moss.phone.ui.TimeText
import com.waifucave.moss.phone.ui.phoneText
import java.time.Instant
import java.time.ZoneId
import kotlin.math.roundToInt

// The plans on the Usage page in the desktop's words and by its rules (plugins/moss/plugins/usage/src/model/usage.ts), as the iPhone's
// `PlanRows.swift`: the windows running now with their bars, the last known one with its age; a window that is over as it was read; an app never read.

/** One line of the plans. Without a [part] it has no bar: a window that is over, or an app never read. */
data class PlanRow(val title: String, val part: Double?, val status: String, val detail: String = "", val note: String? = null, val quiet: Boolean = false)

/** `usage.plans`: the windows running now; the last known ones that are over, and the apps that are there and whose plan was never read, neither of
 *  which an environment from before them tells. [waits]: the apps that wait for something; one never read is in [unread] too. */
data class PlansRead(val readings: List<PlanAmount>, val last: List<PlanAmount> = emptyList(), val unread: List<String> = emptyList(), val waits: List<PlanWait> = emptyList()) {
    /** The fullest window first, a stale one after the fresh ones, what everybody together uses after the person's own; then the windows that are over,
     *  the latest read first; then the apps that wait for something and those never read. None when nothing was read of any app and none waits. */
    internal fun rows(now: Long, zone: ZoneId = ZoneId.systemDefault()): List<PlanRow> {
        val waiting = waits.mapNotNull { w -> w.words(now)?.let { w.source to PlanRow(planSource(w.source), null, it, quiet = true) } }
        if (readings.isEmpty() && last.isEmpty() && waiting.isEmpty()) return emptyList()
        val running = readings.map { r ->
            val age = r.readAt?.let { now - it } ?: 0
            val stale = age > STALE
            val resets = r.reset?.takeIf { !stale && it > now }?.let { phoneText("Resets {0}", TimeText.relative(it, now)) }
            val read = r.readAt?.takeIf { age > AGED }?.let { phoneText("Read {0}", TimeText.relative(it, now)) }
            r to PlanRow(r.title, (r.percent / 100).coerceIn(0.0, 1.0), if (r.percent >= 100) phoneText("Limit reached") else phoneText("{0}% used", r.percent.roundToInt()),
                listOfNotNull(resets, read).joinToString(" · "), r.note.takeIf { !stale }, stale)
        }.sortedWith(compareBy({ it.second.quiet }, { it.first.window.startsWith("other:everyone") }, { -(it.second.part ?: 0.0) })).map { it.second }
        fun day(at: Long) = Instant.ofEpochMilli(at).atZone(zone).toLocalDate()
        // One that was read nobody knows when has no age to give: it is left out.
        val ended = last.filter { it.readAt != null }.sortedByDescending { it.readAt }.map { r ->
            val at = r.readAt!!
            val time = TimeText.divider(at, now, zone)
            PlanRow(r.title, null, if (day(at) == day(now)) phoneText("{0}% at {1}", r.percent.roundToInt(), time) else "${r.percent.roundToInt()}% · $time", quiet = true)
        }
        return running + ended + waiting.map { it.second } + unread.filter { id -> waiting.none { it.first == id } }.map { PlanRow(planSource(it), null, phoneText("Not read yet"), quiet = true) }
    }
    private companion object {
        /** A reading older than this is the last known one, and says its age. */
        const val AGED = 3_600_000L
        /** From here on it is quieter, and only its age is said. */
        const val STALE = 6 * AGED
    }
}

/** An app with nothing new to show, and why: `not-opened`, macOS still has to ask about it before its first start; `slow`, it ran out of time again and
 *  again and is asked again at [nextAt]. */
data class PlanWait(val source: String, val computer: String, val why: String, val nextAt: Long? = null) {
    /** As a sentence; none for a reason this app doesn't know. */
    internal fun words(now: Long): String? = when {
        why == "not-opened" -> phoneText("macOS asks about {0} before its first start. Open it once on {1}, then its usage shows here.", planSource(source), computer)
        why == "slow" && nextAt != null -> phoneText("{0} didn’t answer in time. MOSS asks it again {1}.", planSource(source), TimeText.relative(maxOf(nextAt, now + 60_000), now))
        else -> null
    }
}

/** One window of a plan. [readAt]: when it was read. */
data class PlanAmount(val source: String, val plan: String, val window: String, val percent: Double, val reset: Long? = null, val readAt: Long? = null, val note: String? = null) {
    /** "Codex · Pro · 5-hour"; without the plan where the app names none (the engine then gives the app's own id). */
    val title: String get() = listOfNotNull(planSource(source), plan.takeIf { it.isNotEmpty() && !it.equals(source, true) }?.large(), planWindow(window)).joinToString(" · ")
}

private fun String.large() = replaceFirstChar { it.uppercase() }

internal fun planSource(id: String) = when (id) {
    "private-chats" -> phoneText("Private chats")
    "moss" -> "MOSS"; "moss-cloud" -> "MOSS Cloud"; "codex" -> "Codex"; "claude-code" -> "Claude Code"; "opencode" -> "OpenCode"; "antigravity" -> "Antigravity"
    else -> id
}

/** A window by the engine's name for it: `five_hour`, `weekly_scoped:opus`, `other@1440`, `other:everyone, this month`. */
internal fun planWindow(name: String): String {
    val kind = name.lowercase().substringBefore(':')
    val scope = name.lowercase().substringAfter(':', "").ifEmpty { null }?.large()
    val title = when (kind) {
        "five_hour", "5h" -> phoneText("{0}-hour", 5)
        "weekly", "weekly_scoped", "7d", "week" -> phoneText("Weekly")
        "other@1440", "daily", "1d", "day" -> phoneText("Daily")
        "monthly", "30d", "month" -> phoneText("Monthly")
        "other" -> return scope ?: name
        else -> return name
    }
    return if (scope == null) title else "$title · $scope"
}
