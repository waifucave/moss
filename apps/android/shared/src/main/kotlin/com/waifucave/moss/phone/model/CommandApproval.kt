package com.waifucave.moss.phone.model

/**
 * How a bot's command that waited for the person stands (`CommandApprovalNote`, in a `note` event's `approval`), read in
 * the person's own words. The sentences are the desktop window's, word for word (`approvalNote()` in
 * apps/moss/src/main/engine.ts); a test reads that file and fails when its words change. They are kept here and nowhere else.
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
    private fun name(who: String?) = who?.trim()?.takeIf { it.isNotEmpty() } ?: "the bot"

    /** The sentence for the person; `who` is the bot's name. `null` for an outcome this phone doesn't know. */
    fun sentence(who: String?): String? = null

    /** The command's first line with control characters turned into spaces, trimmed, shortened to 120 characters with "…"; `null` when nothing is left. */
    val commandLine: String? get() = null

    /** The eleven sentences. `${who}` is the bot's name (or "the bot"), `${Who}` the same capitalised, `${exit}` the exit code (or "unknown"). */
    object Words {
        const val running = "You allowed this command; it is running."
        const val allowed = "You allowed this command; \${who} will run it."
        const val declined = "You declined this command."
        const val finished = "The command you allowed finished."
        const val finishedExit = "The command you allowed finished with exit \${exit}."
        const val stoppedPaused = "The command you allowed was stopped when the bots were paused."
        const val stopped = "\${Who} stopped the command you allowed."
        const val timedOut = "The command you allowed ran past its time limit and was ended."
        const val cutOff = "The command you allowed was cut off before it finished."
        const val notRun = "The command you allowed didn't run."
        const val lapsed = "The approval lapsed; the command didn't run."
        val all = listOf(running, allowed, declined, finished, finishedExit, stoppedPaused, stopped, timedOut, cutOff, notRun, lapsed)
    }
}
