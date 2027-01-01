package com.waifucave.moss.phone.model

// Shapes the phone shows, as the engine's own payloads carry them (`packages/protocol/src/bots.ts`, `sessions.ts`,
// `approvals.ts`). Names and cases follow the protocol and the iPhone's `Models.swift`; times are epoch milliseconds, as on
// the wire.

/** A bot's face pins (`BotFace`): a trait left out comes from the bot's name (or its stored `seed`), in the kit. */
data class BotFaceSpec(
    val shape: String? = null,
    val color: String? = null,
    val eyes: String? = null,
    val temper: String? = null,
    val seed: Long? = null,
    val material: String? = null,
)

internal val lookFields = listOf("name", "shape", "color", "material", "eyes", "temper")

internal fun Bot.withLook(entry: SettingsEntry, text: String? = entry.value?.editableText): Bot {
    if (text.isNullOrBlank() || entry.section != "bot:$id" || entry.belongs != SettingBelongs.Bot(id) ||
        !entry.shown(PhoneApp.moss) || !entry.id.startsWith("bot:$id.")) return this
    val current = face ?: BotFaceSpec()
    return copy(face = when (entry.id.removePrefix("bot:$id.")) {
        "name" -> return copy(name = text)
        "shape" -> current.copy(shape = text)
        "color" -> current.copy(color = text)
        "material" -> current.copy(material = text)
        "eyes" -> current.copy(eyes = text)
        "temper" -> current.copy(temper = text)
        else -> return this
    })
}

data class PhoneRoutine(val id: String, val bot: String, val name: String, val state: String,
    val schedules: List<String>, val nextRunAt: Long? = null, val pausedWhy: String? = null, val lastRunAt: Long? = null,
    /** The schedule it has, as the engine keeps it; null for a routine something else starts. */
    val schedule: String? = null,
    /** Its runs of the last 30 days, and how many brought something. */
    val runs: Int? = null, val brought: Int? = null,
    /** It runs once, at one moment. */
    val once: Boolean = false,
    /** Where it runs; null from a MOSS from before 2026-12-27, which has no choice of it. */
    val thread: RoutineThread? = null,
    /** The time zone its schedule is in, where that isn't the person's (`America/New_York`). */
    val zone: String? = null,
    /** The type of the trigger that starts it, where that alone does. */
    val trigger: String? = null,
    /** The environment that has it. */
    val computer: String? = null,
    /** Who made it, as far as that is known (`itself`: its bot on its own time, or in its `conversation` while the person talked), and when. */
    val madeBy: String? = null, val madeAt: Long? = null) {
    val madeWords: String? get() {
        val day = madeAt?.let { java.time.Instant.ofEpochMilli(it).atZone(java.time.ZoneId.systemDefault()).toLocalDate().format(java.time.format.DateTimeFormatter.ofPattern(if (com.waifucave.moss.phone.ui.PhoneWords.language == "ja") "M月d日" else "MMM d", com.waifucave.moss.phone.ui.PhoneWords.locale)) }
        return when {
            madeBy == "itself" -> if (day == null) com.waifucave.moss.phone.ui.phoneText("Made on its own") else com.waifucave.moss.phone.ui.phoneText("Made on its own, {0}", day)
            madeBy == "conversation" && day != null -> com.waifucave.moss.phone.ui.phoneText("Made while you talked, {0}", day)
            else -> null
        }
    }
    /** What starts it, in words where it is a schedule of a plain form ("Weekdays at 9:00"), else as the engine says it. */
    val whens: List<String> get() = schedules.map { if (it == schedule) RoutineSchedule.of(it).words(zone = zone) else it }
    /** Its only time passed without a run: [pausedWhy] says why. Nobody paused it, and it has nothing to resume. */
    val didntRun: Boolean get() = once && pausedWhy != null
    /** "New York time", where its hours are another zone's; every so often is the same everywhere. */
    val zoneWords: String? get() = zone?.takeIf { it != java.util.TimeZone.getDefault().id && schedule?.startsWith("every ") != true }?.let { com.waifucave.moss.phone.ui.phoneText("{0} time", it.substringAfterLast('/').replace('_', ' ')) }
    /** It can be changed: not a copy with another's id, nor one whose bot is gone. */
    val editable: Boolean get() = state != "duplicate" && state != "bot-removed"
}

enum class BotMood { idle, listening, thinking, working, asking, stuck, done, asleep }
data class BotActivity(val id: String, val mood: BotMood, val since: Long)

enum class BotState { idle, thinking, asleep, paused }

/** A bot as `bot.list` serves it (its record, its main session and its state). */
data class Bot(
    val id: String,
    val name: String,
    val model: String? = null,
    val effort: String? = null,
    val face: BotFaceSpec? = null,
    val state: BotState? = null,
    val computer: String? = null,
    val mainSession: String,
    /** The still picture of its character (`data:image/…;base64,…`), where it has one. */
    val portrait: String? = null,
)

/** One line of the bots list (`BotSummary`): the bot's last line, its time and whether the user has read it. */
data class BotSummary(val id: String, val last: Last? = null, val unread: Boolean = false) {
    data class Last(val text: String, val from: From, val at: Long)
    enum class From { user, bot, note }
}

/** `thinking`: a coding session's reasoning block ([ChatMessage.thinking]), one quiet row per block. */
enum class MessageRole { user, bot, note, agent, question, thinking }

/**
 * A question asked in the conversation, drawn where it was asked with how it ended. Its state comes from the core's
 * `QuestionEnd`, decided once there so every phone draws it the same.
 */
data class AskedQuestion(
    val callId: String,
    val header: String? = null,
    val text: String,
    val options: List<String> = emptyList(),
    val state: QuestionState = QuestionState.Open,
    /** This record only closes a question asked earlier (a `question_resolved`): its state goes onto that question's row. */
    val closing: Boolean = false,
    /** Every question of the call, in order. */
    val parts: List<Part> = if (text.isNotEmpty()) listOf(Part(header, text, options)) else emptyList(),
    /** What the person gave for a coding session's question that is over, drawn in its own row (none given: an empty list). None for a
     *  bot's, whose answer is the person's own message. */
    val given: List<QuestionAnswer>? = null,
) {
    /** [multi]: several choices may be taken. */
    data class Part(val header: String? = null, val text: String, val options: List<String> = emptyList(), val multi: Boolean = false, val plan: String? = null) {
        /** What was given, as it reads: several choices come as one text, joined with ", " and the person's own words last, and stand here in the
         *  order they were offered. A choice's "(Recommended)" is the agent's mark while it asks, and no part of the answer. */
        fun given(answer: String): String {
            if (plan != null) return when (answer) { AskQuestion.START -> "Started"; AskQuestion.KEEP_PLANNING -> "Kept planning"; else -> answer }
            fun shown(label: String) = label.replace(Regex("\\s*\\(recommended\\)\\s*$", RegexOption.IGNORE_CASE), "")
            if (!multi) return if (answer in options) shown(answer) else answer
            val left = options.filter { it.isNotEmpty() }.sortedByDescending { it.length }.toMutableList()
            val picked = mutableSetOf<String>()
            var own: String? = null
            var rest = answer
            while (rest.isNotEmpty()) {
                val label = left.firstOrNull { rest == it || rest.startsWith("$it, ") }
                if (label == null) { own = rest; break }
                picked += label; left -= label
                rest = rest.drop(label.length + 2)
            }
            return (options.filter { it in picked }.map(::shown) + listOfNotNull(own)).joinToString(", ")
        }
        /** The options an answer names; none when it is the person's own words. */
        fun picks(answer: String?): List<String> = when {
            answer == null -> emptyList()
            answer in options -> listOf(answer)
            else -> answer.split(", ").let { all -> if (all.all { it in options }) all else emptyList() }
        }
    }
}

