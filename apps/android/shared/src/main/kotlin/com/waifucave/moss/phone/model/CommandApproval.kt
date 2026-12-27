package com.waifucave.moss.phone.model

import com.waifucave.moss.phone.ui.phoneText

/**
 * How a bot's command that waited for the person stands (`CommandApprovalNote`, in a `note` event's `approval`), read in
 * the person's own words. The sentences are the desktop window's, word for word (`approvalNote()` in
 * apps/moss/src/main/engine.ts); a test reads that file and fails when its words change. The same keys serve both phone apps.
 */
data class CommandApproval(
    val outcome: Outcome,
    val exitCode: Int? = null,
    /** `bot` or `pause` (the bots were paused); anything else reads as the bot's own stop. */
    val stoppedBy: String? = null,
    /** The command's first line, as the engine sent it. */
    val command: String = "",
) {
    sealed interface Outcome {
        data object Allowed : Outcome
        data object Declined : Outcome
        data object Running : Outcome
        data object Finished : Outcome
        data object Stopped : Outcome
        data object TimedOut : Outcome
        data object CutOff : Outcome
        data object NotRun : Outcome
        data object Lapsed : Outcome
        /** An outcome this phone doesn't know (a newer engine's): the note is drawn as its label and words. */
        data class Other(val value: String) : Outcome
    }

    /** The bot's name, or "the bot" when unknown. */
    private fun name(who: String?) = who?.trim()?.takeIf { it.isNotEmpty() } ?: phoneText("the bot")

    /** The sentence for the person; `who` is the bot's name. `null` for an outcome this phone doesn't know. */
    fun sentence(who: String?): String? {
        val n = name(who)
        fun fill(template: String) = when (template) {
            Words.allowed -> phoneText(template, n)
            Words.stopped -> phoneText(template, n.replaceFirstChar { it.uppercase() })
            Words.finishedExit -> phoneText(template, exitCode?.toString() ?: phoneText("unknown"))
            else -> phoneText(template)
        }
        return when (outcome) {
            Outcome.Running -> fill(Words.running)
            Outcome.Allowed -> fill(Words.allowed)
            Outcome.Declined -> fill(Words.declined)
            Outcome.Finished -> fill(if (exitCode == 0) Words.finished else Words.finishedExit)
            Outcome.Stopped -> fill(if (stoppedBy == "pause") Words.stoppedPaused else Words.stopped)
            Outcome.TimedOut -> fill(Words.timedOut)
            Outcome.CutOff -> fill(Words.cutOff)
            Outcome.NotRun -> fill(Words.notRun)
            Outcome.Lapsed -> fill(Words.lapsed)
            is Outcome.Other -> null
        }
    }

    /** The command's first line with control characters turned into spaces, trimmed, shortened to 120 characters with "…"; `null` when nothing is left. */
    val commandLine: String?
        get() {
            val first = command.substringBefore('\n')
            // A run of control characters is one space, as on the desktop (`/[\u0000-\u001f\u007f]+/g`).
            val flat = first.replace(Regex("[\\u0000-\\u001f\\u007f]+"), " ").trim()
            if (flat.isEmpty()) return null
            return if (flat.length > 120) flat.take(119) + "…" else flat
        }

    /** The same eleven templates as the desktop. The slot holds the name or exit code. */
    object Words {
        const val running = "You allowed this command; it is running."
        const val allowed = "You allowed this command; {0} will run it."
        const val declined = "You declined this command."
        const val finished = "The command you allowed finished."
        const val finishedExit = "The command you allowed finished with exit {0}."
        const val stoppedPaused = "The command you allowed was stopped when the bots were paused."
        const val stopped = "{0} stopped the command you allowed."
        const val timedOut = "The command you allowed ran past its time limit and was ended."
        const val cutOff = "The command you allowed was cut off before it finished."
        const val notRun = "The command you allowed didn't run."
        const val lapsed = "The approval lapsed; the command didn't run."
        val all = listOf(running, allowed, declined, finished, finishedExit, stoppedPaused, stopped, timedOut, cutOff, notRun, lapsed)
    }
}
