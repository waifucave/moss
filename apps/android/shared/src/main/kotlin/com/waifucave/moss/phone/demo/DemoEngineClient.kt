package com.waifucave.moss.phone.demo

import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.client.MessagePage
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.phoneText
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import java.lang.reflect.Proxy

/** What the demo doesn't have answers as an environment that doesn't offer it. */
class NotInDemo : UnsupportedOperationException("not in the demo")
private object Refusing {
    val tools = Proxy.newProxyInstance(CodeTools::class.java.classLoader, arrayOf(CodeTools::class.java)) { _, _, _ -> throw NotInDemo() } as CodeTools
}

/**
 * The demo's engine: made-up bots and sessions in memory ([DemoContent]), gone when the demo is left. It has no link, no key and no store, and holds nothing of
 * the real client, so a pairing can't be made, seen or changed from here. All of it runs in [scope], the screen's.
 */
class DemoEngineClient(
    private val content: DemoContent, private val scope: CoroutineScope,
    /** How long an answer takes. */ private val pace: Long = 1_600,
    /** Unpairing in the demo's Settings leaves the demo. */ private val leave: () -> Unit = {},
) : EngineClient {
    private val computer = PairedComputer(content.environment, "Phone")
    private val events = MutableSharedFlow<EngineEvent>(extraBufferCapacity = 256)
    private val said = mutableMapOf<String, List<ChatMessage>>()
    private val unread = content.bots.filter { it.unread }.map { it.id }.toMutableSet()
    private val asking = linkedMapOf<String, Pair<Card, DemoContent.Asks>>()
    private class Wanted(val prompt: SecretPrompt, val key: DemoContent.Key, val session: String)
    private val keys = mutableListOf<Wanted>()
    /** What the bots may do without asking: one of a bot's two levels. */
    private var level = "ask-risky"
    private val working = mutableMapOf<String, Job>()
    private var count = 0
    private var bots: List<Bot>
    private var rows: List<SessionRow>

    init {
        val now = now()
        fun messages(id: String, all: List<DemoContent.Said>, other: MessageRole) =
            all.mapIndexed { i, m -> ChatMessage("$id#$i", if (m.me) MessageRole.user else other, m.text, now - m.ago * 60_000) }
        bots = content.bots.map { Bot(it.id, it.name, face = it.face, state = BotState.idle, computer = content.environment, mainSession = "s-${it.id}") }
        rows = content.sessions.map {
            SessionRow(it.id, computer = content.environment, title = it.title, status = SessionStatus.idle, startedAt = now - (it.ago + 60) * 60_000, updatedAt = now - it.ago * 60_000,
                backend = "moss-code", model = "demo", root = it.root, level = "ask-risky", chat = it.chat)
        }
        for (b in content.bots) said["s-${b.id}"] = messages(b.id, b.messages, MessageRole.bot).map { it.copy(message = it.id) }
        for (s in content.sessions) said[s.id] = messages(s.id, s.messages, MessageRole.agent)
    }

    private fun now() = System.currentTimeMillis()
    private fun tell(event: EngineEvent) { events.tryEmit(event) }
    private fun botOf(session: String) = bots.firstOrNull { it.mainSession == session }
    private fun summary(b: Bot) = BotSummary(b.id, said[b.mainSession]?.lastOrNull()?.let {
        BotSummary.Last(it.text, if (it.role == MessageRole.user) BotSummary.From.user else BotSummary.From.bot, it.at) }, b.id in unread)
    private fun change(session: String, edit: (SessionRow) -> SessionRow) {
        val row = rows.firstOrNull { it.id == session } ?: return
        val next = edit(row).copy(updatedAt = now())
        rows = rows.map { if (it.id == session) next else it }
        tell(EngineEvent.SessionChanged(next))
    }

    // The environment.

    override suspend fun pairedComputer() = computer
    override suspend fun connectionState(): ConnectionState = ConnectionState.Connected
    override fun events(): Flow<EngineEvent> = events
    override suspend fun beginPairing(code: String): PairingProposal = throw PairingException(PairingError.unreachable)
    override suspend fun confirmPairing(proposal: PairingProposal): PairedComputer = throw PairingException(PairingError.unreachable)
    override suspend fun cancelPairing(proposal: PairingProposal) {}
    /** Only the environment that was pressed: a press on one that isn't there any more takes nothing. */
    override suspend fun unpair(pressed: String?) { if (pressed == null || pressed == computer.id) leave() }
    override suspend fun codeDirectory() = CodeDirectory(listOf(CodeEnvironment(content.environment, "online")), linksAvailable = true)
    /** The phone's own pages of Settings are the demo's too; of an environment's, the bots' level. */
    override suspend fun settingsList(computer: String?) = listOf(SettingsComputerList(content.environment, "demo", isSelf = true, online = true, entries = listOf(levelEntry())))
    private fun levelEntry() = SettingsEntry("computer.level", "levels", "Approval level", help = "What bots and agents on this environment may do without asking you.",
        apps = listOf("moss"), kind = "choice",
        choices = listOf(SettingChoice(SettingValue.Text("ask-risky"), "Ask if risky"), SettingChoice(SettingValue.Text("automatic"), "Fully automatic", confirm = true)),
        value = SettingValue.Text(level), change = SettingChange.confirm, asOf = now())
    override suspend fun settingsSet(computer: String, id: String, value: SettingValue, confirmed: Boolean): SettingsEntry {
        val next = (value as? SettingValue.Text)?.value
        if (id != "computer.level" || next !in listOf("ask-risky", "automatic")) throw NotInDemo()
        if (next == "automatic" && level != next && !confirmed) throw SettingsRefused("Confirm this change first.")
        level = next!!
        tell(EngineEvent.SettingsChanged(content.environment, listOf(id)))
        return levelEntry()
    }
    override val code: CodeTools = object : CodeTools by Refusing.tools {
        override val controls = MutableStateFlow(PhoneControls())
        override suspend fun compare(id: String, base: String?, target: String?) = sessionChanges(id)
        override suspend fun search(query: String): HistoryHits {
            val hits = rows.flatMap { row -> said[row.id].orEmpty().filter { query.isNotBlank() && it.text.contains(query, true) }
                .map { HistoryHit(row.id, null, it.text, it.role == MessageRole.user) } }
            return HistoryHits(hits, false, false, emptyList())
        }
        override val terminalText = MutableStateFlow<Map<String, TerminalText>>(emptyMap())
    }

    // Bots and sessions.

    override suspend fun bots() = bots
    override suspend fun botSummaries() = bots.map(::summary)
    override suspend fun conversation(bot: String, before: Long?, limit: Int): MessagePage =
        history((bots.firstOrNull { it.id == bot } ?: throw NotInDemo()).mainSession, before, limit)
    override suspend fun markRead(bot: String) { if (unread.remove(bot)) bots.firstOrNull { it.id == bot }?.let { tell(EngineEvent.BotSummaryChanged(summary(it))) } }
    /** The other tabs are there, with nothing in them yet. */
    override suspend fun routines(bot: String) = RoutineListing(emptyList())
    override suspend fun library(ask: LibraryAsk, cursor: String?) = LibraryPage(emptyList(), null)
    override suspend fun librarySpace() = LibrarySpace(content.environment, 0, 0)
    override suspend fun watchableTabs(on: String?) = emptyList<ViewableTab>()
    override suspend fun sessions() = rows
    override suspend fun history(session: String, before: Long?, limit: Int) = MessagePage(session, if (before == null) said[session].orEmpty() else emptyList())
    override suspend fun memberActivity(session: String): String? = null
    override suspend fun newBotOptions() = NewBotOptions(listOf(ModelChoice("demo", "Demo")), "demo")
    private val tasks = mutableMapOf<String, String>()
    internal fun task(id: String) = tasks[id].orEmpty()
    internal fun saveTask(id: String, text: String) { tasks[id] = text }
    override suspend fun createBot(name: String, model: String?, instructions: String?): Bot {
        val id = "demo-bot-${++count}"
        saveTask(id, instructions.orEmpty())
        return Bot(id, name, state = BotState.idle, computer = content.environment, mainSession = "s-$id").also { bots = bots + it; said[it.mainSession] = emptyList(); tell(EngineEvent.BotChanged(it)) }
    }
    override suspend fun backends(computer: String?) = listOf(AgentBackend("moss-code", "MOSS Code"))
    override suspend fun startOptions(backend: String, computer: String?) = BackendOptions(backend, models = listOf(ModelOption("demo", "Demo")), defaultModel = "demo")
    // No file paths or switches are handed to the system.
    private val awake = mutableMapOf<String, Boolean>()
    private val fileName = "gallery.ts"
    private val before = "image.loading = 'eager';"
    private val after = "image.loading = near(image) ? 'eager' : 'lazy';"
    override suspend fun sessionChanges(id: String) = SessionChanges(listOf(FileChange(fileName, "modified", 1, 1,
        listOf(PatchLine("del", before, old = 1), PatchLine("add", after, new = 1)))))
    override suspend fun sessionFiles(id: String, path: String, offset: Long): SessionFilePage {
        // A chat has a folder of its own, with nothing in it yet.
        if (path.isEmpty() && rows.any { it.id == id && it.chat }) return SessionFilePage(entries = emptyList())
        if (path.isEmpty()) return SessionFilePage(entries = listOf(FolderItem(fileName, false)))
        val bytes = after.toByteArray()
        if (path != fileName || offset !in 0L..bytes.size.toLong()) throw NotInDemo()
        return SessionFilePage(data = bytes.copyOfRange(offset.toInt(), bytes.size), size = bytes.size.toLong(), modified = 1)
    }
    override suspend fun sessionOptions(id: String) = SessionOptions(awake[id] == true, emptyList())
    override suspend fun setSessionOption(id: String, change: SessionOption) {
        if (change is SessionOption.Awake) awake[id] = change.on
    }
    override suspend fun setSessionLevel(session: String, level: String, confirmed: Boolean): com.waifucave.moss.phone.client.LevelChange {
        change(session) { it.copy(level = level) }
        return com.waifucave.moss.phone.client.LevelChange()
    }
    override suspend fun setSessionIcon(session: String, icon: String?) = change(session) { it.copy(icon = icon) }
    override suspend fun organizeSession(id: String, edit: SessionEdit) {
        if (edit is SessionEdit.Archived && edit.value) awake.remove(id)
        change(id) { it.edited(edit) }
    }
    override suspend fun recentStart() = RecentStart(RecentStart.Choice("moss-code", "demo"), roots = content.sessions.filterNot { it.chat }.map { it.root }.distinct())
    override suspend fun startSession(request: StartRequest): String {
        val id = "demo-session-${++count}"
        val row = SessionRow(id, computer = content.environment, status = SessionStatus.idle, startedAt = now(), updatedAt = now(), backend = "moss-code", model = "demo", root = request.root, chat = request.chat, level = "ask-risky")
        rows = listOf(row) + rows
        said[id] = emptyList()
        tell(EngineEvent.SessionChanged(row))
        return id
    }

    // Talking.

    override suspend fun composerOffers(session: String, kind: ConversationKind) = ComposerOffers(pictures = true, files = true, fileLimit = 50L * 1024 * 1024, fileCount = 10)
    /** Nothing is copied or sent: only that there was something is kept. */
    override suspend fun stageImage(session: String, data: ByteArray) = "demo/picture-${++count}"
    override suspend fun stageFile(session: String, name: String, data: ByteArray) = StagedFile("demo/${++count}/$name", name, data.size.toLong())

    override suspend fun react(session: String, message: String, piece: String, emoji: String?, words: String) {
        said[session] = said[session].orEmpty().map { if (it.id == message) it.reacted(true, piece, emoji) else it }
        tell(EngineEvent.Reacted(session, message, true, piece, emoji))
    }
    override suspend fun thread(session: String, message: String): MessagePage {
        val all = said[session].orEmpty()
        val first = all.firstOrNull { it.id == message }?.thread ?: message
        return MessagePage(session, all.filter { (it.thread ?: it.id) == first })
    }
    override suspend fun send(session: String, text: String, clientMessageId: String, images: List<String>, files: List<String>) =
        send(session, text, clientMessageId, images, files, null, null)
    override suspend fun send(session: String, text: String, clientMessageId: String, images: List<String>, files: List<String>, replyTo: String?, on: HeldBubble?) {
        if (said[session].orEmpty().any { it.id == clientMessageId }) return
        val parent = said[session]?.firstOrNull { it.id == replyTo }
        say(session, ChatMessage(clientMessageId, MessageRole.user, text, now()).answers(parent?.let {
            ReplyLink(it.id, it.thread ?: it.id, ReplyLink.Said(it.role == MessageRole.user, it.text), on)
        }))
        val of = botOf(session)
        val reply = if (images.isEmpty() && files.isEmpty()) content.reply(text, code = of == null) else DemoContent.Reply(emptyList(), phoneText("Thinking"), content.picture, null)
        change(session) { it.copy(status = SessionStatus.prompting, title = it.title ?: text.take(60)) }
        tell(EngineEvent.StatusLine(session, reply.doing))
        tell(EngineEvent.TurnStep(session, reply.doing))
        working[session]?.cancel()
        working[session] = scope.launch {
            delay(pace)
            when {
                reply.key != null && of != null -> askKey(reply.key, session, of)
                reply.card != null && !automatic(session) -> ask(reply.card, session, of)
                else -> finish(session, reply.say ?: reply.card?.yes)
            }
        }
    }
    /** Fully automatic asks nobody: a bot by the environment's level, a session by its own. */
    private fun automatic(session: String) = (if (botOf(session) != null) level else rows.firstOrNull { it.id == session }?.level) == "automatic"
    override suspend fun stop(session: String) {
        working[session]?.cancel()
        if (keys.removeAll { it.session == session }) tell(EngineEvent.SecretPromptsChanged)
        asking.values.firstOrNull { it.first.session == session }?.let { (card) -> asking.remove(card.id); tell(EngineEvent.CardResolved(card.id)) }
        finish(session, null)
    }
    private fun say(session: String, line: ChatMessage) {
        var message = if (botOf(session) == null) line else line.copy(message = line.id)
        val parent = said[session]?.lastOrNull()
        if (line.role == MessageRole.bot && parent?.role == MessageRole.user) {
            parent.thread?.let { message = message.answers(ReplyLink(parent.id, it, ReplyLink.Said(true, parent.text))) }
        }
        said[session] = said[session].orEmpty() + message
        tell(EngineEvent.Message(session, message))
        botOf(session)?.let { tell(EngineEvent.BotSummaryChanged(summary(it))) }
    }
    private fun finish(session: String, words: String?) {
        working.remove(session)
        if (words != null) say(session, ChatMessage("demo-answer-${++count}", if (botOf(session) == null) MessageRole.agent else MessageRole.bot, words, now()))
        tell(EngineEvent.TurnStep(session, null))
        tell(EngineEvent.StatusLine(session, null))
        change(session) { it.copy(status = SessionStatus.idle) }
        if (words != null) tell(EngineEvent.AnswerFinished)
    }

    // Cards.

    private fun ask(asks: DemoContent.Asks, session: String, bot: Bot?) {
        val names = asks.fields.indices.map { "field$it" }
        val card = Card("demo-card-${++count}", "demo", content.environment, session, bot?.id, issuedAt = now(), expiresAt = now() + 24 * 3_600_000L, hash = "demo",
            fields = names.zip(asks.fields.map { SealedValue.Text(it.second) }).toMap(),
            options = listOf(CardOption("allow", CardOption.Kind.approve, asks.allow), CardOption("deny", CardOption.Kind.deny, asks.deny)),
            say = CardSay(asks.ask.replace("{bot}", bot?.name.orEmpty()), labels = names.zip(asks.fields.map { it.first }).toMap()))
        rest(session)
        asking[card.id] = card to asks
        tell(EngineEvent.CardRequested(card))
    }
    /** A decision can wait indefinitely. The work indication ends before it is shown. */
    private fun rest(session: String) {
        working.remove(session)
        tell(EngineEvent.TurnStep(session, null))
        tell(EngineEvent.StatusLine(session, null))
        change(session) { it.copy(status = SessionStatus.idle) }
    }

    // A key: the card, and what stays of it in the chat, which is its name. The value goes no further than this call.

    private fun askKey(key: DemoContent.Key, session: String, bot: Bot) {
        rest(session)
        keys.removeAll { it.session == session }
        keys += Wanted(SecretPrompt("demo-key-${++count}", bot.id, key.name, key.purpose.replace("{bot}", bot.name), false), key, session)
        tell(EngineEvent.SecretPromptsChanged)
    }
    override suspend fun pendingSecrets() = keys.map { it.prompt }
    override suspend fun submitSecret(prompt: SecretPrompt, value: String): Boolean {
        val asked = keys.firstOrNull { it.prompt.request == prompt.request }
        if (asked == null || value.isEmpty()) return false
        keys.remove(asked)
        val row = ChatMessage(prompt.request, MessageRole.note, prompt.name, now(), savedSecret = prompt.name)
        said[asked.session] = said[asked.session].orEmpty() + row
        tell(EngineEvent.Message(asked.session, row))
        tell(EngineEvent.SecretPromptsChanged)
        finish(asked.session, asked.key.yes)
        return true
    }
    override suspend fun refuseSecret(prompt: SecretPrompt): Boolean {
        val asked = keys.firstOrNull { it.prompt.request == prompt.request } ?: return false
        keys.remove(asked)
        tell(EngineEvent.SecretPromptsChanged)
        finish(asked.session, asked.key.no)
        return true
    }
    override suspend fun cards() = asking.values.map { it.first }
    override suspend fun shows(card: Card, app: PhoneApp) = true
    override suspend fun answer(card: Card, option: CardOption, children: List<String>) {
        val (asked, asks) = asking.remove(card.id) ?: throw CardAnswerException(CardAnswerError.answeredElsewhere)
        tell(EngineEvent.CardResolved(card.id))
        finish(asked.session!!, if (option.kind == CardOption.Kind.approve) asks.yes else asks.no)
    }

    // Not in the demo.

    override suspend fun moveStand(session: String): MoveStand? = null
    override suspend fun move(session: String, act: MoveAct): String? = throw NotInDemo()
    override suspend fun finishProject(session: String) = throw NotInDemo()
    override suspend fun unlockAbout(card: String): UnlockAbout? = null
    override suspend fun unlockEnter(card: String, about: UnlockAbout, password: String, keep: Boolean): String? = throw NotInDemo()
    override suspend fun setMode(session: String, option: String, mode: String) = throw NotInDemo()
    override suspend fun setModel(session: String, model: String?, effort: String?) = throw NotInDemo()
    override suspend fun filePiece(at: FileAt, offset: Long): FilePiece = throw NotInDemo()
    override suspend fun runCommand(session: String, command: String) = throw NotInDemo()
    override suspend fun pendingQuestion(session: String): AskQuestion? = null
    override suspend fun answerQuestion(session: String, question: AskQuestion, answers: Map<String, String>) = throw NotInDemo()
    override suspend fun skipQuestion(session: String, question: AskQuestion) = throw NotInDemo()
    override suspend fun watchTab(id: String, on: String?): TabWatching = throw NotInDemo()
}