/** What the person gave for one question: the answer as they chose or wrote it, with their note under it. */
data class QuestionAnswer(val question: String, val answer: String) {
    companion object {
        /** The answers in the order they were asked, as the person's own message shows them. A question left without an answer says so,
         *  and a skipped one too. With none of the questions read, the answers stand in the order given. */
        fun shown(asked: List<String>, given: List<QuestionAnswer>, skipped: Boolean): List<QuestionAnswer> = when {
            skipped -> asked.ifEmpty { listOf("") }.map { QuestionAnswer(it, "Skipped") }
            asked.isEmpty() -> given
            else -> asked.map { q -> given.firstOrNull { it.question == q } ?: QuestionAnswer(q, "No answer") }
        }
        /** The message's plain words: one answer alone, several each under its question. */
        fun words(all: List<QuestionAnswer>) = all.singleOrNull()?.answer ?: all.joinToString("\n\n") { it.question + "\n" + it.answer }
    }
}

/** How an asked question stands. */
sealed class QuestionState {
    data object Open : QuestionState()
    /** Answered by the person (here or on another device). */
    data object Answered : QuestionState()
    /** Answered by a plugin: a real answer, not the person's. `plugin` is its id, cleaned by the core. */
    data class AnsweredByPlugin(val plugin: String) : QuestionState()
    /** The person skipped a bot's open question: nothing was chosen. */
    data object Skipped : QuestionState()
    /** It ended with no answer, by one of the engine's endings: the turn ended or was stopped. */
    data object Withdrawn : QuestionState()
    /** The engine went away while it waited (a stop, an update's restart, a crash), not the person. */
    data object EngineStopped : QuestionState()
    /** Closed by something this phone doesn't know (a newer engine): neither answered nor withdrawn. */
    data object Closed : QuestionState()

    /** The row's status line, the phone's own words: a title, and the plugin's id (small, plain) when a plugin answered. */
    data class Status(val title: String, val detail: String? = null)
    val status: Status?
        get() = when (this) {
            Open -> null
            Answered -> Status("Answered")
            is AnsweredByPlugin -> Status("Answered by a plugin", plugin)
            Skipped -> Status("Skipped")
            Withdrawn -> Status("Withdrawn")
            EngineStopped -> Status("Ended: your environment stopped")
            Closed -> Status("Closed")
        }
}

data class ChatFile(val name: String, /** "12 pages · 1.2 MB": what the engine says about the file. */ val detail: String)

/** One file a reply showed the person (`send_file`, or a reply's Markdown picture): its name, kind, state and
 *  size, and a picture's small preview (base64 JPEG) — never a path. The full file is fetched on a tap
 *  (`session.replyFile`, by the message's seq and this entry's `n`). */
data class ChatReplyFile(
    val n: Int,
    val name: String,
    val picture: Boolean,
    /** `ok`, `too_large` or `unchecked`, as the engine recorded it; `attached`: the person's own. */
    val state: String,
    val size: Long? = null,
    val preview: String? = null,
    /** Its id in the library, when the library keeps it ([KeptFile]). */
    val file: String? = null,
    /** How large a picture the person sent is shown: its place has that shape before its small picture is here. */
    val shown: Shown? = null,
    /** What whoever sent it wrote for this one file, shown with it. */
    val title: String? = null,
    val caption: String? = null,
    /** The message (its `id`) that lists it, where it is drawn in another one's row (`PhotoRows`). */
    val of: String? = null,
) {
    data class Shown(val width: Int, val height: Int)
}

/** Whether a file of a conversation can be opened now (`library.files`). */
data class KeptFile(val id: String, val state: State, /** Where it lies; an older MOSS says it only of one that is away. */ val on: String? = null, val size: Long? = null) {
    /** `away`: only on [on], which is off. `deleted`: from the library, by the person. `none`: not kept, so it is opened as ever. */
    enum class State { ready, away, deleted, none }
}

/** The person's words without the places of what they attached (`[File #1]`): the cards under them show those. */
val ChatMessage.wordsAlone: String get() =
    if (role != MessageRole.user || files.isEmpty()) text else text.replace(Regex("[ \\t]*\\[(?:Image|File) #[0-9]{1,3}]"), "").trim()

/** One bubble of a message, held to answer it: which [piece] ([ChatMessage.reactions]), and what it says, its own name first where it isn't words. */
data class HeldBubble(val piece: String, val words: String? = null)

/** Which message one answers, by the ids they have in the conversation; [on]: the bubble of it that was held, none: the message as a whole. */
data class ReplyLink(val id: String, val thread: String, val said: Said? = null, val on: HeldBubble? = null) {
    /** How the answered message begins, as it stands now. */
    data class Said(val mine: Boolean, val text: String, val files: List<String> = emptyList(), val takenBack: Boolean = false)
}

enum class Warning { internet, localModel, allowance, plan, modelEnded }

