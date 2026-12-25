package com.waifucave.moss.phone.model

/**
 * The approval levels of a coding session, most careful first, in the desktop's own ids and words (the iPhone's `PermissionLevel`;
 * `plugins/moss/plugins/composer/client/strings.ts`). `session.setLevel` takes the id and `SessionView.level` carries it.
 */
enum class PermissionLevel(val id: String, val title: String, val detail: String) {
    /** The session reads and writes a plan, and changes nothing until the person starts it. Its level is then `plan:` and the one it goes on with. */
    Plan("plan", "Plan", "Looks around and writes a plan; nothing changes until you start it"),
    ReadOnly("read-only", "Read only", "Looks around, never changes anything"),
    Ask("ask", "Ask before every action", "Asks before it does anything"),
    AskRisky("ask-risky", "Ask before risky actions", "Asks only before actions that could do harm"),
    AcceptEdits("accept-edits", "Ask before risky actions, edits allowed", "Edits files freely, asks for the rest"),
    Automatic("automatic", "Fully automatic", "Works without asking. MOSS's own agent can't open your secrets.");

    /** The one level that asks once, plainly, before it applies (and then goes with `confirmed: true`). */
    val needsConfirmation: Boolean get() = this == Automatic

    /**
     * The same levels in a chat, whose commands and changes stay in its own folder: they decide over its tools outside it
     * (the desktop's `CHAT_LEVEL_WORDS` and `chatLevels`).
     */
    fun title(chat: Boolean): String = if (!chat) title else when (this) {
        Plan, ReadOnly, Automatic -> title
        Ask -> "Ask before every tool"
        AskRisky, AcceptEdits -> "Ask when needed"
    }
    /** The level's line for one session: the engine's own for its agent, else the level's. */
    fun detail(chat: Boolean, notes: Map<String, String>): String = notes[id] ?: detail(chat)
    fun detail(chat: Boolean): String = if (!chat) detail else when (this) {
        ReadOnly -> "Reads what you send, never changes anything"
        Ask -> "Connectors, plugins and other apps ask each time"
        AskRisky, AcceptEdits -> "Connectors, plugins and other apps ask before anything risky"
        Plan -> detail
        Automatic -> "Works without asking. Your secrets stay closed."
    }

    companion object {
        /** The levels to choose from. "Edits allowed" is nothing of its own in a chat: it stands there only where it is the level. */
        fun choices(chat: Boolean, current: PermissionLevel?, /** The session's agent has a plan mode. */ plans: Boolean = false): List<PermissionLevel> =
            values().filter { (it != Plan || !chat && (plans || current == Plan)) && !(chat && it == if (current == AcceptEdits) AskRisky else AcceptEdits) }
        const val CONFIRM_CHAT = "This chat will use your connectors, plugins and other apps without asking. Your secrets and private files stay closed to it."
        /** The level a session's `level` names; `null` when it is absent or a value this phone doesn't know (a newer engine's). */
        fun of(id: String?): PermissionLevel? = values().firstOrNull { it.id == id?.substringBefore(':') }
        /** The level a session that plans goes on with once its plan is started; `null` when it doesn't plan. */
        fun then(id: String?): PermissionLevel? = if (of(id) == Plan) of(id?.substringAfter(':', ""))?.takeIf { it != Plan } else null

        const val CONFIRM_TITLE = "Switch to fully automatic?"
        const val CONFIRM_BODY = "This session will run commands and change files without asking. MOSS's own agent can't open your secrets or private files; another maker's agent may."
        /** The question over the levels, and what its "Learn more" opens in place (the iPhone's words). */
        fun question(chat: Boolean): String = "What may this ${if (chat) "chat" else "session"} do without asking?"
        /** What fully automatic comes to for an agent of another maker. */
        const val OWN_MODE_LINE = "At fully automatic another maker's agent works in its own mode that asks nothing: your read rules and Always block then hold for MOSS's own tools alone."
        fun more(chat: Boolean): String =
            "This is for this ${if (chat) "chat" else "session"} alone: your other ${if (chat) "chats and " else ""}sessions keep theirs. You still get a card for whatever it asks about.${if (chat) "" else " $OWN_MODE_LINE"}"
        const val APPLIES_LATER = "Applies when this turn ends."
        const val UPDATE_LINE = "Update MOSS on the environment to change this here."
        const val CHANGE_FAILED = "That didn't work."
        /** What a model or effort change says when made during a turn. */
        const val TAKES_EFFECT_NEXT = "Takes effect from the next message."

        /** What the sheet says when the session carries no level this phone knows: it follows its computer's level, read only. */
        fun followsLine(computer: String?): String =
            if (computer.isNullOrEmpty()) "Same as your environment" else "Same as $computer"
    }
}
