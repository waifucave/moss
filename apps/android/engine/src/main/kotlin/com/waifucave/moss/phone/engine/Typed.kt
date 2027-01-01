package com.waifucave.moss.phone.engine

import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phonecore.ItemKind
import com.waifucave.moss.phonecore.WorkMark
import com.waifucave.moss.phonecore.QuestionEnd
import com.waifucave.moss.phonecore.SessionItem
import com.waifucave.moss.phonecore.DeliveryState as CDeliveryState
import com.waifucave.moss.phonecore.TaskEnd as CTaskEnd
import com.waifucave.moss.phonecore.Disposition as CDisposition
import com.waifucave.moss.phonecore.AgentBackend as CBackend
import com.waifucave.moss.phonecore.ApprovalOutcome as COutcome
import com.waifucave.moss.phonecore.CommandApproval as CApproval
import com.waifucave.moss.phonecore.AgentEnd as CEnd
import com.waifucave.moss.phonecore.VariantOf as CVariant
import com.waifucave.moss.phonecore.WarningKind as CWarning
import com.waifucave.moss.phonecore.AskQuestion as CQuestion
import com.waifucave.moss.phonecore.BackendOptions as COptions
import com.waifucave.moss.phonecore.Bot as CBot
import com.waifucave.moss.phonecore.BotFace as CFace
import com.waifucave.moss.phonecore.BotState as CBotState
import com.waifucave.moss.phonecore.BotSummary as CSummary
import com.waifucave.moss.phonecore.ComposerOffers as COffers
import com.waifucave.moss.phonecore.MessageFrom as CFrom
import com.waifucave.moss.phonecore.ModelsList as CModels
import com.waifucave.moss.phonecore.RecentStart as CRecent
import com.waifucave.moss.phonecore.SessionKind as CKind
import com.waifucave.moss.phonecore.SessionRow as CRow
import com.waifucave.moss.phonecore.SessionStatus as CStatus
import com.waifucave.moss.phonecore.Notice as CNotice
import com.waifucave.moss.phonecore.ReplyFile as CReplyFile
import com.waifucave.moss.phonecore.ReplyNote as CReplyNote
import com.waifucave.moss.phonecore.SettingBelongs as CSettingBelongs
import com.waifucave.moss.phonecore.SettingChange as CSettingChange
import com.waifucave.moss.phonecore.SettingChoice as CSettingChoice
import com.waifucave.moss.phonecore.SettingValue as CSettingValue
import com.waifucave.moss.phonecore.SettingsComputerList as CSettingsComputerList
import com.waifucave.moss.phonecore.SettingsEntry as CSettingsEntry

/**
 * The core's typed records (`native/phone-core/src/engine.rs`, decoded once in Rust for both phones) as the screens'
 * models. Pure mapping, no JSON: a value the core reads as `Other` maps to its plainest meaning here.
 */
object Typed {
    fun face(f: CFace?): BotFaceSpec? = f?.let { BotFaceSpec(it.shape, it.color, it.eyes, it.temper, it.seed?.toLong(), it.material) }

    fun state(s: CBotState?): BotState? = when (s) {
        is CBotState.Idle -> BotState.idle
        is CBotState.Thinking -> BotState.thinking
        is CBotState.Asleep -> BotState.asleep
        is CBotState.Paused -> BotState.paused
        else -> null
    }

    /** An engine notice: counts clamped into an Int (the core caps a list at 200; a count is the engine's own number). */
    fun notice(n: CNotice) = EngineNotice(n.id, n.text, n.names, n.more?.toLong()?.coerceAtMost(Int.MAX_VALUE.toLong())?.toInt(), n.first, n.at,
        n.count.toLong().coerceAtMost(Int.MAX_VALUE.toLong()).toInt(), n.seen, n.warning?.let(::warning), n.said, n.told?.let(::told), n.toldSaid?.let(::told))
    fun told(t: com.waifucave.moss.phonecore.Told) = com.waifucave.moss.phone.model.Told(t.key, t.names.associate { it.name to it.value })