/** One message of a conversation, already read out of the session's events by the client. */
data class ChatMessage(
    val id: String,
    val role: MessageRole,
    val text: String,
    /** Epoch milliseconds. */
    val at: Long,
    /** The device a user message came from (`from <device>`), when it was not this phone. */
    val device: String? = null,
    /** A file the message carries, drawn as its own card. */
    val file: ChatFile? = null,
    /** For a `question` row: the question and how it ended. */
    val question: AskedQuestion? = null,
    /** An agent's report: who it is from and how it ended ("Codex finished"), drawn above its words. */
    val title: String? = null,
    /** An agent's report: the agent's session id, and its backend when the event or another one of the same agent says it. */
    val agent: String? = null,
    val backend: String? = null,
    /** A note about a command that waited for the person (`role == note`): how it stands, drawn as the person's own sentence and the command below it; `text` stays the note's label and words, for a phone that can't read it. */
    val approval: CommandApproval? = null,
    val shortenChat: Boolean = false,
    val turnError: Boolean = false,
    val failureDetails: String? = null,
    val failureCode: String? = null,
    /** What the bot can't say itself about the connection, a plan or its model: a card like a failed turn's, orange, or red when the model has ended. */
    val warning: Warning? = null,
    /** The same in a coding session, which says it as a line of its own. */
    val lineWarning: Warning? = null,
    /** The words of a warning or a note of MOSS's own by their key, where the engine sends one. */
    val told: Told? = null,
    val savedSecret: String? = null,
    /** The person's own message: it waits for the next turn, or it was dropped. `null`: nothing is drawn. */
    val delivery: Delivery? = null,
    /** The files this reply showed (`send_file`, or its Markdown pictures): drawn under the words. */
    val files: List<ChatReplyFile> = emptyList(),
    /** The one short line a `send_file` call gave over its files, when it gave one. */
    val replyCaption: String? = null,
    /** A reasoning block (`role == thinking`): its row's title, state and text. */
    val thinking: ThinkingBlock? = null,
    val action: ToolAction? = null,
    /** A coding session's quiet line, or what one goes by ([QuietLines]). */
    val quiet: QuietLine? = null,
    /** The background task this note of the environment's tells of, by its id. */
    val reportOf: String? = null,
    val proposal: WorkProposal? = null,
    /** For a `user` message that answers (or skips) an open question: that question's `callId`. */
    val answersQuestion: String? = null,
    /** The answered question's text when the question itself was asked before this page. */
    val answersQuestionText: String? = null,
    /** What the person answered (or that they skipped), from the question's own record: drawn instead of the words written for the bot. */
    val answers: List<QuestionAnswer>? = null,
    val markdownOnly: Boolean = false,
    /** The whole bubbles there are of an answer the bot is still writing. */
    val coming: Boolean = false,
    /** Its row's own identity, when the answer took the place of its first bubbles: the row, and what stands in it, stay. */
    val row: String? = null,
    /** When it came, or last gained bubbles, while the person was here (ms, a clock of its own): it moves in (`MessageMotion`). */
    val cameAt: Long? = null,
    /** How many of its bubbles stood there before that, and what the thinking bubble said that the first new one was. */
    val stood: Int = 0,
    val became: String? = null,
    /** The person sent it from this phone, just now. */
    val sent: Boolean = false,
    /** Only the bot is told this (how an agent of its fares): its chat leaves it out, it says itself what the person should know. */
    val forBot: Boolean = false,
    /** The session of a coding agent the bot started: the message is that session's block. */
    val opened: String? = null,
    // In a bot's conversation (an older MOSS says none of it):
    /** The engine's id of it, which a reply to it and a reaction name; of files sent with a message, that message's. */
    val message: String? = null,
    /** These files were sent with a message, in one: they go when it is taken back. */
    val withMessage: Boolean = false,
    /** Its `photos` block only names the pictures sent with it, which stand under it (`PhotoRows`). */
    val photosBelow: Boolean = false,
    /** The message it answers and the first one of that thread of replies (their [id]s), and how the answered one begins, for when it isn't loaded. */
    val replyTo: String? = null,
    val thread: String? = null,
    val replied: ReplyLink.Said? = null,
    /** The bubble of it that was held. */
    val repliedOn: HeldBubble? = null,
    /** The bot's reaction to it, and the person's own by piece ("0" and up: the nth of `replyPieces`; "f1": the file with that `n`). */
    val reaction: String? = null,
    val reactions: Map<String, String> = emptyMap(),
    /** The bot corrected it; its sender took it back: then nothing of it is here but its place. */
    val edited: Boolean = false,
    val takenBack: Boolean = false,
    /** The page of a connector a bot sent with it. */
    val page: SentPage? = null,
) {
    /** Stands in a bot's chat as a card in an answer's place. */
    val isCard: Boolean get() = turnError || warning != null
    /** Who had the last word with it, for what the bot says next: the person, where a question was answered (or skipped) in its card. */
    val leftToBot: Boolean get() = role == MessageRole.user || question?.state.let { it == QuestionState.Answered || it == QuestionState.Skipped }
    val rowId: String get() = row ?: id

    fun answers(to: ReplyLink?): ChatMessage = copy(replyTo = to?.id, thread = to?.thread, replied = to?.said, repliedOn = to?.on)
    fun reacted(mine: Boolean, piece: String, emoji: String?): ChatMessage =
        if (!mine) copy(reaction = emoji) else copy(reactions = if (emoji == null) reactions - piece else reactions + (piece to emoji))
    fun tookBack(): ChatMessage = ChatMessage(id, role, "", at, device, message = message, replyTo = replyTo, thread = thread, replied = replied, row = row, takenBack = true)

    /** As a bot corrected it: its words, or the line over files it sent without any. */
    fun corrected(words: String): ChatMessage = if (text.isEmpty() && files.isNotEmpty()) copy(replyCaption = words, edited = true) else copy(text = words, edited = true)

    companion object {
        /** What another bot or a session wrote to it: only the bot is told. */
        fun report(id: String, title: String, text: String, at: Long) =
            ChatMessage(id, MessageRole.agent, text, at, title = title, markdownOnly = true, forBot = true)

        /** "Codex finished", "Codex needs sign-in"; with no end (an agent's message while it works), the name alone. */
        fun agentTitle(backend: String?, end: AgentEnd?): String {
            val name = com.waifucave.moss.phone.ui.AgentLook.of(backend).name
            return if (end == null) name else "$name ${end.phrase}"
        }

        /** A background agent's end (`agent_finished`): the title, then its report as the agent's reply; with no words, the title alone as a note. */
        fun agentFinished(id: String, backend: String?, end: AgentEnd, text: String, at: Long, agent: String? = null): ChatMessage {
            val title = agentTitle(backend, end)
            return if (text.isBlank()) ChatMessage(id, MessageRole.note, title, at, agent = agent, backend = backend, forBot = true)
            else ChatMessage(id, MessageRole.agent, text, at, title = title, agent = agent, backend = backend, forBot = true)
        }

        /** A background agent's message while it works (`agent_message`): its words with its name and no end; none, nothing to draw. */
        fun agentMessage(id: String, backend: String?, text: String, at: Long, agent: String? = null): ChatMessage? =
            if (text.isBlank()) null else ChatMessage(id, MessageRole.agent, text, at, title = agentTitle(backend, null), agent = agent, backend = backend, forBot = true)

        /** An agent that wasn't started (`agent_start_refused`). */
        fun agentNotStarted(id: String, backend: String, reason: String, at: Long) =
            ChatMessage(id, MessageRole.note, DeliveryWords.agentNotStarted(com.waifucave.moss.phone.ui.AgentLook.of(backend).name, reason), at, backend = backend, forBot = true)

        /** A coding agent its bot started is up (`agent_opened`): its session's block, as the bot's own, where it stands in the chat. */
        fun agentOpened(id: String, session: String, backend: String?, title: String?, at: Long): ChatMessage {
            fun quoted(s: String) = "\"" + s.map { if (it.isISOControl()) ' ' else it }.joinToString("").replace("\\", "\\\\").replace("\"", "\\\"") + "\""
            val name = title?.take(120)?.ifBlank { null } ?: com.waifucave.moss.phone.ui.AgentLook.of(backend).name
            return ChatMessage(id, MessageRole.agent, "```moss-bot\n{\"type\":\"session\",\"id\":${quoted(session)},\"title\":${quoted(name)}}\n```", at, opened = session)
        }

        /** An agent's message names no backend; one of the same agent's other items on the page (its end) may. Such a message takes that backend's name; with none it stays "Agent". */
        fun named(messages: List<ChatMessage>): List<ChatMessage> {
            val backends = HashMap<String, String>()
            for (m in messages) { val a = m.agent; val b = m.backend; if (a != null && b != null) backends[a] = b }
            if (backends.isEmpty()) return messages
            return messages.map { m ->
                val b = m.agent?.let { backends[it] }
                if (m.role == MessageRole.agent && m.backend == null && b != null) m.copy(backend = b, title = agentTitle(b, null)) else m
            }
        }
    }
}

