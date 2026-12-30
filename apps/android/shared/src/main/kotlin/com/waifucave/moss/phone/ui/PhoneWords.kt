package com.waifucave.moss.phone.ui

import android.app.LocaleManager
import android.content.Context
import android.content.SharedPreferences
import android.os.Build
import android.os.LocaleList
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.waifucave.moss.phone.model.CardOption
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

/** A choice of one of the environment's settings, as this phone says it. */
internal fun choiceWords(setting: String, said: String): String {
    if (setting != "model.localFiles") return phoneText(said)
    for (line in DOWNLOAD_LINES) {
        val fixed = line.replace("{1}", "{0}").split("{0}")
        if (said.length < fixed.first().length + fixed.last().length || !said.startsWith(fixed.first()) || !said.endsWith(fixed.last())) continue
        val values = said.substring(fixed.first().length, said.length - fixed.last().length).split(*fixed.drop(1).dropLast(1).ifEmpty { listOf("\u0000") }.toTypedArray(), limit = fixed.size - 1)
        if (values.size == fixed.size - 1) return PhoneWords.text(line, values.toTypedArray())
    }
    return phoneText(said)
}

/** Only the app's own controls are translated, and only for the corresponding kind of answer. */
internal val CardOption.phoneLabel: String
    get() = when (kind) {
        CardOption.Kind.approve -> if (label in listOf("Allow", "Allow once", "Always", "Always allow", "Approve", "Confirm", "Continue", "Yes", "Unlock")) phoneText(label) else label
        CardOption.Kind.deny -> if (label in listOf("Deny", "Refuse", "No", "Not now", "Cancel", "Don’t unlock", "Reject")) phoneText(label) else label
        CardOption.Kind.other -> label
    }
