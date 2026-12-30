package com.waifucave.moss.phone.model

import com.waifucave.moss.phone.ui.PhoneWords
import com.waifucave.moss.phone.ui.phoneText
import org.json.JSONObject
import java.text.DateFormat
import java.text.DateFormatSymbols
import java.time.Instant
import java.util.Calendar
import java.util.Date
import java.util.Locale

/**
 * When a routine runs, as a person sets it. The engine keeps one line (`every 6h`, or the five fields of cron); the two plain forms a
 * phone offers are read from it and written back to it, and any other line stays as it is, to be edited as text. The iPhone's
 * `RoutineSchedule` reads and writes the same lines.
 */
sealed class RoutineSchedule {
    enum class Unit(val letter: Char, private val one: String) {
        minutes('m', "minute"), hours('h', "hour"), days('d', "day");
        fun words(n: Int) = if (n == 1) one else "$n ${one}s"
    }
    data class Every(val count: Int, val unit: Unit) : RoutineSchedule()
    /** Days as the engine counts them: 0 is Sunday. */
    data class At(val hour: Int, val minute: Int, val days: Set<Int>) : RoutineSchedule()
    /** One moment: it runs then, once, and goes from the list. */
    data class Once(val at: Long) : RoutineSchedule()
    data class Written(val line: String) : RoutineSchedule()

    /** The line the engine keeps. */
    val spec: String get() = when (this) {
        is Every -> "every $count${unit.letter}"
        is At -> "$minute $hour * * " + when (days) { EVERY_DAY -> "*"; WEEKDAYS -> "1-5"; else -> days.sorted().joinToString(",") }
        is Once -> "at ${Instant.ofEpochMilli(at / 1000 * 1000)}"
        is Written -> line.trim()
    }
    val complete: Boolean get() = when (this) { is Every -> count > 0; is At -> days.isNotEmpty(); is Once -> at > System.currentTimeMillis(); is Written -> spec.isNotEmpty() }

    /** The same in words; a line of any other form is shown as it is written. */
    fun words(locale: Locale = PhoneWords.locale, zone: String? = null): String = when (this) {
        is Every -> when (unit) {
            Unit.minutes -> if (count == 1) phoneText("Every minute") else phoneText("Every {0} minutes", count)
            Unit.hours -> if (count == 1) phoneText("Every hour") else phoneText("Every {0} hours", count)
            Unit.days -> if (count == 1) phoneText("Every day") else phoneText("Every {0} days", count)
        }
        is At -> {
            val names = DateFormatSymbols.getInstance(locale).shortWeekdays
            val which = when (days) {
                EVERY_DAY -> phoneText("Every day"); WEEKDAYS -> phoneText("Weekdays"); setOf(0, 6) -> phoneText("Weekends")
                else -> days.sortedBy { (it + 6) % 7 }.joinToString(if (locale.language == "ja") "、" else ", ") { names[it + 1] }
            }
            phoneText("{0} at {1}", which, clock(hour, minute, locale))
        }
        is Once -> phoneText("Once, {0}", DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT, locale).apply { if (zone != null) timeZone = java.util.TimeZone.getTimeZone(zone) }.format(Date(at)))
        is Written -> line
    }

    companion object {
        val EVERY_DAY = (0..6).toSet()
        val WEEKDAYS = (1..5).toSet()
        fun clock(hour: Int, minute: Int, locale: Locale = Locale.getDefault()): String =
            DateFormat.getTimeInstance(DateFormat.SHORT, locale).format(Calendar.getInstance().apply { set(2001, 0, 1, hour, minute, 0) }.time)

        fun of(spec: String): RoutineSchedule {
            val line = spec.trim()
            Regex("every\\s+([0-9]{1,5})([mhd])").matchEntire(line)?.let { m ->
                val n = m.groupValues[1].toInt()
                if (n > 0) return Every(n, Unit.entries.first { it.letter == m.groupValues[2][0] })
            }
            val f = line.split(Regex("\\s+"))
            if (f.size == 5 && f[2] == "*" && f[3] == "*") {
                val minute = number(f[0], 0..59); val hour = number(f[1], 0..23); val days = days(f[4])
                if (minute != null && hour != null && days != null) return At(hour, minute, days)
            }
            // The engine keeps the moment itself, whatever the person's clock said.
            if (line.startsWith("at ")) runCatching { Instant.parse(line.drop(3).trim()) }.getOrNull()?.let { return Once(it.toEpochMilli()) }
            return Written(line)
        }
        private fun number(s: String, range: IntRange): Int? = s.takeIf { it.isNotEmpty() && it.all { c -> c in '0'..'9' } }?.toIntOrNull()?.takeIf { it in range }
        private fun days(field: String): Set<Int>? {
            if (field == "*") return EVERY_DAY
            val out = mutableSetOf<Int>()
            for (part in field.split(",")) {
                val ends = part.split("-").map { number(it, 0..7) ?: return null }
                if (ends.size > 2 || ends.first() > ends.last()) return null
                (ends.first()..ends.last()).forEach { out.add(it % 7) }
            }
            return out
        }
    }
}