/**
 * How a background agent ended, as the desktop tells it (`agent-end.ts`): each end its own words. An end this build
 * doesn't know is [ended], never [finished].
 */
enum class AgentEnd(val phrase: String) {
    finished("finished"), stopped("was stopped"), declined("declined (the model refused)"), stalled("stopped making progress"),
    signIn("needs sign-in"), crashed("crashed"), failed("failed"), ended("ended");

    companion object {
        /** The end a protocol stop reason names (`agent_finished.stopReason`). */
        fun of(reason: String?): AgentEnd = when (reason) {
            "end_turn" -> finished
            "stopped", "cancelled", "aborted" -> stopped
            "refusal" -> declined
            "stalled" -> stalled
            "sign-in" -> signIn
            "crashed" -> crashed
            "error" -> failed
            else -> ended
        }
    }
}

/**
 * Messages as a conversation shows them: a record that closes a question (a `question_resolved`) sets the state of the row
 * where that question was asked, and is not a row of its own; one whose question isn't in these messages (asked before
 * the page) stays as a row with its state only.
 */
fun foldQuestions(messages: List<ChatMessage>): List<ChatMessage> {
    val out = ArrayList<ChatMessage>(messages.size)
    for (m in messages) {
        val q = m.question
        if (q != null && q.closing) {
            val i = out.indexOfLast { o -> o.question?.let { it.callId == q.callId && !it.closing } == true }
            if (i >= 0) { out[i] = out[i].copy(question = out[i].question!!.copy(state = q.state, given = q.given ?: out[i].question!!.given)); continue }
        }
        out.add(m)
    }
    return out
}

// Sessions

enum class SessionStatus { starting, ready, prompting, cancelling, idle, stopped, failed }

/** [app]: the app the person is using, which the session waits for; nobody has to answer anything. */
data class SessionWaiting(val tasks: Int, val children: Int, val app: String? = null)

/** Half-open UTF-16 range in the assistant message numbered [seq]. */
data class InputQuestion(val seq: Long, val start: Long, val end: Long)

/** The card an agent left as it ended its turn: where things stand, and at most one question with short answers, the recommended one first. */
data class ClosingCard(val id: String, val recap: String, val ask: String? = null, val actions: List<String> = emptyList())

data class NeedsYou(val cards: Int, val questions: Int) {
    val total: Int get() = cards + questions
}

/** How a session moves (`sessionMotion` in `session-graph.ts`): running wins over waiting. */
enum class SessionMotion { running, waiting, still, ended }

fun sessionMotion(status: SessionStatus, waiting: SessionWaiting?): SessionMotion = when (status) {
    SessionStatus.stopped, SessionStatus.failed -> SessionMotion.ended
    SessionStatus.starting, SessionStatus.prompting, SessionStatus.cancelling -> SessionMotion.running
    SessionStatus.ready, SessionStatus.idle ->
        if (waiting != null && (waiting.tasks + waiting.children > 0 || waiting.app != null)) SessionMotion.waiting else SessionMotion.still
}

/** A session as `session.list` serves it (`SessionView`, the fields the phone draws). */
data class SessionRow(
    val id: String,
    val kind: String = "coding",
    val bot: String? = null,
    val parent: String? = null,
    val computer: String,
    val title: String? = null,
    val status: SessionStatus,
    val startedAt: Long,
    val updatedAt: Long,
    val backend: String? = null,
    val model: String? = null,
    val root: String? = null,
    val branch: String? = null,
    val changes: Int? = null,
    val needsYou: NeedsYou? = null,
    val waiting: SessionWaiting? = null,
    val archived: Boolean? = null,
    val pinned: Boolean = false,
    /** Legacy session icon, retained for compatibility. Tabs derive their mark from the backend. */
    val icon: String? = null,
    /** The coding session's own approval level (an id of [PermissionLevel]); `null` when the engine gives none: it follows its computer's level. */
    val level: String? = null,
    val codingProject: CodingProject? = null,
    /** A side chat: the coding session it stands beside. It is that session's, shown there and in no list of sessions. */
    val sideOf: String? = null,
    /** The person put it somewhere in their list: under the session [under] names, or at the top level with none. Else it stands where it came from. */
    val placed: Boolean = false,
    val under: String? = null,
    /** The last of its events the person has seen, on any device: what came after it is new. `null`: never opened, or an older environment. */
    val seen: Long? = null,
    /** A chat: it has a folder of its own that says nothing to the person, so none is shown and it is listed with the chats. */
    val chat: Boolean = false,
    /** Another version of a chat, from a message the person wrote anew. */
    val version: ChatVersion? = null,
    /** The session it goes on from: it stands under that one until the person puts it elsewhere. */
    val branchOf: String? = null,
    /** The session whose agent started it: it stands under that one until the person puts it elsewhere. */
    val startedBy: String? = null,
    val inputQuestion: InputQuestion? = null,
    /** Gone once the person writes or puts it away, or a new turn begins. With a question it is one of [needsYou]. */
    val closing: ClosingCard? = null,
    val manyAgents: AgentProgress? = null,
    val pinsAt: Long? = null,
    /** A private chat this phone began: no list, bar or store of the phone's has it, and the environment deletes it when it is closed. */
    val isPrivate: Boolean = false,
) {
    /** What it is called while it has no title. */
    val untitled: String get() = if (chat) "New chat" else "Untitled"
    /** What stands beside its environment: its folder, or that it is a chat. */
    val place: String get() = if (chat) "Chat" else project
    val isProjectLead: Boolean get() = codingProject?.id == id
    /** The session it stands under: where the person put it, else the one it came from. */
    val standsUnder: String? get() = if (placed) under else branchOf ?: parent ?: startedBy
    /** Whether the lists show it: one an agent started is that session's (the canvas joins them) until the person gives it a place. */
    val isListed: Boolean get() = !isPrivate && bot == null && (parent == null || placed)
    val canDeleteFromCode: Boolean get() = kind == "coding" && isListed && sideOf == null
    /** A session a bot started: a list shows it only over one that stands under it (`SessionsListModel.inLists`). */
    val isBots: Boolean get() = bot != null && kind == "agent"
    /** A task a bot gave to a copy of itself: it runs beside the chat as an agent does, and there is nothing to open. */
    val isTask: Boolean get() = kind == "side-thread" && backend == "fork"
    /** What a bot has at work beside its chat: its coding agents, and the tasks that go on. */
    val isBotsWork: Boolean get() = bot != null && (kind == "agent" || kind == "coding" || isTask && status != SessionStatus.stopped && status != SessionStatus.failed)
    /** The person can put it under another one: a session in no project, and no chat. */
    val nests: Boolean get() = (kind == "coding" || kind == "agent") && bot == null && sideOf == null && codingProject == null && !chat && archived != true
    val motion: SessionMotion get() = sessionMotion(status, waiting)
    /** The working folder's last component, independent of membership in a named project. A chat has none. */
    val project: String get() = root.takeUnless { chat }?.split("/")?.lastOrNull { it.isNotEmpty() } ?: ""
}

// Cards

