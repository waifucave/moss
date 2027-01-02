package com.waifucave.moss.phone.client

import com.waifucave.moss.phone.model.*
import kotlinx.coroutines.flow.Flow

/** A page of one conversation's messages, oldest first (`bot.conversation`, `session.history`). */
data class MessagePage(
    val session: String, val messages: List<ChatMessage>, val hasMore: Boolean = false,
    /** The stretch of the log it covers, its first and last place; `null` where the client doesn't say. */
    val low: Long? = null, val high: Long? = null,
    /** Set only on a newest page whose last turn ended in error and has no later input. */
    val failedTurn: Long? = null,
)

/**
 * What the phone's screens need from the engine: the same calls, names and labels as the iPhone's `EngineClient` protocol, so
 * the shared core's binding fits both. The real build's screens run on the shared phone core (`:engine`); the fake build's, the pictures' and the JVM tests' run on [FakeEngineClient]. Every call maps to a call
 * of the `remote` allowlist (`packages/protocol/generated/moss/allowlists.json`), except pairing, which is the core's own
 * ceremony.
 *
 * Where Kotlin differs from Swift: the async property `pairedComputer` is a suspend function; a typed Swift error is thrown
 * wrapped ([PairingException], [CardAnswerException], [StartException]); `Data` is a `ByteArray`; `events()` is a `Flow`.
 *
 * A client never gives a screen raw JSON. It signs card answers and user messages with the device's own key itself (no
 * fingerprint, face or device-credential prompt is asked for).
 */
interface EngineClient {
    val code: CodeTools
    /** Bound to the current connection only. A reconnect always needs another press. */
    suspend fun phoneTalk(): PhoneTalk? = null
    /** The computer this phone is paired with; `null` before the first pairing. */
    suspend fun pairedComputer(): PairedComputer?
    suspend fun joinSharedEnvironments() {}

    /** All hosts this phone is paired with (at most one active at a time, never merged). */
    suspend fun hosts(): List<PairedHost> {
        val c = pairedComputer() ?: return emptyList()
        return listOf(PairedHost(c.id, c.name, c.deviceName, c.lastSeen, isActive = true))
    }

    /** Switches the active host to [id]; disconnects the previous host and connects only to [id]. */
    suspend fun selectHost(id: String): PairedComputer {
        val c = pairedComputer()
        if (c != null && c.id == id) return c
        throw PairingException(PairingError.unreachable)
    }

    /** Forgets the paired host [id]. Returns the newly active host, or `null` when no paired hosts remain. */
    suspend fun removeHost(id: String): PairedComputer? {
        val c = pairedComputer()
        if (c != null && c.id == id) {
            unpair()
            return null
        }
        return c
    }

    /** Pairing. `code` is the text of the QR the computer shows; the proposal holds the four words both screens show. */
    suspend fun beginPairing(code: String): PairingProposal
    suspend fun confirmPairing(proposal: PairingProposal): PairedComputer
    suspend fun cancelPairing(proposal: PairingProposal)

    /** `bot.list` joined with `bot.summaries`. */
    /** An independent cursor. Searching must never mark a thread read or reset its live delivery tracker. */
    suspend fun searchPage(bot: String, cursor: Long?): Pair<List<ChatMessage>, Long?> {
        val page = conversation(bot, cursor, 60)
        return page.messages to if (page.hasMore) page.messages.firstOrNull()?.at else null
    }
    suspend fun routines(bot: String): com.waifucave.moss.phone.model.RoutineListing
    /** What a bot remembers, read only: its files, and the words of one. */
    suspend fun memory(bot: String): List<com.waifucave.moss.phone.model.BotMemoryFile> = emptyList()
    suspend fun memoryText(bot: String, path: String): String = ""
    suspend fun botActivity(): List<BotActivity> = emptyList()
    /** Activity already received before the session tabs subscribed. */
    fun sessionActivity(): List<BotActivity> = emptyList()
    suspend fun bots(): List<Bot>
    suspend fun botSummaries(): List<BotSummary>
    /** `bot.conversation`: a page of the bot's one conversation, newest last. */
    suspend fun conversation(bot: String, before: Long?, limit: Int): MessagePage
    /**
     * The same, before the place [from] in the log (a page's `low`) where one is known, and read on back until it reaches the place [back]; with
     * none, until it holds a message, or the beginning.
     */
    suspend fun conversation(bot: String, before: Long?, limit: Int, from: Long?, back: Long?): MessagePage = conversation(bot, before, limit)
    /** `bot.markRead`. */
    suspend fun markRead(bot: String)
    /** The person has seen a coding session up to this event (`session.read`): no device calls it, or what came before, new any more. */
    suspend fun markSeen(session: String, upTo: Long) {}
    /** `bot.order` and `bot.setOrder`: the person's own order of their bots; `null` from an environment that keeps none. */
    suspend fun botOrder(): BotOrder? = null
    suspend fun setBotOrder(order: BotOrder): BotOrder? = null