/** Where a routine runs, as the engine names it, with what the person reads: the desktop has the same words. */
enum class RoutineThread(val title: String, val says: String) {
    main("In the chat", "Wakes {0} in your conversation, as a message would."),
    fork("On the side, knows the chat", "Starts as a copy of your conversation. {0} tells you only what matters."),
    new("On the side, starts fresh", "Starts with the words above alone. {0} tells you only what matters.");
    /** One this app doesn't know yet runs on its own. */
    companion object { fun of(name: String?) = name?.let { n -> entries.firstOrNull { it.name == n } ?: new } }
}

/** What the person changed on a routine; only that is sent (`routine.edit`). */
data class RoutinePatch(val name: String? = null, val schedule: String? = null, val instructions: String? = null, val paused: Boolean? = null, val thread: RoutineThread? = null,
                        /** Other values for the fields of a plugin's trigger; an empty one takes the field out. */ val trigger: Trigger? = null) {
    data class Trigger(val type: String, val fields: Map<String, String>)
    val isEmpty get() = this == RoutinePatch()
    val json: JSONObject get() = JSONObject().apply {
        name?.let { put("name", it) }; schedule?.let { put("schedule", it) }; instructions?.let { put("instructions", it) }; paused?.let { put("paused", it) }; thread?.let { put("thread", it.name) }
        trigger?.let { put("trigger", JSONObject().put("type", it.type).put("fields", JSONObject(it.fields))) }
    }
}

/** What starts a routine where a plugin's trigger does (`routine.get`): its text fields as the plugin describes them, and what stands in them. */
data class RoutineTrigger(val type: String, val title: String, val fields: Map<String, String>, val form: List<Field>,
                          /** What a field's value is called, where the value is an id; none from an older environment. */ val names: Map<String, String> = emptyMap(),
                          /** How it works now, in the plugin's words; none from an older environment. */ val note: String? = null) {
    /** What stands in the fields: a person's or a channel's name in place of its id. */
    val shown get() = fields + names
    data class Field(val key: String, val title: String, val required: Boolean = false, val example: String? = null, val max: Int? = null,
                     /** It has this one value or none: a switch. */ val only: String? = null) {
        companion object {
            fun of(f: JSONObject) = Field(f.getString("key"), f.getString("title"), f.optBoolean("required"), (f.opt("example") as? String), (f.opt("max") as? Number)?.toInt(), f.opt("only") as? String)
        }
    }
    companion object {
        /** Null where there is none, or in a form this app doesn't read: the rest of the routine can still be changed. */
        fun of(o: JSONObject?): RoutineTrigger? = o?.let { runCatching {
            val fields = it.getJSONObject("fields")
            val form = it.getJSONArray("form")
            RoutineTrigger(it.getString("type"), it.getString("title"), fields.keys().asSequence().associateWith(fields::getString), (0 until form.length()).map { Field.of(form.getJSONObject(it)) },
                it.optJSONObject("names")?.let { n -> n.keys().asSequence().associateWith(n::getString) }.orEmpty(), it.opt("note") as? String)
        }.getOrNull() }
    }
}

/** One thing beside a time that can start a routine (`routine.starts`): its fields, in its plugin's words. [WEBHOOK], a call of the routine's own web address, has none. */
data class RoutineStart(val type: String, val title: String, val form: List<RoutineTrigger.Field>, val connect: Connect? = null) {
    /** Its service has to be connected first. [card]: one of the Mac's own apps, which is connected on the environment alone. */
    data class Connect(val plugin: String, val name: String, val card: Boolean = false)
    companion object {
        const val WEBHOOK = "webhook"
        /** Null for one this app can't read: the others can still be used. */
        fun of(o: JSONObject): RoutineStart? = runCatching {
            val form = o.getJSONArray("form")
            RoutineStart(o.getString("type"), o.getString("title"), (0 until form.length()).map { RoutineTrigger.Field.of(form.getJSONObject(it)) },
                o.optJSONObject("connect")?.let { Connect(it.getString("plugin"), it.getString("name"), it.optBoolean("card")) })
        }.getOrNull()
    }
}
/** What can start a bot's routines beside a time, on the environment it runs on. */
data class RoutineStarts(val computer: String, val starts: List<RoutineStart>)

/** A routine with what it does, as its file has it now (`routine.get`). [trigger]: none from an environment from before 2026-12-28. */
data class RoutineText(val routine: PhoneRoutine, val instructions: String, val trigger: RoutineTrigger? = null,
                       /** One a call of its web address starts, and the address once there is one; its key never comes to a phone. */ val webhook: RoutineAddress? = null)
data class RoutineAddress(val url: String?) { override fun toString() = "RoutineAddress" }
