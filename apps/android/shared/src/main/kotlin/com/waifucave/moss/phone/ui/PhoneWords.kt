package com.waifucave.moss.phone.ui

import android.app.LocaleManager
import android.content.Context
import android.content.SharedPreferences
import android.os.Build
import android.os.LocaleList
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.waifucave.moss.phone.model.Card
import com.waifucave.moss.phone.model.CardOption
import com.waifucave.moss.phone.model.QUESTION_ROW
import org.json.JSONObject
import java.util.Locale

/** This app's words only. Messages, names, tool arguments and identifiers are never looked up. */
internal object PhoneWords {
    private const val KEY = "language"
    private val slots = Regex("""\{([0-9]+)\}""")
    private var preferences: SharedPreferences? = null
    private var japanese: Map<String, String> = emptyMap()
    private var system by mutableStateOf("en")
    var choice by mutableStateOf("system")
        private set

    fun resolve(preference: String, systemTag: String): String = when (preference) {
        "ja", "en" -> preference
        else -> if (Locale.forLanguageTag(systemTag).language == "ja") "ja" else "en"
    }

    val language get() = resolve(choice, system)
    val locale: Locale get() = when {
        choice == "system" && Locale.getDefault().language == language -> Locale.getDefault()
        language == "ja" -> Locale.JAPAN
        else -> Locale.US
    }

    fun bind(context: Context, systemTag: String) {
        val prefs = context.applicationContext.getSharedPreferences("moss.phone", Context.MODE_PRIVATE)
        if (prefs !== preferences) {
            preferences = prefs
            choice = prefs.getString(KEY, null) ?: "system"
            val entries = context.assets.open("locales/ja.json").bufferedReader().use { JSONObject(it.readText()) }
            japanese = entries.keys().asSequence().associateWith { entries.getString(it) }
        }
        if (Build.VERSION.SDK_INT >= 33) {
            // A selection in Android Settings supersedes a choice saved by an older app.
            // Once Android owns the preference, clearing it must follow the device again.
            val native = context.getSystemService(LocaleManager::class.java)?.applicationLocales
            if (native != null && !native.isEmpty) {
                choice = resolve("system", native[0].toLanguageTag())
                if (prefs.contains(KEY)) prefs.edit().remove(KEY).apply()
            } else if (!prefs.contains(KEY)) {
                choice = "system"
            }
        }
        system = systemTag
    }

    /** For what speaks while no window is open (a push): the language the app was left in. */
    fun ready(context: Context) { if (preferences == null) bind(context, Locale.getDefault().toLanguageTag()) }

    fun chooseInApp(context: Context, value: String) {
        if (Build.VERSION.SDK_INT >= 33) {
            context.getSystemService(LocaleManager::class.java)?.let { manager ->
                choice = value
                preferences?.edit()?.remove(KEY)?.apply()
                manager.applicationLocales = if (value == "system") LocaleList.getEmptyLocaleList() else LocaleList.forLanguageTags(value)
                return
            }
        }
        choose(value)
    }

    fun choose(value: String) {
        choice = if (value == "ja" || value == "en") value else "system"
        preferences?.edit()?.putString(KEY, choice)?.apply()
    }

    fun text(english: String, args: Array<out Any?>): String {
        val pattern = if (language == "ja") japanese[english] ?: english else english
        if (args.isEmpty()) return pattern
        // Replace slots in the pattern only. A name containing "{1}" or a percent sign is literal.
        return slots.replace(pattern) {
            val index = it.groupValues[1].toIntOrNull()
            if (index != null && index in args.indices) args[index].toString() else it.value
        }
    }
}

internal fun phoneText(english: String, vararg args: Any?): String = PhoneWords.text(english, args)

private val RATE = Regex("""(\$\d+(?:\.\d+)?) in · (\$\d+(?:\.\d+)?) out / 1M tokens""")
private val NOT_THERE = Regex("""(.+) isn't available with “(.+)”\. (.+)""")
/** What the environment says beside a model of the two clouds that run Claude: its price there, or that the chosen place doesn't have it. Any other line
 *  stays as it is said. */
internal fun modelWords(said: String): String {
    RATE.matchEntire(said)?.destructured?.let { (input, output) -> return phoneText("{0} in · {1} out / 1M tokens", input, output) }
    NOT_THERE.matchEntire(said)?.destructured?.let { (name, place, then) -> return phoneText("{0} isn't available with “{1}”.", name, phoneText(place)) + " " + phoneText(then) }
    return said
}