    /** `session.list`. */
    suspend fun pendingSecrets(): List<SecretPrompt> = emptyList()
    suspend fun refuseSecret(prompt: SecretPrompt): Boolean = throw UnsupportedOperationException()
    suspend fun submitSecret(prompt: SecretPrompt, value: String): Boolean = throw UnsupportedOperationException()

    suspend fun organizeSession(id: String, edit: SessionEdit) { throw UnsupportedOperationException() }
    suspend fun deleteCodingSession(id: String, confirmed: Boolean): List<String> = throw UnsupportedOperationException()
    suspend fun sessionOptions(id: String): SessionOptions = throw UnsupportedOperationException()
    suspend fun setSessionOption(id: String, change: SessionOption) { throw UnsupportedOperationException() }
    suspend fun sessionChanges(id: String): SessionChanges = throw UnsupportedOperationException()
    suspend fun work(id: String): SessionWork = throw UnsupportedOperationException()
    suspend fun taskPrint(id: String, task: String): TaskPrint = throw UnsupportedOperationException()
    suspend fun taskSteps(id: String, task: String): TaskSteps = throw UnsupportedOperationException()
    suspend fun labels(id: String, of: List<String>, make: Boolean): WorkLabels = throw UnsupportedOperationException()
    suspend fun stopTask(id: String, task: String?): Int = throw UnsupportedOperationException()
    suspend fun clearTasks(id: String): Unit = throw UnsupportedOperationException()
    /** `session.putAway`: the card an agent left as its turn ended goes; nothing is sent. */
    suspend fun putAway(id: String, card: String): Unit = throw UnsupportedOperationException()
    suspend fun answerProposal(id: String, proposal: String, start: Boolean): String? = throw UnsupportedOperationException()
    suspend fun outputs(id: String): SessionOutputs = throw UnsupportedOperationException()
    suspend fun pins(id: String): List<AnswerPin> = throw UnsupportedOperationException()
    suspend fun pin(id: String, seq: Long, on: Boolean): Unit = throw UnsupportedOperationException()
    suspend fun sessionFiles(id: String, path: String, offset: Long): SessionFilePage = throw UnsupportedOperationException()
    /** `session.saveFile`. [was]: the file as it was opened; null replaces what is there now, which only the person may choose. */
    suspend fun saveSessionFile(id: String, path: String, bytes: ByteArray, was: FileStamp?): FileSaved = throw UnsupportedOperationException()
    suspend fun codeDirectory(): CodeDirectory
    /** How a session's move stands; `null` when none was begun. */
    suspend fun moveStand(session: String): MoveStand?
    /** A refusal comes as [EnvironmentRefused], in the environment's words. [MoveAct.Copy] gives the new session's id. */
    suspend fun move(session: String, act: MoveAct): String?
    suspend fun sessions(): List<SessionRow>
    /** `session.history`. */
    suspend fun history(session: String, before: Long?, limit: Int): MessagePage
    /** As [conversation]'s. */
    suspend fun history(session: String, before: Long?, limit: Int, from: Long?, back: Long?): MessagePage = history(session, before, limit)

