package com.waifucave.moss.phone.ui

import android.content.Context
import com.waifucave.moss.phone.model.Told
import com.waifucave.moss.phone.model.Warning
import java.time.LocalDate
import java.time.Month
import java.time.format.DateTimeFormatter
import java.util.Locale

/** The engine's own word for it, which names its sentences in [NoticeCatalog]. */
internal val Warning.code: String get() = when (this) {
    Warning.internet -> "waiting_for_internet"
    Warning.localModel -> "local_model"
    Warning.allowance -> "waiting_for_allowance"
    Warning.plan -> "plan"
    Warning.modelEnded -> "model_ended"
}

private val slot = Regex("\\{\\d\\}")

/** What a bot can't say itself, in the person's language: the engine's sentence is known by its fixed parts, and a name or a time between them is taken over.
 *  One this build doesn't know stays as it came. */
internal fun PhoneWords.notice(code: String?, message: String): String {
    if (language != "ja") return message
    for (pattern in NoticeCatalog.patterns[code].orEmpty()) {
        val says = Regex(pattern.split(slot).joinToString("(.+?)") { Regex.escape(it) })
        val values = says.matchEntire(message)?.groupValues?.drop(1) ?: continue
        return phoneText(pattern, *values.map { timeWords(it) }.toTypedArray())
    }
    return message
}

/** What the engine tells by itself, by its key and the names in it. An engine that sends no key, or one this build doesn't know: by the sentence. */
internal fun PhoneWords.told(told: Told?, message: String, code: String? = null): String {
    val (english, names) = NoticeCatalog.told[told?.key]?.takeIf { language == "ja" } ?: return notice(code, message)
    // What stands for a name can be a sentence too (where a file was put away from).
    return phoneText(english, *names.map { n -> told?.names?.get(n).orEmpty().let { if (' ' in it) timeWords(phoneText(it)) else it } }.toTypedArray())
}

/** The engine's words for a time: "tomorrow at 01:00", "1 January", "Thu, 1 Jan 2026, 18:00". */
private fun PhoneWords.timeWords(said: String): String {
    Regex("tomorrow at (\\d\\d:\\d\\d)").matchEntire(said)?.let { return phoneText("tomorrow at {0}", it.groupValues[1]) }
    val whole = Regex("[A-Z][a-z]+, (\\d{1,2}) ([A-Z][a-z]{2})[a-z]? \\d{4}, (\\d\\d:\\d\\d)").matchEntire(said)
    val (day, name) = whole?.groupValues?.drop(1) ?: Regex("(\\d{1,2}) ([A-Z][a-z]+)").matchEntire(said)?.groupValues?.drop(1) ?: return said
    val month = Month.entries.firstOrNull { if (whole != null) it.name.startsWith(name, ignoreCase = true) else it.name.equals(name, ignoreCase = true) } ?: return said
    val date = runCatching { LocalDate.of(2024, month, day.toInt()) }.getOrNull() ?: return said
    return DateTimeFormatter.ofPattern("M月d日", Locale.JAPAN).format(date) + whole?.let { " " + it.groupValues[3] }.orEmpty()
}

/** Only a card outside a conversation has a question for a title. */
fun alertTitle(context: Context, title: String, loose: Boolean): String {
    PhoneWords.ready(context)
    if (!loose || PhoneWords.language != "ja") return title
    NoticeCatalog.headings[title]?.let { return it }
    for ((start, end, pattern) in NoticeCatalog.named) {
        if (title.startsWith(start) && title.endsWith(end) && title.length > start.length + end.length)
            return pattern.replace("{a}", title.substring(start.length, title.length - end.length))
    }
    return title
}

/** A push's body: MOSS's own words come with their [key] and are said in the app's language, a bot's have none and stay. */
fun alertBody(context: Context, key: String?, body: String): String {
    PhoneWords.ready(context)
    return if (key == null) body else PhoneWords.told(Told(key), body)
}