/** The local model's download says how far it is (`localFilesChoices` in the engine's settings list), so these lines hold numbers, or a folder: each is known by
 *  its fixed parts. */
private val DOWNLOAD_LINES = listOf(
    "On this environment, {0}",
    "Downloading, {0}% of {1}",
    "Goes on by itself, {0}% of {1}",
    "Paused, {0}% of {1}",
    "Off, with {0}% of {1} downloaded",
    "Download, {0}",
    "It needs 3 GB of free space, and there is {0}.",
    "It can't be saved in {0}. See whether that disk works and MOSS may write there.",
)

/** What the environment says on a card that asks to unlock its screen or about a question of macOS there, and of their rows in Settings: each line is known whole, by its fixed parts, and the
 *  names in it stay as they are. The one about "this session" stands before the one with a bot's name. */
private val UNLOCK_LINES = listOf(
    "Always allow counts for {0} on {1}. MOSS can then open programs and give them access to this Mac without asking you.",
    "{0} may answer macOS on {1} from now on. Choose the answer to this question yourself.",
    "macOS wants this pressed at the Mac itself. The question is still on {0}'s screen.",
    "macOS's question on {0} changed in the meantime.",
    "macOS's question on {0} is no longer open.",
    "Something lies over macOS's question on {0}.",
    "{0} is locked, with macOS's question behind the lock.",
    "MOSS can't tell whether the answer was pressed on {0}.",
    "Answer macOS on {0}?",
    "{0} wants the answer “{1}”.",
    "You chose Always allow on their card. They answer macOS's questions on {0} without asking you: MOSS can then open programs and give them access to this Mac. Passwords stay yours.",
    "Always allow counts for this session on {0}.",
    "Always allow counts for {0} on {1}.",
    "{0} needs {1}'s screen, and it is locked. MOSS types your password and locks {2} again when {3} is done.",
    "The password kept on {0} is no longer right. Nothing was typed. Enter it again.",
    "That isn't {0}'s password. Nothing was typed.",
    "{0}'s lock screen didn't look as expected, so nothing was typed. Unlock it yourself.",
    "{0} stayed locked. Unlock it yourself.",
    "Enter {0}'s password in MOSS on an environment or a phone.",
    "Unlock {0}?",
    "Kept on {0} alone. MOSS types it at the lock screen only for a bot or session you chose Always allow for.",
    "You chose Always allow on their card. They unlock {0} without asking you, and it is locked again when they are done. When you remove the last one, the password is deleted too.",
).map { line -> line to Regex(line.split(Regex("""\{\d\}""")).joinToString("(.+)") { Regex.escape(it) }) }
internal fun unlockWords(said: String): String {
    for ((line, pattern) in UNLOCK_LINES) pattern.matchEntire(said)?.let { return PhoneWords.text(line, it.groupValues.drop(1).toTypedArray()) }
    return phoneText(said)
}
internal val UNLOCK_ROWS = setOf("opensky:unlock", "opensky:unlock.who", "opensky:question.who")

/** A choice of one of the environment's settings, as this phone says it. */
internal fun choiceWords(setting: String, said: String): String {
    // Who may unlock a Mac, or answer macOS there: their names, and "Remove" with one.
    if (setting == "opensky:unlock.who" || setting == "opensky:question.who") return if (said.startsWith("Remove ")) phoneText("Remove {0}", said.removePrefix("Remove ")) else said
    if (setting != "model.localFiles") return phoneText(said)
    for (line in DOWNLOAD_LINES) {
        val fixed = line.replace("{1}", "{0}").split("{0}")
        if (said.length < fixed.first().length + fixed.last().length || !said.startsWith(fixed.first()) || !said.endsWith(fixed.last())) continue
        val values = said.substring(fixed.first().length, said.length - fixed.last().length).split(*fixed.drop(1).dropLast(1).ifEmpty { listOf("\u0000") }.toTypedArray(), limit = fixed.size - 1)
        if (values.size == fixed.size - 1) return PhoneWords.text(line, values.toTypedArray())
    }
    return phoneText(said)
}

/** What the engine writes on a card about a tool, with names in it: each line is known by its fixed parts (`packages/app-release/src/card-language.ts` says the
 *  same on the desktop). */