    /** `session.send` with a `UserMessageInput` (the client id makes a resend one message). */
    suspend fun send(session: String, text: String, clientMessageId: String, images: List<String> = emptyList(), files: List<String> = emptyList())
    /** The same message, as an answer to a message of a bot's conversation ([ChatMessage.message]); [on]: the bubble of it that was held. */
    suspend fun send(session: String, text: String, clientMessageId: String, images: List<String>, files: List<String>, replyTo: String?, on: HeldBubble?): Unit =
        send(session, text, clientMessageId, images, files)
    /** `session.react`: the person's reaction to one piece of a message of a bot's conversation; [emoji] `null` takes it back. [words]: what the piece says, so
     *  the bot is told what was meant. Throws [MessageBoxNotOffered] on an older MOSS, as [thread] does. */
    suspend fun react(session: String, message: String, piece: String, emoji: String?, words: String): Unit = throw MessageBoxNotOffered()
    /** `mcpApp.open` and `mcpApp.request`: a connector's page by the call it was drawn for, and one message of it (JSON). [pressed]: the app saw the person press in it. */
    suspend fun openPage(session: String, call: String): ConnectorPage = throw MessageBoxNotOffered()
    suspend fun pageMessage(session: String, call: String, message: String, pressed: Boolean): ConnectorPageReply = throw MessageBoxNotOffered()
    /** `session.thread`: the whole thread of replies a message is in, oldest first, also what isn't loaded. */
    suspend fun thread(session: String, message: String): MessagePage = throw MessageBoxNotOffered()
    /** The same message, but it waits for the running turn's end even where the agent would take it now (`wait`). */
    suspend fun sendWaiting(session: String, text: String, clientMessageId: String, images: List<String> = emptyList(), files: List<String> = emptyList()) { throw MessageBoxNotOffered() }
    /** `session.offers`: what a coding session's message box can do now. Throws [MessageBoxNotOffered] on an older MOSS. */
    suspend fun messageBox(session: String): MessageBox = throw MessageBoxNotOffered()
    /** `session.takeBack`, `session.sendWaiting`, `session.compact`, `session.sideChat`, `session.branch`: the words taken back, or the id of what was made. */
    suspend fun act(session: String, act: BoxAct): String? = throw MessageBoxNotOffered()
    /** `session.interrupt`: Stop. */
    suspend fun stop(session: String)

    /**
     * `card.list`, and `card.answer` with a signed answer over the card's hash; throws [CardAnswerException]. `answer` takes the
     * card object the screen drew, never an id: the core signs only over the card the person saw.
     */
    suspend fun cards(): List<Card>
    /** `children`: with an approve of a plugin OK card, the ids of the checkboxes ticked (signed with the answer); else none. */
    suspend fun answer(card: Card, option: CardOption, children: List<String> = emptyList())
    /** A screen's password goes once through the core's private call, before the signed answer. Null from enter means accepted. */
    suspend fun unlockAbout(card: String): UnlockAbout?
    suspend fun unlockEnter(card: String, about: UnlockAbout, password: String): String?
    /** The engine's answer to which cards this app shows: a setting of the client's answer, never a split the screens hard-code. */
    suspend fun shows(card: Card, app: PhoneApp): Boolean

    /** Starting a coding session (MOSS Code): `agent.backends`, `agent.options`, `agent.recent`, `agent.start`. */
    /** `computer`: another of the person's environments, which answers for itself; none: the one this phone is linked to. */
    suspend fun backends(computer: String? = null): List<AgentBackend>
    suspend fun startOptions(backend: String, computer: String? = null): BackendOptions
    suspend fun recentStart(): RecentStart
    suspend fun startSession(request: StartRequest): String
    suspend fun finishProject(session: String)
    /** A project preview never attaches a session or updates the conversation's paging state. */
    suspend fun memberActivity(session: String): String?

