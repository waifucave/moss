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

/** Only the app's own controls are translated, and only for the corresponding kind of answer. */
internal val CardOption.phoneLabel: String
    get() = when (kind) {
        CardOption.Kind.approve -> if (label in listOf("Allow", "Allow once", "Always", "Always allow", "Approve", "Confirm", "Continue", "Yes", "Unlock", "Delete")) phoneText(label) else label
        CardOption.Kind.deny -> if (label in listOf("Deny", "Refuse", "No", "Not now", "Cancel", "Don’t unlock", "Reject", "Keep")) phoneText(label) else label
        CardOption.Kind.other -> label
    }