private val CARD_LINES = listOf(
    "{0} wants to spend money with {1} from {2} on {3}.", "{0} wants to spend money with {1} from {2}.",
    "{0} wants to use {1} from {2} on {3}.", "{0} wants to use {1} from {2}.",
    "Always: {0} may use {1} from {2} on {3}, whatever it is given", "Always: {0} may use {1} from {2}, whatever it is given",
    "One of your pictures goes to {0}.", "{0} of your pictures go to {1}.", "Use {0}?", "About \${0}", "From about \${0}",
    // Why the command reviewer has a card asked: a risk in MOSS's words, or a model's own sentence, which stays as it is.
    "The reviewer wrote: “{0}”",
    "It could delete or overwrite your files for good.",
    "It could send something of yours to others.",
    "It could read or change keys, passwords or sign-ins.",
    "It could spend money.",
    "It could change the system or its safety settings.",
    "It could run a program nobody has checked, or leave one running unseen.",
    "It could change what MOSS may do by itself.",
    "It could stop programs that are running.",
    "It could act through your other apps or the system.",
    "It would run a script whose content can't be seen here.",
    "It could change which commands git runs.",
    "It could change files outside the project.",
    "It isn't clear what it would do.",
    "It runs text that can't be read here.",
    "The reviewer didn't answer.",
)
private val QUOTE_PARTS = listOf("1 picture", "billed by tokens", "{0} pictures", "about \${0}", "from about \${0}", "{0} from {1}")
private val COUNTED = listOf("One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten")
private val ASKERS = setOf("A session of yours", "A coding agent", "your own sessions")

/** The names in [said] where it is [line], each between fixed parts that stand in it once: a name that holds one of them can't be told from the line. */
private fun namesIn(line: String, said: String): List<String>? {
    val fixed = line.split(Regex("""\{[0-9]\}"""))
    if (fixed.size == 1) return if (said == line) emptyList() else null
    if (said.length < fixed.first().length + fixed.last().length || !said.startsWith(fixed.first()) || !said.endsWith(fixed.last())) return null
    var rest = said.substring(fixed.first().length, said.length - fixed.last().length)
    val names = mutableListOf<String>()
    for (part in fixed.drop(1).dropLast(1)) {
        val at = rest.indexOf(part)
        if (at < 0 || rest.indexOf(part, at + 1) >= 0) return null
        names += rest.substring(0, at); rest = rest.substring(at + part.length)
    }
    return (names + rest).takeIf { all -> all.none { it.isEmpty() } }
}
private fun saidAs(lines: List<String>, said: String): String? = lines.firstNotNullOfOrNull { line ->
    namesIn(line, said)?.let { names ->
        PhoneWords.text(line, names.map { n -> COUNTED.indexOf(n).takeIf { it >= 0 && line.startsWith("{0} of your") }?.let { "${it + 1}" } ?: if (n in ASKERS) phoneText(n) else n }.toTypedArray())
    }
}

/** A sentence the engine wrote for a card, as this phone says it; one it doesn't know stays as it came. */
internal fun cardWords(said: String): String = if (PhoneWords.language != "ja") said else saidAs(CARD_LINES, said) ?: said

/** A row of what a call costs: the engine's price, and what MOSS Pictures says of it, piece by piece. Any other row is as it came. */
internal fun cardRowWords(label: String, value: String): Pair<String, String> = when {
    PhoneWords.language != "ja" -> label to value
    label == "Price" -> phoneText(label) to (saidAs(CARD_LINES, value) ?: phoneText(value))
    label.endsWith(" says") -> PhoneWords.text("{0} says", arrayOf(label.removeSuffix(" says"))) to (if (label != "MOSS Pictures says") value else value.split(" · ").joinToString(" · ") { saidAs(QUOTE_PARTS, it) ?: it })
    else -> label to value
}

/** A button of macOS's own question (`QUESTION_BUTTON_ID` in the engine's protocol) keeps macOS's word for it, in any language. */
internal fun Card.phoneLabelOf(option: CardOption): String = if (ofMacOS(option)) option.label else option.phoneLabel

/** One of macOS's own buttons, on a card about a question of macOS; the card's other answers are MOSS's. */
internal fun Card.ofMacOS(option: CardOption): Boolean = accessRow == QUESTION_ROW && Regex("b[0-5]").matches(option.id)

/** Only the app's own controls are translated, and only for the corresponding kind of answer. */
internal val CardOption.phoneLabel: String
    get() = when (kind) {
        CardOption.Kind.approve -> if (label in listOf("Allow", "Allow once", "Always", "Always allow", "Approve", "Confirm", "Continue", "Yes", "Unlock", "Unlock once")) phoneText(label) else label
        CardOption.Kind.deny -> if (label in listOf("Deny", "Refuse", "No", "Not now", "Cancel", "Don’t unlock", "Reject")) phoneText(label) else label
        CardOption.Kind.other -> label
    }