    fun bot(b: CBot) = Bot(b.id, b.name, b.model, b.effort, face(b.face), state(b.state), b.computer, b.mainSession, portrait = b.portrait)

    fun order(o: com.waifucave.moss.phonecore.BotOrder) = com.waifucave.moss.phone.model.BotOrder(o.pinned, o.others)
    fun summary(s: CSummary) = BotSummary(
        s.id,
        s.last?.let { l ->
            BotSummary.Last(l.text, when (l.from) { is CFrom.User -> BotSummary.From.user; is CFrom.Bot -> BotSummary.From.bot; else -> BotSummary.From.note }, l.at)
        },
        s.unread,
    )

    fun kind(k: CKind): String = when (k) {
        is CKind.Bot -> "bot"
        is CKind.SideThread -> "side-thread"
        is CKind.Agent -> "agent"
        is CKind.Coding -> "coding"
        is CKind.Other -> k.value
    }

    fun status(s: CStatus): SessionStatus = when (s) {
        is CStatus.Starting -> SessionStatus.starting
        is CStatus.Ready -> SessionStatus.ready
        is CStatus.Prompting -> SessionStatus.prompting
        is CStatus.Cancelling -> SessionStatus.cancelling
        is CStatus.Idle -> SessionStatus.idle
        is CStatus.Stopped -> SessionStatus.stopped
        is CStatus.Failed -> SessionStatus.failed
        else -> SessionStatus.idle
    }

    fun session(r: CRow) = SessionRow(
        codingProject = r.projectId?.let { id -> r.projectName?.let { name -> CodingProject(id, name) } },
        id = r.id, kind = kind(r.kind), bot = r.bot, parent = r.parent, computer = r.computer, title = r.title, status = status(r.status),
        startedAt = r.startedAt, updatedAt = r.updatedAt, backend = r.backend, model = r.model, root = r.root, branch = r.branch,
        changes = r.changes?.toInt(), needsYou = r.needsYou?.let { NeedsYou(it.cards.toInt(), it.questions.toInt()) },
        waiting = r.waiting?.let { SessionWaiting(it.tasks.toInt(), it.children.toInt(), it.app) }, archived = r.archived, pinned = r.pinned,
        sideOf = r.sideOf, placed = r.placed, under = r.under, seen = r.seen, chat = r.chat, version = r.version?.let { ChatVersion(it.root, it.from, it.at, it.files) },
        branchOf = r.branchOf, startedBy = r.startedBy,
        manyAgents = r.manyAgents?.let { AgentProgress(it.call, it.running, it.finished, it.tokens) },
        pinsAt = r.pinsAt,
        inputQuestion = r.inputQuestion?.let { InputQuestion(it.seq, it.start, it.end) },
        closing = r.closing?.let { ClosingCard(it.id, it.recap, it.ask, it.actions) },
        level = r.level, // the core keeps only the ids it knows, and `plan:` with one of them while it plans; none (an older engine) means the session follows its computer's level
        icon = r.icon, // the person's pick (`SessionIcon`'s form is checked by the core); one this phone doesn't draw falls back to the default pick
    )

    /**
     * One item of a session's log as a conversation shows it, or `null` for what it doesn't show. A bot's replies are the
     * bot's, a coding session's the agent's; `deviceName` names another device a user message came from (`null`: this phone).
     */
    fun message(i: SessionItem, bot: Boolean, deviceName: (String) -> String?): ChatMessage? {
        val m = said(i, bot, deviceName) ?: return null
        val n = i.note ?: return m
        return m.copy(message = n.message, withMessage = n.withMessage, reaction = n.bot, reactions = n.person.associate { it.piece to it.emoji }, edited = n.edited != null)
            .answers(n.replyTo?.let { link(it, i.session) })
    }

    /** The provider is asked again for the running turn; live only. */
    fun retry(i: SessionItem): TurnRetry? = (i.kind as? ItemKind.Retrying)?.let { TurnRetry(it.attempt.toInt(), it.most.toInt(), it.waitMs.coerceAtMost(600_000uL).toLong()) }