    /** The composer's rows: what this conversation or session offers through the doors a phone may call. */
    suspend fun composerOffers(session: String, kind: ConversationKind): ComposerOffers
    /** `session.setModel` (a bot's effort too). */
    suspend fun setMode(session: String, option: String, mode: String)
    suspend fun setModel(session: String, model: String?, effort: String?)
    /** `session.stageImage`: the staged picture's path, for `send(images)`. */
    suspend fun stageImage(session: String, data: ByteArray): String
    /**
     * A file for the next message, up to the engine's limit (throws [com.waifucave.moss.phone.model.FileTooLarge] over it). The
     * core sends it in 512 KiB chunks; a file is at most 50 MiB and a message carries at most 10. Pictures go by [stageImage],
     * their own chunked call.
     */
    suspend fun stageFile(session: String, name: String, data: ByteArray): StagedFile

    /** One piece of a file from [offset]: a reply's or the person's (`session.replyFile`: only one an entry in that conversation lists), or one of the library's list. */
    suspend fun filePiece(at: com.waifucave.moss.phone.model.FileAt, offset: Long): com.waifucave.moss.phone.model.FilePiece
    /** Whether files of a conversation can be opened now (`library.files`), by the ids their entries carry. */
    suspend fun keptFiles(ids: List<String>): List<com.waifucave.moss.phone.model.KeptFile> = emptyList()
    /** The small picture (JPEG) of a file of the library (`library.preview`), by its id in the list; one a message carries by `k.` and its id. null: there is none now. */
    suspend fun libraryPreview(id: String): ByteArray? = null
    /** The library's list, newest first (`library.list`): [query], words of a name; [cursor]: where the last page ended. */
    suspend fun library(ask: com.waifucave.moss.phone.model.LibraryAsk, cursor: String?): com.waifucave.moss.phone.model.LibraryPage = throw UnsupportedOperationException("library.list")
    /** What the kept files take, and where. */
    suspend fun librarySpace(): com.waifucave.moss.phone.model.LibrarySpace = throw UnsupportedOperationException("library.space")
    /** Deletes files the library keeps, on every environment. */
    suspend fun removeFromLibrary(files: List<String>): Unit = throw UnsupportedOperationException("library.remove")
    /**
     * Making a bot from the phone (`bot.create`: a name and a model, nothing else): the models on offer, and the new bot (its
     * conversation opens next). The engine allows a device 5 a day and refuses past that with [com.waifucave.moss.phone.model.EngineRefusal].
     */
    suspend fun newBotOptions(): NewBotOptions
    /** `instructions`: what the bot should do, in the person's words; null when they left it empty. */
    suspend fun createBot(name: String, model: String?, instructions: String? = null): Bot
    /** `command.run`. */
    suspend fun runCommand(session: String, command: String)
    /** The question waiting in a conversation, if any, and `session.answer`. */
    suspend fun pendingQuestion(session: String): AskQuestion?
    suspend fun answerQuestion(session: String, question: AskQuestion, answers: Map<String, String>)
    /** Skips a bot's open question (`session.answer` with `skipped`): nothing chosen; the bot is told it was skipped. */
    suspend fun skipQuestion(session: String, question: AskQuestion)

    /**
     * The tabs on an environment the person may watch (`browser.watchable`): a bot's, a coding session's, their own. Throws when its
     * engine doesn't offer it (no Browser button then). [on], here and below: another environment than the one this phone is connected to, by
     * its name; it is shown through that one, and never another one's in its place ([com.waifucave.moss.phone.model.ScreenRefused] says why it can't be).
     */
    suspend fun watchableTabs(on: String? = null): List<ViewableTab>
    /**
     * The newest picture of a tab (`browser.picture`), `null` where it is the one numbered [after] or there is none yet: what is seen of a tab that is only
     * watched. Nothing is streamed for it. Throws [TabGone], or [TabPicturesNotOffered] for an older engine.
     */
    suspend fun tabPicture(id: String, after: Long? = null, on: String? = null): TabStill? = throw TabPicturesNotOffered()
    /** Starts the stream of a tab the person takes over (`browser.stream`): H.264 or whole pictures, never VP8. One watch of a tab at a time. */
    suspend fun watchTab(id: String, on: String? = null): TabWatching
    /** The same as whole pictures, never video: for a phone with no decoder for the video. */
    suspend fun watchTabPictures(id: String, on: String? = null): TabWatching = watchTab(id, on)