/**
 * A field's content as the phone draws it: one of the four the protocol has (`SealedValue`), or a picture. What a card holds in any
 * other shape is read into one of these with nothing left out (`CardReadable` in the engine module).
 */
sealed class SealedValue {
    data class Text(val text: String) : SealedValue()
    data class Code(val code: String, val language: String? = null) : SealedValue()
    data class ListOf(val items: List<String>) : SealedValue()
    data class Rows(val rows: List<Row>) : SealedValue()
    data class Row(val label: String, val value: String)
    /** A picture the card carries: its kind and its bytes in base64. */
    data class Picture(val mime: String, val data: String) : SealedValue()
    /** Words though they came as code (a task a bot wrote for an agent, a bot's instructions): drawn as ordinary text. */
    val isProse: Boolean get() = this is Code && (language == "text" || language == "markdown")
}

/** A name from a program as words: `old_string` and `oldString` read "Old string". */
fun humanLabel(name: String): String {
    val words = name.replace(Regex("([a-z0-9])([A-Z])"), "$1 $2").replace(Regex("[_\\-.]+"), " ").trim().replace(Regex("\\s+"), " ").lowercase()
    return if (words.isEmpty()) "Value" else words.replaceFirstChar { it.uppercase() }
}

/** How the engine describes a card to a screen that knows nothing about its kind (`Card.say`). */
data class CardSay(
    /** The one sentence of what is asked ("Cook wants to start OpenCode on Beta"). */
    val ask: String,
    /** A heading for each field, by its name. */
    val labels: Map<String, String> = emptyMap(),
    /** What the "always" answer would keep, in one line. */
    val always: String? = null,
    /** The fields those sentences already say in full: kept behind "Show everything". */
    val said: Set<String> = emptySet(),
    /** The same in two lines: a short question ("Run a command?"), and who wants what in one sentence. An older engine sends neither. */
    val title: String? = null,
    val line: String? = null,
    /** The fields that always stand open under them: what runs, is written or is sent. */
    val acts: List<String>? = null,
    /** That the sentence is the asker's own words about its call. */
    val words: String? = null,
)

/**
 * A sealed button. The label is a plain string or a map by language on the wire; the phone keeps the one it shows. An answer of a
 * kind this phone has never heard of (`other`) is held back like an approval until the card was read, and answers with its own id.
 */
data class CardOption(val id: String, val kind: Kind, val label: String, val rememberAlways: Boolean = false, /** Behind the card's "More options". */ val more: Boolean = false) {
    enum class Kind { approve, deny, other }
}

/** The screen named on an unlock card and the public details the phone core seals its entry to. */
data class UnlockAbout(
    val computer: String, val field: Boolean, val ask: String, val key: String,
    /** That environment keeps a password: "Always allow" can go with the field left empty. */
    val kept: Boolean = false,
) {
    /** Whether that answer needs a password typed. */
    fun asksFor(option: CardOption) = field && option.kind == CardOption.Kind.approve && !(kept && option.id == "always")
}
const val UNLOCK_ROW = "opensky:unlock-screen"
/** A question of macOS that a bot needs answered (engine: `approvals/question-card.ts`). */
const val QUESTION_ROW = "opensky:system-question"

/** The characters a card's path leaves out (`HIDING` in the engine's `approvals/strings.ts`): controls, format characters, joiners, fillers and variation marks. */
private val HIDING = Regex("[\\p{Cc}\\p{Cf}\\u034F\\u115F\\u1160\\u17B4\\u17B5\\u180B-\\u180F\\u2028\\u2029\\u2060-\\u206F\\u3164\\uFE00-\\uFE0F\\uFFA0\\uFFF0-\\uFFFB\\x{E0000}-\\x{E0FFF}]")

/** A pending card (`Card`). `hash` is what the answer is signed over; the client keeps it with the card. */
data class Card(
    val id: String,
    val kind: String,
    val computer: String? = null,
    val session: String? = null,
    val bot: String? = null,
    val origin: String? = null,
    val issuedAt: Long,
    val expiresAt: Long,
    val hash: String,
    val fields: Map<String, SealedValue>,
    val options: List<CardOption>,
    /**
     * A plugin OK's checkboxes (`children`), one per child plugin: drawn on the card, and the ticked ones go with an approve
     * (signed with it), as the desktop's card does. `checked` is the engine's own default.
     */
    val children: List<CardChild> = emptyList(),
    /** The card in the engine's own words, when it sent them. */
    val say: CardSay? = null,
    /** Something of the card that couldn't be read at all, said in a few words; the card then can't be approved. */
    val unreadable: String? = null,
    /** The card asks whether an app ("app"), or the person's mouse and keyboard ("foreground"), may be used, and the app's row in Settings
     *  (`AccessCard`). */
    val access: String? = null,
    val accessRow: String? = null,
    /** The environment that takes the answer, while it can't be reached. */
    val away: String? = null,
) {
    /**
     * Why this card can't be approved here, in one line, or null. Only a card that is broken: no answer to give, an answer or a box
     * with nothing to call it by, two that are one and the same. Everything else is drawn and answered.
     */
    val broken: String? get() = when {
        unreadable != null -> unreadable
        options.isEmpty() -> "It came without any answers."
        options.map { it.id }.toSet().size != options.size -> "Two of its answers are one and the same."
        children.map { it.id }.toSet().size != children.size -> "Two of its boxes are one and the same."
        else -> null
    }
    /** Whether it asks about writing the file at [path] of [session]'s folder [root]: what a file saved into another environment's folder waits for.
     *  A card's path is written without the characters that show nothing (`plainOf`), so neither has them here. */
    fun asksToWrite(session: String, root: String, path: String): Boolean = this.session == session && kind == "tool" && when (val at = fields["paths"]) {
        is SealedValue.ListOf -> at.items
        is SealedValue.Code -> listOf(at.code)
        else -> emptyList()
    }.singleOrNull()?.replace(HIDING, "") == (root.trimEnd('/') + "/" + path).replace(HIDING, "")
    /** The session of the coding agent that asks: a press on the card opens it. */
    val agentSession: String? get() = session.takeIf { kind == "agent-permission" }
    val title: String get() = text("title") ?: "Needs your answer"
    val what: String? get() = text("what")
    private fun text(name: String): String? = (fields[name] as? SealedValue.Text)?.text
    /** The checkboxes ticked when the card arrived (the engine's own defaults). */
    val checkedByDefault: Set<String> get() = children.filter { it.checked }.map { it.id }.toSet()
}

/** One checkbox of a plugin OK card: its id (what an answer carries), its label, and whether the engine ticks it. */
data class CardChild(val id: String, val label: String, val checked: Boolean) {
    companion object {
        /**
         * A checkbox's label as one line: every line break (and line or paragraph separator) shown as a visible ⏎, so a
         * label can never draw what looks like a second checkbox under the first.
         */
        fun oneLine(label: String): String = buildString {
            for (ch in label) when (ch.code) {
                0x0A, 0x0B, 0x0C, 0x0D, 0x85, 0x2028, 0x2029 -> append(" ⏎ ")
                else -> append(ch)
            }
        }
    }
}

// Pairing and events