    /** Something of an answer came: a request that was tried again got through. (A task that ends, or a note, says nothing of it.) */
    fun answers(i: SessionItem): Boolean = i.action != null || when (val k = i.kind) {
        is ItemKind.Assistant, is ItemKind.ReplyFiles, is ItemKind.Thinking, is ItemKind.TurnStarted, is ItemKind.TurnEnded, is ItemKind.Compacted -> true
        is ItemKind.Other -> k.kind == "assistant_delta"
        else -> false
    }

    /** Ignore historical rows from before a move. A later turn or input supersedes the failure. */
    fun lastFailure(items: List<SessionItem>): Long? {
        for (i in items.asReversed()) {
            if (i.late) continue
            when (val k = i.kind) {
                is ItemKind.TurnEnded -> return i.seq.toLong().takeIf { k.reason == "error" }
                is ItemKind.User, is ItemKind.Assistant, is ItemKind.FromSession, is ItemKind.FromBot,
                is ItemKind.FromPlugin, is ItemKind.TurnStep -> return null
                else -> Unit
            }
        }
        return null
    }

    /** The person's words and files, or their bot's or agent's: what a page is read back to. */
    fun isSaid(i: SessionItem, bot: Boolean): Boolean {
        val m = message(i, bot) { null } ?: return false
        return m.role in setOf(MessageRole.user, MessageRole.bot, MessageRole.agent) && !m.takenBack && !(bot && m.forBot) && (m.text.isNotBlank() || m.files.isNotEmpty())
    }

    /** The answered message by the id it has here: the place in its own id is where it was written. */
    fun link(r: CReplyNote, session: String): ReplyLink {
        fun here(id: String) = "$session#${id.drop(1).substringBefore('-')}"
        return ReplyLink(here(r.message), here(r.thread), r.said?.let { ReplyLink.Said(it.byPerson, it.text, it.files, it.takenBack) }, r.on?.let { HeldBubble(it.piece, it.words) })
    }

