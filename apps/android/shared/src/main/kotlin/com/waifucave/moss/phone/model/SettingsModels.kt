package com.waifucave.moss.phone.model

/**
 * The engine's one settings list (`settings.list`, `settings.choices`, `settings.set`, `settings_changed`).
 * Shapes and semantics match iOS `Models.swift` and `packages/protocol/src/settings-list.ts`.
 */
sealed class SettingValue {
    data class Bool(val value: Boolean) : SettingValue()
    data class Number(val value: Double) : SettingValue()
    data class Text(val value: String) : SettingValue()
    data object Null : SettingValue()

    val displayText: String
        get() = when (this) {
            is Bool -> if (value) "On" else "Off"
            is Number -> {
                if (value.isFinite() && value % 1.0 == 0.0 && value >= Long.MIN_VALUE.toDouble() && value <= Long.MAX_VALUE.toDouble()) {
                    value.toLong().toString()
                } else {
                    value.toString()
                }
            }
            is Text -> value
            Null -> "—"
        }

    val editableText: String
        get() = when (this) {
            Null -> ""
            else -> displayText
        }

    val choiceKey: String
        get() = when (this) {
            is Bool -> "b:$value"
            is Number -> "n:$value"
            is Text -> "s:$value"
            Null -> "null"
        }
}

/** A long choice list. [more]: it isn't all there is, and a value that isn't on it may be set too. */
data class SettingChoices(val choices: List<SettingChoice>, val more: Boolean = false)

data class SettingChoice(
    val value: SettingValue,
    val title: String,
    val confirm: Boolean = false,
    /** A few words beside it (a model's price). */
    val detail: String? = null,
    /** It can't be chosen now: why (a model the chosen place doesn't serve). */
    val off: String? = null,
) {
    val id: String get() = value.choiceKey
}

enum class SettingChange { yes, confirm, here, no }

sealed class SettingBelongs {
    data object Computer : SettingBelongs()
    data object Person : SettingBelongs()
    data class Bot(val id: String) : SettingBelongs()
}

enum class SettingKind { toggle, choice, number, text, secret, state }

data class SettingsEntry(
    val id: String,
    val section: String,
    val title: String,
    val help: String? = null,
    val apps: List<String>,
    val kind: String,
    val choices: List<SettingChoice>? = null,
    val choicesFrom: String? = null,
    val min: Double? = null,
    val max: Double? = null,
    /** Never populated on a `secret` entry. */
    val value: SettingValue? = null,
    /** For a `secret` entry: whether a key is stored on the environment. */
    val set: Boolean? = null,
    val belongs: SettingBelongs = SettingBelongs.Computer,
    val hereLine: String? = null,
    val change: SettingChange = SettingChange.no,
    val asOf: Long = 0L,
    val downloadBytes: Long? = null,
) {
    private val previousBotLevel get() = "The previous level is no longer available for bots. They now use Ask if risky."
    val helpInline get() = section == "telemetry" || (id == "computer.level" && help == previousBotLevel)

    /** Earlier environments can still send the five session choices. */
    fun forBotSettings(): SettingsEntry {
        if (id != "computer.level" || kind != "choice") return this
        val risky = SettingValue.Text("ask-risky")
        val automatic = SettingValue.Text("automatic")
        val old = value != risky && value != automatic
        return copy(value = if (old) risky else value, help = if (old) previousBotLevel else help,
            choices = choices?.mapNotNull { choice ->
                when (choice.value) {
                    risky -> choice.copy(title = "Ask if risky")
                    automatic -> choice.copy(confirm = true)
                    else -> null
                }
            })
    }

    val knownKind: SettingKind?
        get() = when (kind) {
            "toggle" -> SettingKind.toggle
            "choice" -> SettingKind.choice
            "number" -> SettingKind.number
            "text" -> SettingKind.text
            "secret" -> SettingKind.secret
            "state" -> SettingKind.state
            else -> null
        }

    fun shown(inApp: PhoneApp): Boolean {
        val tag = if (inApp == PhoneApp.moss) "moss" else "moss-code"
        return tag in apps
    }
}

data class SettingsComputerList(
    val computer: String,
    val device: String,
    val isSelf: Boolean,
    val online: Boolean,
    val older: Boolean = false,
    val asOf: Long? = null,
    val entries: List<SettingsEntry> = emptyList(),
)

/** An older MOSS that lacks the `settings.list` hello feature. */
class SettingsNotOffered : Exception("Update MOSS on this environment to view and change its settings here.")

/** A `settings.set` or `settings.choices` refusal, carrying the engine's exact words to show under the row. */
class SettingsRefused(val words: String) : Exception(words)
