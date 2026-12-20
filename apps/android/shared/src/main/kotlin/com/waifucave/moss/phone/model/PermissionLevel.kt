package com.waifucave.moss.phone.model

/**
 * The approval levels of a coding session, most careful first, in the desktop's own ids and words (the iPhone's `PermissionLevel`;
 * `plugins/moss/plugins/composer/client/strings.ts`). `session.setLevel` takes the id and `SessionView.level` carries it.
 */
enum class PermissionLevel(val id: String, val title: String, val detail: String) {
    ReadOnly("read-only", "Read only", "Looks around, never changes anything"),
    Ask("ask", "Ask before every action", "Asks before it does anything"),
    AskRisky("ask-risky", "Ask before risky actions", "Asks only before actions that could do harm"),
    AcceptEdits("accept-edits", "Ask before risky actions, edits allowed", "Edits files freely, asks for the rest"),
    Automatic("automatic", "Fully automatic", "Never asks; the fences still hold");

    /** The one level that asks once, plainly, before it applies (and then goes with `confirmed: true`). */
    val needsConfirmation: Boolean get() = this == Automatic

    companion object {
        /** The level a session's `level` names; `null` when it is absent or a value this phone doesn't know (a newer engine's). */
        fun of(id: String?): PermissionLevel? = values().firstOrNull { it.id == id }

        const val CONFIRM_TITLE = "Switch to fully automatic?"
        const val CONFIRM_BODY = "This session will run commands and change files without asking; the fences around your folders and secrets still hold."
        const val SHEET_TITLE = "How should actions be approved?"
        const val APPLIES_LATER = "Applies when this turn ends."
        const val UPDATE_LINE = "Update MOSS on the environment to change this here."
        const val CHANGE_FAILED = "That didn't work."
        /** What a model or effort change says when made during a turn. */
        const val TAKES_EFFECT_NEXT = "Takes effect from the next message."

        /** What the sheet says when the session carries no level this phone knows: it follows its computer's level, read only. */
        fun followsLine(computer: String?): String =
            if (computer.isNullOrEmpty()) "Follows your environment's level" else "Follows $computer's level"
    }
}