    private fun said(i: SessionItem, bot: Boolean, deviceName: (String) -> String?): ChatMessage? {
        if (!bot) i.action?.let { action ->
            return ChatMessage(i.id, MessageRole.note, "", i.at,
                action = ToolAction(action.callId, action.parentCallId, action.name, action.failed,
                    longLabel = action.work is WorkMark.LongLabel, starts = action.work is WorkMark.Starting,
                    started = (action.work as? WorkMark.Started)?.session, unsent = action.work is WorkMark.Unsent, stopped = action.work is WorkMark.Stopped,
                    page = action.page, edited = action.edited, sends = action.sends, summary = action.summary))
        }
        fun quiet(line: QuietLine) = if (bot) null else quietLine(line, i.id, i.at)
        fun note(t: String) = t.takeIf { it.isNotBlank() }?.let { ChatMessage(i.id, MessageRole.note, it, i.at) }
        return when (val k = i.kind) {
            is ItemKind.SessionProposal -> if (bot) null else ChatMessage(i.id, MessageRole.note, "", i.at,
                proposal = WorkProposal(k.proposal, k.state, k.title, k.task, k.root, k.worktree, k.session, k.conversation))
            // A message that arrived `queued` waits for the next turn; later events change that (`DeliveryTracker`).
            is ItemKind.User -> ChatMessage(
                i.id, MessageRole.user, k.text, i.at,
                device = k.device?.let(deviceName),
                delivery = if (k.disposition is CDisposition.Queued) Delivery.Queued else null,
                answersQuestion = k.answersQuestion,
                files = k.files.map { replyFile(it) },
            )
            is ItemKind.Assistant -> {
                val files = k.files.map { replyFile(it) }
                if (k.text.isEmpty() && files.isEmpty()) null
                else ChatMessage(i.id, if (bot) MessageRole.bot else MessageRole.agent, k.text, i.at, files = files, page = k.page?.let { SentPage(it.call, it.from) })
            }
            is ItemKind.ReplyFiles -> k.files.takeIf { it.isNotEmpty() }?.let {
                ChatMessage(i.id, if (bot) MessageRole.bot else MessageRole.agent, "", i.at, files = it.map { f -> replyFile(f) }, replyCaption = k.caption)
            }
            // An agent's message names the agent (its backend isn't in the event: the plain name); its end says how it ended.
            is ItemKind.Agent -> ChatMessage.agentMessage(i.id, null, k.text, i.at, k.agent)
            is ItemKind.AgentFinished -> ChatMessage.agentFinished(i.id, k.backend, agentEnd(k.end), k.text, i.at, k.agent)
            is ItemKind.FromBot -> ChatMessage.report(i.id, k.bot?.let { "From bot $it" } ?: "From another bot", k.text, i.at)
            is ItemKind.FromSession -> ChatMessage.report(i.id, k.session?.let { "From session $it" } ?: "From another session", k.text, i.at)
            // A plugin's words, those of a connector's page with them: plain, and only the bot is told.
            is ItemKind.FromPlugin -> note(k.text)?.copy(forBot = true)
            // A command that waited for the person carries its outcome, which the screen says in the person's words. A note is its words, without the engine's label.
            is ItemKind.SavedSecret -> ChatMessage(i.id, MessageRole.note, k.name, i.at, savedSecret = k.name)
            is ItemKind.Note -> {
                k.approval?.let { ChatMessage(i.id, MessageRole.note, k.text, i.at, approval = approval(it)) } ?: note(k.text)?.copy(reportOf = i.reportOf, told = k.told?.let(::told))?.let {
                    // An older engine still sends the person two that only its bot needs.
                    if (bot && (k.label == "Plugin stopped" || k.label?.startsWith("Earlier on ") == true)) it.copy(forBot = true) else it
                }
            }
            // A card in a bot's chat; a coding session keeps its line.
            is ItemKind.Warning -> note(k.text)?.let { it.copy(told = k.told?.let(::told)).let { m -> if (bot) m.copy(warning = warning(k.warning)) else m.copy(lineWarning = warning(k.warning)) } }
            // A coding session's quiet lines, and what they go by (`QuietLines`). A bot's conversation has none.
            is ItemKind.TurnStarted -> quiet(QuietLine.Began)
            is ItemKind.ConnectionProblem -> quiet(QuietLine.Connection)
            is ItemKind.Compacted -> quiet(QuietLine.Compacted(k.tokens?.takeIf { it <= Long.MAX_VALUE.toULong() }?.toLong()))
            is ItemKind.TaskEnded -> quiet(QuietLine.Ended(FinishedTask(k.title, when (k.end) {
                CTaskEnd.COMPLETED -> FinishedTask.End.completed
                CTaskEnd.FAILED -> FinishedTask.End.failed
                CTaskEnd.STOPPED -> FinishedTask.End.stopped
            }), k.task))
            is ItemKind.MessageGone -> ChatMessage(i.id, if (k.byPerson) MessageRole.user else MessageRole.bot, "", i.at, takenBack = true)
            is ItemKind.TurnError -> ChatMessage(i.id, MessageRole.note, k.text, i.at,
                turnError = true, shortenChat = k.shorten, failureDetails = k.details, failureCode = k.code)
            is ItemKind.TurnEnded -> if (k.reason == "aborted" && !bot) note(DeliveryWords.interrupted) else null
            // A bot's agent start the engine refused: one line, naming the backend as the phone names agents.
            is ItemKind.AgentStartRefused -> ChatMessage.agentNotStarted(i.id, k.backend, k.reason, i.at)
            // A coding agent the bot started is up: its session's block.
            is ItemKind.AgentOpened -> if (bot) ChatMessage.agentOpened(i.id, k.agent, k.backend, k.title, i.at) else null
            // A question where it was asked, then how it closed (the core decided the ending once: `QuestionEnd`).
            is ItemKind.QuestionAsked -> k.question.questions.firstOrNull()?.let { q ->
                // Only drawn, never sent back: a hidden character reads as its escape. (The answer's own key stays as it came: [question].)
                val shown = com.waifucave.moss.phone.ui.Sealed::visible
                val parts = k.question.questions.map { p -> AskedQuestion.Part(p.header, shown(p.question), p.options.map { it.label }, p.multiSelect, p.plan) }
                ChatMessage(
                    i.id, MessageRole.question, shown(q.question), i.at,
                    question = AskedQuestion(k.question.callId, q.header, shown(q.question), q.options.map { it.label }, parts = parts),
                )
            }
            is ItemKind.QuestionResolved -> ChatMessage(i.id, MessageRole.question, "", i.at,
                question = AskedQuestion(k.callId, text = "", state = questionState(k.end), closing = true,
                    // A coding session's answer is told nowhere else: it stands under its question, found by its words as they are shown.
                    given = if (bot || k.toBot) null else k.answers.map { a ->
                        QuestionAnswer(com.waifucave.moss.phone.ui.Sealed.visible(a.question), listOfNotNull(a.answer, a.note).joinToString("\n")) }))
            // A reasoning block: one row by its block id, live and closed alike (a live event's seq is not its own place). A
            // bot's conversation has none.
            is ItemKind.Thinking -> if (bot) null else ChatMessage(ThinkingBlock.messageId(i.session, k.blockId), MessageRole.thinking, "", i.at,
                thinking = ThinkingBlock(k.blockId, k.live, k.title, k.text, k.hidden, k.truncated, k.durationMs))
            else -> null
        }
    }