    /**
     * The computer's displays the person may watch and drive from here (`screen.displays`), and why the list is empty when it is.
     * Throws [ScreenNotOffered] when the computer's engine doesn't offer it. A client that doesn't watch screens yet offers none.
     */
    suspend fun computerDisplays(on: String? = null): ComputerDisplays = throw ScreenNotOffered()
    /**
     * Starts watching a display (`screen.watch`) and opens its input and cursor stream. One watch of a display at a time. [codecs]: what this phone can
     * decode beyond H.264 Baseline (`h264-high`).
     */
    suspend fun watchScreen(display: Long, on: String? = null, codecs: List<String> = emptyList()): ScreenWatching = throw ScreenNotOffered()
    /** The same as whole pictures, never video: for a phone with no decoder for the video. */
    suspend fun watchScreenPictures(display: Long, on: String? = null): ScreenWatching = watchScreen(display, on)

    /** What a bot does on an environment's screen ([on] as above), its picture only where it isn't the one numbered [after]; `null`: it uses nothing there. */
    suspend fun botScreen(bot: String, after: Long? = null, on: String? = null): BotScreenNow? = null
    /** Every bot and coding session at a computer now, on any of the person's environments, the newest use first; an older environment tells of none. */
    suspend fun screenWorks(): List<ScreenWork> = emptyList()
    /** What one of them does on an environment, its picture only where it isn't the one numbered [after]; `null`: it uses nothing there. */
    suspend fun screenWork(worker: ScreenWorker, after: Long? = null, on: String? = null): ScreenWorkNow? = null
    /** It has the screen again that this phone took over ([ScreenWatching.takeFrom]), and goes on. */
    suspend fun giveBackScreen(worker: ScreenWorker, on: String? = null) {}

    /** `notices.list`: what the engine has to tell the person, newest first. A client that doesn't offer it has none. */
    suspend fun notices(): List<EngineNotice> = emptyList()
    /** `notices.seen`: one notice, or every one when `id` is `null`. */
    suspend fun noticesSeen(id: String? = null) {}
    /** `notices.dismiss`: one notice, or every one when `id` is `null`. */
    suspend fun noticesDismiss(id: String? = null) {}

    /** `settings.list`: every environment's settings (or one environment's). Throws [SettingsNotOffered] on an older MOSS. */
    suspend fun settingsList(computer: String? = null): List<SettingsComputerList> { throw SettingsNotOffered() }
    /** The same for a page of settings that is open: an environment whose list is long is asked for all of it, and [EngineEvent.SettingsChanged] says when it is in. */
    suspend fun settingsLook(): List<SettingsComputerList> = settingsList(null)
    /** The environment this phone is with, alone: for what isn't a page of settings. */
    suspend fun ownSettings(): SettingsComputerList? = settingsList(null).firstOrNull { it.isSelf }
    /** `settings.choices`: a long choice list (`choicesFrom`) from [computer]. */
    suspend fun settingsChoices(computer: String, list: String): SettingChoices { throw SettingsNotOffered() }
    /** `settings.set`: changes one setting on [computer] and returns the updated entry. Throws [SettingsRefused] on refusal. */
    suspend fun settingsSet(computer: String, id: String, value: SettingValue, confirmed: Boolean = false): SettingsEntry { throw SettingsNotOffered() }
    /** What Settings does on the paired environment beside the list ([HostCalls]). Throws [HostSettingsNotOffered] on an older MOSS. */
    suspend fun <T> host(request: HostRequest<T>): T { throw HostSettingsNotOffered() }
    /** `settings.set` for a setting that is a key: the value goes once over the live link to the environment's secret store, or null removes it. Throws
     *  [KeyNeedsUpdate], having sent nothing, for an environment whose MOSS is older, and [NotSaved] for anything else. */
    suspend fun saveSettingKey(computer: String, id: String, value: String?): SettingsEntry { throw NotSaved() }
    /** `secret.save`: the value goes once over the live link to the environment's secret store. Throws [NotSaved] for anything else. */
    suspend fun saveSecret(name: String, purpose: String, value: String) { throw NotSaved() }
    /** `plugin.auth.signIn` with a provider's key, once over the live link: whether the key was taken. */
    suspend fun saveProviderKey(plugin: String, index: Int, key: String): Boolean { throw NotSaved() }
    /** The same with no key: the environment takes over the one it already has for another provider. */
    suspend fun useSavedKey(plugin: String, index: Int) { throw NotSaved() }