/** The computer a phone is paired with. */
data class PairedComputer(
    val name: String,
    val deviceName: String,
    /** When the link last carried anything (epoch ms). */
    val lastSeen: Long? = null,
    /** Stable slot id on this phone (`"default"` for a single or upgraded pairing). */
    val id: String = "default",
    /** [name] as this phone lists it: with what tells it apart, where this phone has two of one name. */
    val shown: String = name,
)

/** One host in this phone's list of paired hosts (Settings -> Hosts). Never merged with another host. */
data class PairedHost(
    val id: String,
    val name: String,
    val deviceName: String,
    val lastSeen: Long? = null,
    val isActive: Boolean = false,
    /** One of the person's environments this phone has by one pairing with any of them: it leaves them all, never one. */
    val joined: Boolean = false,
    /** [name], which its engine goes by, as this phone lists it: with what tells it apart, where this phone has two of one name. */
    val shown: String = name,
)

/** What a scanned code starts: the id of the pairing and the four words both screens show. */
data class PairingProposal(val pairingId: String, val computer: String, val words: List<String>)

/** `openInMoss` and `openInMossCode`: a pairing link made for the other phone app (the one named) was read here. */
enum class PairingError { unreadableCode, expired, wordsDoNotMatch, computerDeclined, cancelledThere, connectionLost, unreachable, openInMoss, openInMossCode }

/** Swift throws the error enums themselves; Kotlin throws them wrapped. */
class PairingException(val error: PairingError) : Exception(error.name)

/** The code is of an environment this phone is paired with already, and it was reached: nothing to pair. */
class AlreadyPairedException(val host: PairedComputer) : Exception("already paired")

/**
 * How it stands with reaching the environment, for the screen that waits for it: what the link's tries came to, never how long
 * the screen has been up. [CantReach]: several tries over every way known reached nothing (it goes on trying). [NotPaired]: the
 * environment answers, and says it isn't paired with this phone.
 */
enum class LinkReach {
    Up, Trying, CantReach, NotPaired,
    /** Nothing is even tried: this phone can't use its own entry for the environment, and why ([EntryTrouble]). */
    CantOpenLocked, CantOpenGone, CantOpenNetwork;

    val trouble: EntryTrouble? get() = when (this) { CantOpenLocked -> EntryTrouble.Locked; CantOpenGone -> EntryTrouble.Gone; CantOpenNetwork -> EntryTrouble.Network; else -> null }
}

/** Why this phone can't use the entry it has for an environment. That says nothing about the environment. */
enum class EntryTrouble {
    /** The phone was started and not unlocked yet: its keys can't be read. */
    Locked,
    /** What it kept of the pairing isn't there any more, or can't be read. */
    Gone,
    /** The phone gives the app no network to dial on. */
    Network,
}

/** The environment that was chosen has an entry here that can't be used. */
class EntryNotOpened(val trouble: EntryTrouble) : Exception("the entry can't be opened")

/** What the engine tells a phone as it happens (the `receives` list of the remote allowlist, boiled down to what screens use). */
/** Only prompt metadata crosses the event and UI state boundaries. */
data class SecretPrompt(val request: String, val bot: String, val name: String, val purpose: String,
                        val replacing: Boolean, val generation: Long = 0)

sealed class EngineEvent {
    data object SecretPromptsChanged : EngineEvent()
    data object AnswerFinished : EngineEvent()
    data object DirectoryChanged : EngineEvent()
    /** The environments this phone has changed: one came in or went, or has another name. */
    data object HostsChanged : EngineEvent()
    data class SessionLink(val from: String, val to: String) : EngineEvent()
    data class Activity(val row: BotActivity, val kind: String = "bots") : EngineEvent()
    data class BotChanged(val bot: Bot) : EngineEvent()
    /** A bot's record was told again: what stands for it may be another, a character that was removed too. */
    data class BotRecordChanged(val bot: String) : EngineEvent()
    data class BotSummaryChanged(val summary: BotSummary) : EngineEvent()
    /** The person moved, pinned or unpinned a bot, here or elsewhere. */
    data class BotOrderChanged(val order: BotOrder) : EngineEvent()
    /** What a bot does on the screen changed (`screen_bot_changed`): read it again. */
    data class BotScreenChanged(val bot: String) : EngineEvent()
    /** A computer in use changed (`screen_work_changed`), on any of the person's environments; [now] null: it is over there. */
    data class ScreenWorkChanged(val worker: ScreenWorker, val computer: String, val now: ScreenWork?) : EngineEvent()
    data class BotRemoved(val id: String) : EngineEvent()
    /** A turn's one status line for a bot or session; `null` when the turn ended. */
    data class StatusLine(val subject: String, val line: String?, val completed: Long? = null, val failed: Boolean = false) : EngineEvent()
    /** What a bot is doing right now, in the engine's words, while its turn runs (`turn_step`); `null`: it has answered. */
    data class TurnStep(val subject: String, val text: String?, val told: Told? = null) : EngineEvent()
    /** The next whole bubbles of the answer a bot is writing (`reply_bubble`); `first`: they begin it, and `answers` the message it is a reply to. */
    data class ReplyBubble(val subject: String, val text: String, val first: Boolean, val answers: ReplyLink? = null) : EngineEvent()
    data class Message(val subject: String, val message: ChatMessage) : EngineEvent()
    /** The provider is asked again for a coding session's turn; [retry] `null`: it answers. */
    data class Retrying(val subject: String, val retry: TurnRetry?) : EngineEvent()
    /** A message already shown changed how it stands (`message_delivery`, or a `turn_started` naming it): its mark now, `null` for none. */
    data class Delivered(val subject: String, val id: String, val mark: Delivery?) : EngineEvent()
    /** A bot corrected a message already shown (`message_changed`): its words now, or the line over files it sent without any. */
    data class Corrected(val subject: String, val id: String, val text: String) : EngineEvent()
    /** A reaction to a message already shown (`message_reaction`), the person's own to one piece of it or the bot's; `emoji` `null`: taken back. */
    data class Reacted(val subject: String, val id: String, val mine: Boolean, val piece: String, val emoji: String?) : EngineEvent()
    /** A question was asked or closed in this session: an open conversation reads its open question again. */
    data class QuestionChanged(val subject: String) : EngineEvent()
    data class SessionChanged(val session: SessionRow) : EngineEvent()
    data class SessionRemoved(val id: String) : EngineEvent()
    data class CardRequested(val card: Card) : EngineEvent()
    data class CardResolved(val id: String) : EngineEvent()
    data class Connection(val state: ConnectionState) : EngineEvent()
    /** The engine's notices changed (`notice_changed`): each as it is now, or `gone`: removed. */
    data class NoticesChanged(val notices: List<EngineNotice>, val gone: Boolean) : EngineEvent()
    /** The whole list as it stands, read again after a connect (`notices.list`). */
    data class NoticesListed(val notices: List<EngineNotice>) : EngineEvent()
    /** One environment's settings changed (`settings_changed`): re-read `settings.list`. */
    data class SettingsChanged(val computer: String, val ids: List<String>) : EngineEvent()
    /** The active host changed (switched, added, or removed); `null` when no paired host remains. */
    data class HostChanged(val active: PairedComputer?) : EngineEvent()
    /** Events were dropped before this phone read them (the core's queue overflowed, `Lagged`): an open conversation reads its page again. */
    data object EventsMissed : EngineEvent()
}