    /** One file a reply showed, as the screens draw it: no path ever crosses. */
    fun replyFile(f: CReplyFile) = ChatReplyFile(
        n = f.n.toInt(), name = f.name, picture = f.picture, state = f.state,
        size = f.size?.takeIf { it in 0uL..Long.MAX_VALUE.toULong() }?.toLong(), preview = f.preview, file = f.file,
        shown = f.width?.let { w -> f.height?.let { h -> ChatReplyFile.Shown(w.toInt(), h.toInt()) } }, title = f.title, caption = f.caption,
    )

    /** A command's approval note as the screens' model: the outcome, the exit code, who stopped it and the command's first line. */
    fun approval(a: CApproval) = CommandApproval(
        outcome = when (val o = a.outcome) {
            is COutcome.Allowed -> CommandApproval.Outcome.Allowed
            is COutcome.Declined -> CommandApproval.Outcome.Declined
            is COutcome.Running -> CommandApproval.Outcome.Running
            is COutcome.Finished -> CommandApproval.Outcome.Finished
            is COutcome.Stopped -> CommandApproval.Outcome.Stopped
            is COutcome.TimedOut -> CommandApproval.Outcome.TimedOut
            is COutcome.CutOff -> CommandApproval.Outcome.CutOff
            is COutcome.NotRun -> CommandApproval.Outcome.NotRun
            is COutcome.Lapsed -> CommandApproval.Outcome.Lapsed
            is COutcome.Other -> CommandApproval.Outcome.Other(o.value)
        },
        exitCode = a.exitCode?.takeIf { it in Int.MIN_VALUE..Int.MAX_VALUE }?.toInt(), stoppedBy = a.stoppedBy, command = a.command,
    )
    /** A user message's seq as the delivery events name it, and whether it arrived queued. `null`: not a user message. */
    fun queuedUser(i: SessionItem): Boolean? = (i.kind as? ItemKind.User)?.let { it.disposition is CDisposition.Queued }

    /** An item's part in the delivery marks: a user message is noted as it arrived (read again, it keeps what newer events settled), and a bot's own, which it can take back; a `turn_started` or `message_delivery` changes the marks. */
    fun observe(i: SessionItem, t: DeliveryTracker, bot: Boolean = false): List<MarkChange> {
        if (bot && (i.kind is ItemKind.Assistant || i.kind is ItemKind.ReplyFiles)) t.message(i.seq.toLong(), false)
        queuedUser(i)?.let { t.message(i.seq.toLong(), it); return emptyList() }
        return deliveryChanges(i, t)
    }