    /** The MOSS version of the environment this phone is linked to; `null` while it isn't known. */
    suspend fun environmentVersion(): String? = null

    /** The state of the link now (`events()` tells the changes), and forgetting this computer. */
    suspend fun connectionState(): ConnectionState
    suspend fun unpair(pressed: String? = null)

    /** `events.subscribe`: what happens next, until the collector stops. */
    fun events(): Flow<EngineEvent>

    /**
     * `session.setIcon`: the icon the person gives a session (an id of the icon set), or `null` for none. A change comes back to
     * every device as that session's `SessionChanged`. Throws [IconsNotKept] on a client that cannot keep icons (the default).
     */
    suspend fun setSessionIcon(session: String, icon: String?) { throw IconsNotKept() }

    /**
     * `session.setLevel`: a coding session's own approval level, an id of [PermissionLevel]. `confirmed` is true only for fully
     * automatic and only after the person confirmed it on the phone; the engine refuses it without. Throws [LevelNotOffered]
     * when the computer's engine is older and doesn't have the call (the screen says to update the computer).
     */
    suspend fun setSessionLevel(session: String, level: String, confirmed: Boolean): LevelChange { throw LevelNotOffered() }

    /**
     * The phone came back to the front (or the network changed): dial the computer again now. The client then follows every
     * session it was following again from the last event it heard in each, in one pass. A client with no link does nothing.
     */
    suspend fun networkChanged() {}

    /** When the environment in use doesn't answer, or can't be used, and another one of this phone's does: the app goes to that one, which is returned.
     *  Null: nothing changed. One that is still being tried, as after a choice by hand, is left alone. */
    suspend fun goToOneThatAnswers(): PairedComputer? = null
    /** How it stands with reaching the environment now. A client that can't tell more says only whether it is connected. */
    suspend fun linkReach(): LinkReach = if (connectionState() == ConnectionState.Connected) LinkReach.Up else LinkReach.CantReach

    /** The person asked to try again: from the start, as when the app opens. */
    suspend fun tryAgain() = networkChanged()

    /** The app is in front of the person, or was put away: in front, an environment that comes back is found within seconds. */
    suspend fun inFront(front: Boolean) {}

    /**
     * The sessions the tab bar keeps live, in order: the client never lets one of them go to make room for another conversation,
     * and each takes a newer place in the order the others are let go in. Nothing is read or attached again here.
     */
    fun keepFollowing(sessions: List<String>) {}

    /** A conversation that is neither on the bar nor on screen any more: no longer followed live (never one the bar keeps). */
    suspend fun stopFollowing(session: String) {}
}

/** What `session.setLevel` said: lowering applies at once, raising at the turn's end (`applies: "at-turn-end"`). */
data class LevelChange(val appliesWhenTurnEnds: Boolean = false)

/** A computer whose MOSS doesn't have `session.setLevel` yet (an older engine answers -32601). */
class LevelNotOffered : Exception(com.waifucave.moss.phone.model.PermissionLevel.UPDATE_LINE)

/** An environment whose MOSS doesn't offer the message box to a phone yet. */
class MessageBoxNotOffered : Exception("This environment has none of this yet.")

/** A client that cannot keep session icons. */
class IconsNotKept : Exception("MOSS on this environment can't keep icons yet.")
