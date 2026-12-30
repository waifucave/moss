package com.waifucave.moss.phone.model

/**
 * What a coding session's message box can do now, as its own environment says (`session.offers`). An environment whose MOSS is older says
 * nothing: then no commands, no waiting line and no hint of either.
 */
data class MessageBox(
    /** A message sent while it works reaches the running turn after its next step; false: it waits for the turn's end. */
    val joins: Boolean = false,
    /** MOSS can make its conversation short. */
    val compacts: Boolean = false,
    /** A side chat can be begun beside it. */
    val sideChats: Boolean = false,
    /** What its agent takes after a `/`. */
    val commands: List<Command> = emptyList(),
    /** The person's messages that wait for the next turn. */
    val waiting: List<Waiting> = emptyList(),
    /** How much of the context's window is used (0 to 1); `null` when the agent reports none. */
    val used: Double? = null,
    /** The folders it works in beside its own; `null`: it can't be given any. */
    val folders: List<String>? = null,
    val changesFolder: Boolean = false,
    val styles: List<StyleOption> = emptyList(),
    val style: String? = null,
    val many: AgentGroup? = null,
    val auto: CompactSize? = null,
    val compactAt: Long? = null,
    val sizes: List<CompactSize> = emptyList(),
) {
    data class Command(val name: String, val description: String = "", val hint: String? = null, val skill: Boolean = false)
    /** `seq`: the place it was first shown at. */
    data class Waiting(val seq: Long, val text: String, val images: Int = 0, val files: Int = 0) {
        /** Its words, without the marks its pictures and files were sent with. */
        val words: String get() = wordsOf(text)
    }
    companion object {
        private val marks = Regex("""\s*\[(?:Image|File) #\d+]""")
        fun wordsOf(text: String) = text.replace(marks, "").trim()
    }
}

/** What the person does from the message box beside sending: each on the environment that keeps the session. */
sealed class BoxAct {
    /** A waiting message leaves the line and the conversation; its words come back. */
    data class TakeBack(val seq: Long) : BoxAct()
    /** A waiting message goes now. */
    data class SendNow(val seq: Long) : BoxAct()
    /** The conversation so far becomes a summary. */
    data object Compact : BoxAct()
    /** A side chat beside the session; its id comes back. */
    data object SideChat : BoxAct()
    /** Another version of a chat, up to the person's message at this place, which they write anew; its id comes back. */
    data class Anew(val seq: Long) : BoxAct()
    /** A new session with the conversation up to the answer at this place (the last one without it); its id comes back. */
    data class Branch(val seq: Long?, val place: BranchPlace) : BoxAct()
    /** A folder of its environment's home it works in beside its own, given ([on]) or taken back; the folder itself is left as it is. */
    data class Folder(val path: String, val on: Boolean) : BoxAct()
}

/** One line the box takes after a `/`. */
data class SlashCommand(val name: String, val about: String, /** What stands after its name, when it takes words. */ val takes: String? = null, val does: Does,
    /** Why it can't be done here: the line says so in its place. */ val off: String? = null) {
    sealed class Does {
        data class Show(val page: CodePage) : Does()
        data object Plan : Does()
        data object Model : Does()
        data object Permissions : Does()
        data object Changes : Does()
        data object Compact : Does()
        data object SideChat : Does()
        data object Branch : Does()
        data object Rename : Does()
        /** A plugin's command, by its full name. */
        data class Plugin(val id: String) : Does()
        /** The agent's own: only ever a message of its own, never inside a running turn. Or a skill. */
        data class Agent(val own: Boolean) : Does()
    }
}

/**
 * The commands of a session's message box, and what a typed line means. The desktop's `slash-rows.ts`, with what a phone can do: what needs
 * the computer's own window (another folder, a file saved, the files taken back) is not in it. The iPhone's `SlashCommands`, line for line.
 */
object SlashCommands {
    /** [agent]: the session's, once it is known and a new session could be shown from here. */
    fun all(box: MessageBox, offers: ComposerOffers, sideChat: Boolean, agent: AgentBackend? = null, session: Boolean = false, chat: Boolean = false, terminal: Boolean = false): List<SlashCommand> = buildList {
        // In the desktop's order.
        if (offers.models.isNotEmpty()) add(SlashCommand("model", "Choose the model this session runs on", null, SlashCommand.Does.Model))
        if (!sideChat) add(SlashCommand("permissions", "What the agent may do without asking you", null, SlashCommand.Does.Permissions))
        if (box.compacts) add(SlashCommand("compact", "Free up context by turning the conversation so far into a summary", null, SlashCommand.Does.Compact))
        if (!sideChat) add(SlashCommand("diff", "What this session changed in its folder", null, SlashCommand.Does.Changes))
        if (box.sideChats && !sideChat) add(SlashCommand("btw", "Ask something on the side; the conversation doesn't see it", "your question", SlashCommand.Does.SideChat))
        else if (agent != null && !agent.sideChats && !sideChat) add(SlashCommand("btw", "Ask something on the side; the conversation doesn't see it", null, SlashCommand.Does.SideChat, SideAsk.off(agent.name)))
        if (agent != null && !sideChat) add(SlashCommand("fork", "Go on from here in a session of its own", null, SlashCommand.Does.Branch, if (agent.branches == null) Branches.off(agent.name) else null))
        if (!sideChat) add(SlashCommand("rename", "Give this session another name", "the new name", SlashCommand.Does.Rename))
        if (session && !sideChat) {
            fun page(word: String, to: CodePage, about: String = to.title) = add(SlashCommand(word, about, does = SlashCommand.Does.Show(to)))
            if (offers.efforts.isNotEmpty()) add(SlashCommand("effort", "Choose how much effort to use", does = SlashCommand.Does.Model))
            page("environment", CodePage.Move, "Move to another environment")
            page("plugins", CodePage.Plugins)
            page("mcp", CodePage.Connectors)
            page("context", CodePage.Context, "See what fills the context")
            if (!chat && offers.plans) add(SlashCommand("plan", "Plan before making changes", does = SlashCommand.Does.Plan))
            if (!chat) {
                page("tasks", CodePage.Tasks)
                page("agents", CodePage.Overview, "See agents and their work")
            }
            if (terminal && !chat) page("terminal", CodePage.Terminal)
            page("clear", CodePage.New, "Start a new conversation")
            if (box.styles.isNotEmpty()) page("output-style", CodePage.Style)
            if (!chat) page("rewind", CodePage.Rewind)
            if (box.folders != null) page("add-dir", CodePage.Folders)
            page("copy", CodePage.Copy)
            page("export", CodePage.Export)
            page("memory", CodePage.Memory)
            page("help", CodePage.Help)
        }
        for (c in box.commands) add(SlashCommand(c.name, c.description, c.hint ?: if (c.skill) "what it should do" else null, SlashCommand.Does.Agent(own = !c.skill)))
        for (c in offers.commands) add(SlashCommand(c.id, c.title, null, SlashCommand.Does.Plugin(c.id)))
        // MOSS's own come first: of two with one name the first is meant.
    }.distinctBy { it.name.lowercase() }