    /** A person's own message with the mark the tracker holds for it now; any other message as it is. */
    fun withMark(i: SessionItem, m: ChatMessage, t: DeliveryTracker): ChatMessage =
        if (i.kind is ItemKind.User) m.copy(delivery = t.mark(i.seq.toLong())) else m

    /** What an item says about messages already shown (`turn_started`, `message_delivery`), applied to the session's marks. */
    fun deliveryChanges(i: SessionItem, t: DeliveryTracker): List<MarkChange> = when (val k = i.kind) {
        is ItemKind.TurnStarted -> t.turnStarted(k.messages.map { it.toLong() }, i.seq.toLong(), k.tellsSent)
        is ItemKind.MessageDelivery -> t.delivery(k.messages.map { it.toLong() }, when (k.state) {
            CDeliveryState.TAKEN -> DeliveryChange.taken
            CDeliveryState.WAITING -> DeliveryChange.waiting
            CDeliveryState.NOT_DELIVERED -> DeliveryChange.notDelivered
            CDeliveryState.TAKEN_BACK -> DeliveryChange.takenBack
        }, k.why, i.seq.toLong())
        else -> emptyList()
    }

    fun warning(w: CWarning): Warning = when (w) {
        CWarning.WAITING_FOR_INTERNET -> Warning.internet
        CWarning.LOCAL_MODEL -> Warning.localModel
        CWarning.WAITING_FOR_ALLOWANCE -> Warning.allowance
        CWarning.PLAN -> Warning.plan
        CWarning.MODEL_ENDED -> Warning.modelEnded
    }

    /** How an agent ended, as the core read it; an end it didn't know reads "ended", never "finished". */
    fun agentEnd(e: CEnd): AgentEnd = when (e) {
        is CEnd.EndTurn -> AgentEnd.finished
        is CEnd.Stopped, is CEnd.Cancelled -> AgentEnd.stopped
        is CEnd.Refusal -> AgentEnd.declined
        is CEnd.Stalled -> AgentEnd.stalled
        is CEnd.SignIn -> AgentEnd.signIn
        is CEnd.Crashed -> AgentEnd.crashed
        is CEnd.Error -> AgentEnd.failed
        is CEnd.Other -> AgentEnd.ended
    }

    fun variant(v: CVariant?): ModelVariant? = v?.let { ModelVariant(it.model, it.label) }

    /** How a question closed, as the core decided it (`QuestionEnd`), in the screens' words. */
    fun questionState(e: QuestionEnd): QuestionState = when (e) {
        is QuestionEnd.Answered -> QuestionState.Answered
        is QuestionEnd.AnsweredByPlugin -> QuestionState.AnsweredByPlugin(e.plugin)
        is QuestionEnd.Skipped -> QuestionState.Skipped
        is QuestionEnd.Ended -> QuestionState.Withdrawn
        is QuestionEnd.EngineStopped -> QuestionState.EngineStopped
        is QuestionEnd.Closed -> QuestionState.Closed
    }

    /** The core's question call as the screens': every question of it (up to four), drawn and answered together. */
    fun question(q: CQuestion?): AskQuestion? {
        if (q == null || q.questions.isEmpty()) return null
        return AskQuestion(q.callId, q.questions.map { p ->
            AskQuestion.Part(p.header, p.question, p.options.map { AskQuestion.Option(it.label, it.description, it.preview) }, p.multiSelect, p.plan)
        }, q.canSkip)
    }

    /** A backend a person can start here: user-startable and installed on the computer this phone is linked to. */
    fun backend(b: CBackend, computer: String?): AgentBackend? {
        if (!b.userStartable) return null
        if (computer != null && b.computers.isNotEmpty() && b.computers.none { it.computer == computer && it.installed }) return null
        return AgentBackend(b.id, b.name, b.canOrchestrate, b.branches?.let { said -> BranchesFrom.entries.firstOrNull { it.name == said } }, b.sideChats)
    }

    fun options(o: COptions) = BackendOptions(
        o.backend, o.known, o.models.map { ModelOption(it.id, it.name, it.efforts, it.defaultEffort, variant(it.variantOf), it.endsOn) }, o.defaultModel, o.defaultEffort,
    )

