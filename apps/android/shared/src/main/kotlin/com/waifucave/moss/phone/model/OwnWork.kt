package com.waifucave.moss.phone.model

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.roundToLong

/**
 * What a bot does by itself (`bot.looks`): its looks for something to do over the last 30 days, the newest first, and when it looks next. The same as the
 * iPhone's `OwnWork.swift` and the Mac's `OwnWork.tsx`.
 */
data class OwnWorkListing(val looks: List<OwnWorkLook>, val next: Long? = null) {
    /** A line of the list: one look, or the ones that found nothing between two of those. [id] of a fold: its oldest look (a new one may join at its front). */
    sealed class Line {
        abstract val id: Long
        data class One(val look: OwnWorkLook) : Line() { override val id get() = look.at }
        data class Quiet(val looks: List<OwnWorkLook>, val words: String) : Line() { override val id get() = looks.last().at }
    }

    /**
     * What it did, the newest first. Looks that came to nothing (nothing found, stopped at the limit, not finished) are folded; one that goes on, or the very
     * last one when it was stopped or didn't finish, stands by itself at the top.
     */
    val lines: List<Line> get() {
        val acted = looks.any { it.says }
        val out = mutableListOf<Line>()
        looks.forEachIndexed { i, look ->
            val before = out.lastOrNull()
            if (look.says || look.outcome == "running" || (i == 0 && look.end != OwnWorkLook.NOTHING)) out.add(Line.One(look))
            else if (before is Line.Quiet) out[out.lastIndex] = Line.Quiet(before.looks + look, words(before.looks.size + 1, acted))
            else out.add(Line.Quiet(listOf(look), words(1, acted)))
        }
        return out
    }

    private fun words(n: Int, acted: Boolean) =
        "Looked ${if (n == 1) (if (acted) "once more" else "once") else "$n ${if (acted) "more " else ""}times"}, nothing to do"

    companion object {
        /** "Next look around 6 PM", by the nearest hour. */
        fun nextWords(at: Long, now: Long, zone: ZoneId = ZoneId.systemDefault(), locale: Locale = Locale.getDefault(), whole24: Boolean = false): String {
            val hour = Instant.ofEpochMilli((at / 3_600_000.0).roundToLong() * 3_600_000).atZone(zone)
            val today = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
            val day = when (hour.toLocalDate()) { today -> ""; today.plusDays(1) -> "tomorrow "; else -> hour.format(DateTimeFormatter.ofPattern("EEE", locale)) + " " }
            return "Next look ${day}around ${hour.format(DateTimeFormatter.ofPattern(if (whole24) "HH:mm" else "h a", locale))}"
        }
    }
}

/** [outcome]: `running`, `nothing`, `did`, `stopped`, `failed`; one this build doesn't know reads as nothing. [found]: what it found to do; [said]: how what it then wrote begins. */
data class OwnWorkLook(val at: Long, val outcome: String, val found: String? = null, val said: String? = null) {
    /** It did something, or had written already when it was cut off. */
    val says: Boolean get() = outcome == "did" || said != null
    /** What came of it, in words. */
    val end: String get() = when (outcome) {
        "running" -> "Looking now"
        "stopped" -> "Stopped at its limit"
        "failed" -> "Didn’t finish"
        "did" -> "Done"
        else -> NOTHING
    }
    val line: String get() = found ?: end
    /** Under the line: what it wrote, or how it ended. */
    val under: String? get() = when {
        said != null -> "Wrote: $said"
        outcome == "did" -> "Done, without a message to you"
        found == null -> null
        else -> end
    }
    /** When it was, the same everywhere: "Today 4:26 PM", "Wed", "Dec 18". */
    fun day(now: Long, zone: ZoneId = ZoneId.systemDefault(), locale: Locale = Locale.getDefault(), whole24: Boolean = false): String {
        val then = Instant.ofEpochMilli(at).atZone(zone)
        val today: LocalDate = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
        return when {
            then.toLocalDate() == today -> "Today " + then.format(DateTimeFormatter.ofPattern(if (whole24) "HH:mm" else "h:mm a", locale))
            now - at < 6 * 86_400_000L -> then.format(DateTimeFormatter.ofPattern("EEE", locale))
            else -> then.format(DateTimeFormatter.ofPattern("MMM d", locale))
        }
    }
    companion object { const val NOTHING = "Nothing to do" }
}