// Link state, apps, starting a session

/** Whether the link to the paired computer is carrying anything now. */
sealed class ConnectionState {
    data object Connected : ConnectionState()
    /** The computer cannot be reached; `since` is when the link was last up (epoch ms), if known. */
    data class Unreachable(val since: Long?) : ConnectionState()
}

/** Which phone app is asking, for the client's answer to which cards to show it. */
enum class PhoneApp { moss, code }

/** Why an answer to a card did not count. */
enum class CardAnswerError { expired, answeredElsewhere }
class CardAnswerException(val error: CardAnswerError) : Exception(error.name)

/** An agent backend a person can start a session with (`agent.backends`, `userStartable` only). */
data class AgentBackend(val id: String, val name: String, val canOrchestrate: Boolean = false,
    /** Where a new session can go on from; null: it can't copy its conversation. */ val branches: BranchesFrom? = null,
    /** It can hold a side chat beside a session. */ val sideChats: Boolean = false)

/** A model a backend offers before any session exists (`BackendModelOption`). */
data class ModelOption(
    val id: String, val name: String, val efforts: List<String> = emptyList(), val defaultEffort: String? = null,
    /** Set when this row is a faster mode of another of the backend's models (`variantOf`). */
    val variantOf: ModelVariant? = null,
    /** The day its provider ends it (`YYYY-MM-DD`), from a month before. */
    val endsOn: String? = null,
) {
    /** The same row for the pickers' grouping. */
    val choice: ModelChoice get() = ModelChoice(id, name, efforts, variantOf, endsOn = endsOn)
}

/** What a backend offers to start with (`AgentBackendOptions`). `known: false` means unknown until it starts. */
data class BackendOptions(
    val backend: String,
    val known: Boolean = true,
    val models: List<ModelOption>,
    val defaultModel: String? = null,
    val defaultEffort: String? = null,
)

/** The person's last start (`RecentStart`): preselects the agent, its model and effort, and lists folders used before. */
data class RecentStart(val last: Choice? = null, val byBackend: List<Choice> = emptyList(), /** Newest first. */ val roots: List<String> = emptyList()) {
    data class Choice(val backend: String, val model: String? = null, val effort: String? = null)
}

/** What `agent.start` takes (`backend`, `computer`, `root`, `model`, `effort`). */
data class StartRequest(val backend: String, val computer: String, val root: String, val model: String? = null, val effort: String? = null, val projectName: String? = null,
    /** A chat: it gets a folder of its own, so `root` is empty. */
    val chat: Boolean = false, val worktree: Worktree? = null)

enum class StartError {
    /** The engine refused the folder (outside the fence, or it holds the MOSS home). */
    folderRefused,
    /** The agent is not installed on that computer. */
    notInstalled,
}
class StartException(val error: StartError) : Exception(error.name)
class StartUnconfirmed : Exception()
/** The message has left the line already: it was taken in, or taken back elsewhere. */
class MessageNotWaiting : Exception("the message isn't waiting")

/** An environment said why it didn't do it, in words for the person. */
class EnvironmentRefused(val words: String) : Exception(words) {
    companion object { const val ARCHIVED_SESSION = "This session is archived. Restore it first." }
}
/** Started on an environment that can't be reached now, so it can't be opened yet; `words`: what the person is told. */
class StartedElsewhere(val session: String, val words: String) : Exception(words)

// Composer

/** A plugin's command the person may run from a conversation (`command.list`, `command.run`). */
data class PluginCommand(val id: String, val title: String)

/** A model a session lets the person switch to (`models.list {session}`, `session.setModel`). */
data class ModelChoice(val id: String, val name: String, val efforts: List<String> = emptyList(), val variantOf: ModelVariant? = null,
                       val shortName: String? = null, val usual: Boolean? = null,
                       /** The day its provider ends it (`YYYY-MM-DD`), from a month before. */ val endsOn: String? = null)

data class ComposerMode(val option: String, val id: String, val name: String, val selected: Boolean)

/** `variantOf`: the base model's id and the provider's own word for the mode ("fast"). */
data class ModelVariant(val model: String, val label: String)

/** One speed of a model: the model row to set, and its label. */
data class ModelSpeed(val choice: ModelChoice, val label: String)

/**
 * One model of a picker, shown once: its modes (faster speeds) are choices inside it. A mode whose base isn't listed is a
 * group of its own with no modes. Grouping follows `variantOf` only, never a name.
 */
data class ModelGroup(
    /** The base model, or an orphan mode's own row. */
    val base: ModelChoice,
    val modes: List<ModelChoice> = emptyList(),
) {
    val id: String get() = base.id
    val hasModes: Boolean get() = modes.isNotEmpty()

    /** What the row says: the model's name, and for an orphan mode its label too (unless the name already says it). */
    val title: String
        get() {
            val v = base.variantOf ?: return base.name
            return if (base.name.contains(v.label, ignoreCase = true)) base.name else "${base.name} \u00B7 ${shown(v.label)}"
        }

    /** The row in a list to pick from: the title, and the day its provider ends the model when that is near. */
    val row: String get() = title + ends

    /** The same with the short name, where the list is narrow. */
    val shortRow: String get() = (base.shortName ?: title) + ends

    private val ends: String
        get() {
            val day = base.endsOn?.let { runCatching { java.time.LocalDate.parse(it) }.getOrNull() } ?: return ""
            return " \u00B7 ends ${day.format(java.time.format.DateTimeFormatter.ofPattern("d MMM"))}"
        }

    /** The model is this group's base or one of its modes. */
    fun contains(model: String?): Boolean = model != null && (base.id == model || modes.any { it.id == model })

    /** Standard (the base), then each mode by its label. */
    val speeds: List<ModelSpeed>
        get() = listOf(ModelSpeed(base, "Standard")) + modes.map { ModelSpeed(it, shown(it.variantOf?.label ?: it.name)) }

    /** What the person chose in the group, as words: "Standard" or the mode's label; `null` when the model isn't here or it has no modes. */
    fun speedOf(model: String?): String? = if (!hasModes || !contains(model)) null else speeds.firstOrNull { it.choice.id == model }?.label

    companion object {
        /** A label as drawn: its first letter capital ("fast" is "Fast"). */
        fun shown(label: String): String = label.replaceFirstChar { it.uppercase() }

        /** Each base model once, in the order listed, with its modes; a mode with no listed base stays a row of its own. */
        fun groups(models: List<ModelChoice>): List<ModelGroup> {
            val baseIds = models.filter { it.variantOf == null }.map { it.id }.toSet()
            val rows = models.filter { it.variantOf == null || it.variantOf.model !in baseIds }
            return rows.map { row -> ModelGroup(row, if (row.variantOf == null) models.filter { it.variantOf?.model == row.id } else emptyList()) }
        }

        /** The row that holds the model. */
        fun groupOf(model: String?, groups: List<ModelGroup>): ModelGroup? = groups.firstOrNull { it.contains(model) }

        /** "GPT-5 \u00B7 Fast": what a collapsed row says for the current model. */
        fun summary(model: String?, models: List<ModelChoice>): String? {
            val g = groupOf(model, groups(models)) ?: return null
            val speed = g.speedOf(model)
            return if (speed != null && speed != "Standard") "${g.title} \u00B7 $speed" else g.title
        }
    }
}