    fun recent(r: CRecent) = RecentStart(
        r.last?.let { RecentStart.Choice(it.backend, it.model, it.effort) },
        r.byBackend.map { RecentStart.Choice(it.backend, it.model, it.effort) },
        r.roots.sortedByDescending { it.at }.map { it.root },
    )

    fun offers(o: COffers) = ComposerOffers(
        pictures = o.pictures,
        commands = o.commands.map { PluginCommand(it.name, it.description) },
        efforts = o.efforts, effort = o.effort,
        modes = o.modes.map { ComposerMode(it.option, it.id, it.name, it.selected) },
        models = o.models.map { ModelChoice(it.id, it.name, it.efforts, variant(it.variantOf), it.shortName, it.usual, it.endsOn) }, model = o.model,
        files = o.files != null, fileLimit = o.files?.maxBytes, fileCount = o.files?.perMessage?.toInt(), plans = o.plans, levelNotes = o.levelNotes.associate { it.level to it.note },
    )

    /** The signed-in models a session (or a new bot) may use. */
    fun choices(m: CModels): List<ModelChoice> = m.models.filter { it.signedIn }.map { ModelChoice(it.id, it.name, it.efforts, variant(it.variantOf), endsOn = it.endsOn) }

    fun newBot(m: CModels): NewBotOptions {
        val c = choices(m)
        return NewBotOptions(c, m.defaultModel?.takeIf { d -> c.any { it.id == d } })
    }

    // The one settings list (`settings.list`, `settings.choices`, `settings.set`)

    fun settingValue(v: CSettingValue): SettingValue = when (v) {
        is CSettingValue.Bool -> SettingValue.Bool(v.value)
        is CSettingValue.Number -> SettingValue.Number(v.value)
        is CSettingValue.Text -> SettingValue.Text(v.value)
        is CSettingValue.Null -> SettingValue.Null
    }

    fun coreSettingValue(v: SettingValue): CSettingValue = when (v) {
        is SettingValue.Bool -> CSettingValue.Bool(v.value)
        is SettingValue.Number -> CSettingValue.Number(v.value)
        is SettingValue.Text -> CSettingValue.Text(v.value)
        SettingValue.Null -> CSettingValue.Null
    }

    fun settingChoice(c: CSettingChoice): SettingChoice =
        SettingChoice(settingValue(c.value), c.title, c.confirm, c.detail, c.off)

    fun settingChange(c: CSettingChange): SettingChange = when (c) {
        CSettingChange.YES -> SettingChange.yes
        CSettingChange.CONFIRM -> SettingChange.confirm
        CSettingChange.HERE -> SettingChange.here
        CSettingChange.NO -> SettingChange.no
    }

    fun settingBelongs(b: CSettingBelongs): SettingBelongs = when (b) {
        is CSettingBelongs.Computer -> SettingBelongs.Computer
        is CSettingBelongs.Person -> SettingBelongs.Person
        is CSettingBelongs.Bot -> SettingBelongs.Bot(b.id)
    }

    fun settingsEntry(e: CSettingsEntry): SettingsEntry = SettingsEntry(
        id = e.id,
        section = e.section,
        title = e.title,
        help = e.help,
        apps = e.apps,
        kind = e.kind,
        choices = e.choices?.map(::settingChoice),
        choicesFrom = e.choicesFrom,
        min = e.min,
        max = e.max,
        // Never populated on a secret entry.
        value = if (e.kind == "secret") null else e.value?.let(::settingValue),
        set = e.set,
        belongs = settingBelongs(e.belongs),
        hereLine = e.hereLine,
        change = settingChange(e.change),
        downloadBytes = e.downloadBytes,
        asOf = e.asOf,
    )

    fun settingsComputerList(l: CSettingsComputerList): SettingsComputerList = SettingsComputerList(
        computer = l.computer,
        device = l.device,
        isSelf = l.isSelf,
        online = l.online,
        older = l.older,
        asOf = l.asOf,
        entries = l.entries.map(::settingsEntry),
    )
}