    private val name = Regex("[A-Za-z0-9._:-]*")

    /** The name typed after a `/` at the line's start, and what follows it; `null`: not a command line (a path never is one). */
    fun line(text: String): Pair<String, String?>? {
        if (!text.startsWith("/")) return null
        val body = text.drop(1)
        val end = body.indexOfFirst { it.isWhitespace() }
        val typed = if (end < 0) body else body.take(end)
        if (!name.matches(typed) || (typed.isEmpty() && end >= 0)) return null
        return typed to if (end < 0) null else body.drop(end).trim()
    }

    /** The rows for what is typed, while its name is being written: one written out first, then those that begin with it, then those that hold it. */
    fun found(text: String, all: List<SlashCommand>): List<SlashCommand> {
        val (word, rest) = line(text) ?: return emptyList()
        if (rest != null) return emptyList()
        val typed = word.lowercase()
        if (typed.isEmpty()) return all
        return all.mapNotNull { c ->
            val name = c.name.lowercase()
            val short = name.split(':', '.').last()
            val rank = when { name == typed -> 0; name.startsWith(typed) || short.startsWith(typed) -> 1; typed in name -> 2; else -> return@mapNotNull null }
            rank to c
        }.sortedBy { it.first }.map { it.second }
    }

    /** The command a line to be sent means, and its words. `null`: a message like any other. */
    fun meant(text: String, all: List<SlashCommand>): Pair<SlashCommand, String>? {
        val (word, rest) = line(text.trim()) ?: return null
        if (word.isEmpty()) return null
        val c = all.firstOrNull { it.name.equals(word, ignoreCase = true) } ?: return null
        return c to (rest ?: "")
    }
}

/**
 * The grey words of a coding session's empty box: one short hint at a time, of what can be done just now. The next one comes with a moment (the
 * session is opened, a turn begins or ends, a message went), never by itself. The desktop's `hints.tsx`.
 */
enum class BoxHint(val words: String) {
    Compact("/compact to make room"),
    Commands("Type / for commands"),
    Diff("/diff to see the changes"),
    Queue("Hold Send to queue"),
    QueueOnly("Send to queue"),
    Btw("/btw to ask on the side");

    companion object {
        /** The context is called full from here on (the desktop's `FULL`). */
        const val FULL = 0.9

        fun can(box: MessageBox?, commands: List<SlashCommand>, running: Boolean, chat: Boolean = false): List<BoxHint> {
            if (box == null) return emptyList()
            val has = commands.filter { it.off == null }.map { it.name }.toSet()
            // A chat's box says only that it is nearly full (the desktop's rule).
            if (chat) return listOfNotNull(Compact.takeIf { !running && (box.used ?: 0.0) >= FULL && "compact" in has })
            return if (running) listOfNotNull(if (box.joins) Queue else QueueOnly, Btw.takeIf { "btw" in has })
            else listOfNotNull(Compact.takeIf { (box.used ?: 0.0) >= FULL && "compact" in has }, Commands, Diff.takeIf { "diff" in has })
        }

        /**
         * The hint for a new moment: a full context before all, else the one of `can` this session saw longest ago, never the last again while
         * there is another. `seen`: what it saw, the newest at the end.
         */
        fun next(can: List<BoxHint>, seen: List<BoxHint>): BoxHint? {
            val others = can.filter { it != seen.lastOrNull() }
            return when {
                others.isEmpty() -> can.firstOrNull()
                Compact in others -> Compact
                else -> others.minByOrNull { seen.lastIndexOf(it) }
            }
        }
    }
}

/** What a command opens: the composer's sheets, or a panel of the session's. */
sealed class BoxPanel {
    data object Model : BoxPanel()
    data object Permissions : BoxPanel()
    data object Changes : BoxPanel()
    /** `unsent`: the question that wasn't answered for when it was begun; it waits in its box. */
    data class SideChat(val id: String, val unsent: com.waifucave.moss.phone.vm.SideAskModel.Pending?) : BoxPanel()
    /** The page to begin a side chat; [about]: the answer it is about. */
    data class Ask(val about: String?) : BoxPanel()
    /** Another version of this chat, at the message with this place. `unsent`: words that didn't go there. */
    data class Version(val id: String, val at: Long?, val unsent: String?) : BoxPanel()
}