/**
 * What the composer of one conversation or session may offer, read from the doors a phone may call today. A kind with nothing
 * behind it is empty or `null`, and its row is left out of the picker: there are no placeholder rows.
 */
data class ComposerOffers(
    /** `session.stageImage`: Photos, and Camera where the phone has one. Files have no door on the `remote` list. */
    val pictures: Boolean = false,
    /** `command.list` and `command.run`: the Plugins row, when any command is listed. */
    val commands: List<PluginCommand> = emptyList(),
    /** `session.setModel`'s effort: the session's own levels and the one set now. Empty: no Effort row. */
    val efforts: List<String> = emptyList(),
    val effort: String? = null,
    /** `session.setModel`'s model, for a coding session that lets it be changed. Empty: no Model row. */
    val models: List<ModelChoice> = emptyList(),
    val model: String? = null,
    /** A file the person may send (`stageFile`), up to `fileLimit` bytes: the Files row. Nothing offered, no row. */
    val files: Boolean = false,
    val fileLimit: Long? = null,
    /** How many files one message may carry. */
    val fileCount: Int? = null,
    val modes: List<ComposerMode> = emptyList(),
    /** The session's agent has a plan mode: [PermissionLevel.Plan] can be chosen. */
    val plans: Boolean = false,
    /** The levels that mean something else for its agent, by id: the line shown in place of the level's own. */
    val levelNotes: Map<String, String> = emptyMap(),
) {
    val isEmpty: Boolean get() = !pictures && !files && commands.isEmpty() && efforts.isEmpty() && models.isEmpty() && modes.isEmpty()
}

enum class ConversationKind { bot, codingSession }

/** A picture staged for the next message (`session.stageImage` wrote it; `path` is what `session.send` takes). */
class StagedImage(val path: String, val thumbnail: ByteArray) {
    val id: String get() = path
    override fun equals(other: Any?) = other is StagedImage && other.path == path
    override fun hashCode() = path.hashCode()
}

/**
 * An `AskUserQuestion` call waiting in a conversation (`session.answer` answers it): one to four questions, drawn whole and
 * answered together, as the desktop's card does. Each answer is keyed by its question's text.
 */
data class AskQuestion(
    val callId: String, val questions: List<Part>,
    /** The environment takes a skip of an agent's question: the agent goes on without an answer. An older one doesn't say so. */
    val canSkip: Boolean = false,
) {
    /** A call of one question. */
    constructor(callId: String, header: String? = null, text: String, options: List<Option>, multiSelect: Boolean = false) :
        this(callId, listOf(Part(header, text, options, multiSelect)))

    /** One question of the call: its header, its text, its options. */
    data class Part(val header: String? = null, val text: String, val options: List<Option>, val multiSelect: Boolean = false,
        /** The finished plan it asks about (markdown): drawn with its two answers (`PlanComposer`). */ val plan: String? = null)

    /** `detail` is the option's description and `preview` its preview (a snippet drawn beside it): the computer's text, plain. */
    data class Option(val label: String, val detail: String? = null, val preview: String? = null)
    val id: String get() = callId

    companion object {
        /** The two answers to a finished plan; words of the person's own mean the second. */
        const val START = "Start"
        const val KEEP_PLANNING = "Keep planning"
    }
}

/**
 * What the person has chosen so far for one question call: per question, the options picked and the words typed in its
 * "Something else" box. [answers] is there only once every question has one.
 */
data class QuestionDraft(
    val question: AskQuestion,
    /** Per question (its index in the call): the options picked, by index. */
    val picked: Map<Int, Set<Int>> = emptyMap(),
    /** Per question: the words typed instead of (or as well as) an option. */
    val other: Map<Int, String> = emptyMap(),
) {
    fun isPicked(option: Int, part: Int): Boolean = picked[part]?.contains(option) == true

    /** Picks or unpicks an option: one question's pick never touches another's. A single-choice question keeps one. */
    fun toggle(option: Int, part: Int): QuestionDraft {
        val p = question.questions.getOrNull(part) ?: return this
        if (option !in p.options.indices) return this
        val set = picked[part] ?: emptySet()
        val next = if (p.multiSelect) (if (option in set) set - option else set + option) else (if (option in set) emptySet() else setOf(option))
        return copy(picked = picked + (part to next))
    }

    fun typed(part: Int, words: String): QuestionDraft = if (part in question.questions.indices) copy(other = other + (part to words)) else this

    /** One question's answer as the engine takes it: the picked labels in their order, then the typed words. */
    fun answer(part: Int): String {
        val p = question.questions.getOrNull(part) ?: return ""
        val labels = (picked[part] ?: emptySet()).sorted().filter { it in p.options.indices }.map { p.options[it].label }
        return (labels + listOfNotNull(other[part]?.trim()?.ifEmpty { null })).joinToString(", ")
    }

    /** How many of the call's questions still have no answer. */
    val unanswered: Int get() = question.questions.indices.count { answer(it).isEmpty() }

    /**
     * Every question's answer, keyed by its own text exactly as the engine sent it; `null` while one has none. Questions that read
     * the same share a key: its value then says each one's answer, by the question's header or its place ("Question 2: Blue").
     */
    val answers: Map<String, String>?
        get() = if (unanswered > 0 || question.questions.isEmpty()) null else question.questions.indices.groupBy { question.questions[it].text }.mapValues { (_, places) ->
            if (places.size == 1) return@mapValues answer(places[0])
            val headers = places.map { question.questions[it].header ?: "" }
            val named = headers.none { it.isEmpty() } && headers.toSet().size == headers.size
            places.withIndex().joinToString("\n") { (n, i) -> "${if (named) headers[n] else "Question ${i + 1}"}: ${answer(i)}" }
        }
}

/** A file staged for the next message: what the engine wrote, and how it reads in the chip. */
data class StagedFile(val path: String, val name: String, val size: Long) {
    val id: String get() = path
}

/** The engine refused a file over its limit (bytes). */
class FileTooLarge(val limit: Long) : Exception("file over $limit bytes")

/** What a new bot is made from: the models the computer offers, and its default. */
data class NewBotOptions(val models: List<ModelChoice>, val defaultModel: String? = null)

/** The engine refused something and said why in words meant for the person (a bot over the day's limit, for one). */
class EngineRefusal(message: String) : Exception(message)

/** "840 KB", "1.2 MB", "1.24 GB": a size as the iPhone and a Mac write it, in thousands. */
fun byteCount(bytes: Long): String {
    if (bytes < 1000) return "$bytes bytes"
    val units = listOf("KB", "MB", "GB")
    // (Rounded up to a thousand it is one of the next: 999,960 bytes are 1 MB.)
    var v = bytes / 1000.0; var u = 0
    while (u < units.size - 1 && String.format(java.util.Locale.US, "%.${u}f", v).toDouble() >= 1000) { v /= 1000; u++ }
    val n = String.format(java.util.Locale.US, "%.${u}f", v)
    return "${if (u == 0) n else n.trimEnd('0').trimEnd('.')} ${units[u]}"
}
