import Foundation

/// A page of one conversation's messages, oldest first (`bot.conversation`, `session.history`).
public struct MessagePage: Hashable, Sendable {
    public var session: String
    public var messages: [ChatMessage]
    public var hasMore: Bool
    /// The stretch of the log it covers, its first and last place; `nil` where the client doesn't say.
    public var low: Int64?
    public var high: Int64?
    public init(session: String, messages: [ChatMessage], hasMore: Bool = false, low: Int64? = nil, high: Int64? = nil) {
        self.session = session; self.messages = messages; self.hasMore = hasMore; self.low = low; self.high = high
    }
}

/// What the phone's screens need from the engine. Lane PC's shared core implements it over the paired link; the
/// screens run on `FakeEngineClient` until then. Every call maps to a call of the `remote` allowlist
/// (`packages/protocol/generated/moss/allowlists.json`), except pairing, which is the core's own ceremony.
///
/// A client never gives a screen raw JSON: it hands back the models in `Models.swift`. It signs card answers and
/// user messages with the device's own key itself (no Face ID, Touch ID or passcode is asked for).
public protocol EngineClient: AnyObject, SessionWorkClient, StartLocationClient, RepositoryClient, CodeDirectoryClient, SessionTerminalClient, CodeProjectClient, CodeScheduleClient, VoiceTalkClient {
    /// The computer this phone is paired with; `nil` before the first pairing.
    var pairedComputer: PairedComputer? { get async }
    func joinSharedEnvironments() async
    /// It keeps reactions, and which message a reply answers, for every message that has an id there (`ChatMessage.message`).
    var keepsReplies: Bool { get }

    /// Pairing. `code` is the text of the QR the computer shows (`device.pair.begin`'s `qr`); the proposal holds the
    /// four words both screens show. `confirmPairing` is the person's yes when the words agree.
    func beginPairing(code: String) async throws -> PairingProposal
    func confirmPairing(_ proposal: PairingProposal) async throws -> PairedComputer
    func cancelPairing(_ proposal: PairingProposal) async

    /// Remote viewers can read a bot's routines and current activity.
    func routines(bot: String) async throws -> RoutineListing
    /// What a bot remembers (`memory.list`, `memory.read`), to read.
    func memory(bot: String) async throws -> [BotMemoryFile]
    func memoryText(bot: String, path: String) async throws -> String
    /// What a bot is looking at now; no engine serves a phone this yet.
    /// What a bot does on an environment's screen (`on`: another one than the phone is connected to), its picture only where it isn't the one numbered `after`; nil: it uses nothing there.
    func botScreen(bot: String, after: UInt64?, on: String?) async throws -> BotScreenNow?
    /// Every bot and coding session at a computer now, on any of the person's environments, the newest use first; an older environment tells of none.
    func screenWorks() async throws -> [ScreenWork]
    /// What one of them does on an environment, with its picture unless that is the one numbered `after`; nil: it uses nothing there.
    func screenWork(_ worker: ScreenWorker, after: UInt64?, on: String?) async throws -> (now: ScreenWork, picture: ScreenPicture?)?
    /// The bot has the screen again that this phone took over (`ScreenWatching.takeFrom`), and goes on.
    func giveBackScreen(_ worker: ScreenWorker, on: String?) async throws
    func botMoods() async -> [String: String]
    /// Activity already received before the session tabs subscribed.
    func sessionActivity() async -> [PhoneActivity]
    /// `bot.list` joined with `bot.summaries`.
    func bots() async throws -> [Bot]
    func botSummaries() async throws -> [BotSummary]
    /// `bot.conversation`: a page of the bot's one conversation, newest last.
    func conversation(bot: String, before: Int64?, limit: Int) async throws -> MessagePage
    /// The same, before the place `from` in the log (a page's `low`) where one is known, and read on back until it reaches the place `back`;
    /// with none, until it holds a message, or the beginning.
    func conversation(bot: String, before: Int64?, limit: Int, from: Int64?, back: Int64?) async throws -> MessagePage
    /// Read history for search without changing a transcript's live subscription or position.
    func searchPage(bot: String, cursor: Int64?) async throws -> (messages: [ChatMessage], next: Int64?)
    /// `bot.markRead`.
    func markRead(bot: String) async throws
    /// The person has seen a coding session up to this event (`session.read`): no device calls it, or what came before, new any more.
    func markSeen(session: String, upTo: Int64) async throws
    /// `bot.order` and `bot.setOrder`: the person's own order of their bots; `nil` from an environment that keeps none.
    func botOrder() async throws -> BotOrder?
    func setBotOrder(_ order: BotOrder) async throws -> BotOrder?

    /// `session.list`.
    func sessionConnections() async throws -> [SessionConnection]
    func environmentStates() async throws -> [CodeEnvironment]
    /// How a session's move stands; `nil` when none was begun.
    func moveStand(session: String) async throws -> MoveStand?
    /// A refusal comes as `EnvironmentRefused`, in the environment's words. `.copy` gives the new session's id.
    @discardableResult func move(session: String, _ act: MoveAct) async throws -> String?
    func changes(session: String) async throws -> SessionChanges
    func files(session: String, path: String, offset: Int) async throws -> SessionFilePage
    /// Writes a file read through `files` back, while it is still as `was`; without `was`, over whatever is there (the person chose it).
    func saveFile(session: String, path: String, data: Data, was: FileStamp?) async throws -> FileSaved
    func findFiles(session: String, query: String, mode: String, cursor: String?) async throws -> FolderMatches
    func createFile(name: String, format: String) async throws -> CreatedFile
    func organize(session: String, edit: SessionEdit) async throws
    func deleteCodingSession(_ id: String, confirmed: Bool) async throws -> [String]
    func options(session: String) async throws -> SessionOptions
    func setOption(session: String, _ change: SessionOption) async throws
    func sessions() async throws -> [SessionRow]
    /// Preview only. Listing members must never follow or mark their conversations read.
    func memberActivity(session: String) async throws -> String?
    /// `session.history`.
    func history(session: String, before: Int64?, limit: Int) async throws -> MessagePage
    /// As `conversation`'s.
    func history(session: String, before: Int64?, limit: Int, from: Int64?, back: Int64?) async throws -> MessagePage

    /// `session.send` with a `UserMessageInput` (the client id makes a resend one message). Bots' conversations and
    /// coding sessions are both sessions, so one call serves both.
    func send(session: String, text: String, clientMessageId: String, images: [String], files: [String]) async throws
    /// The same message, as an answer to a message of a bot's conversation (`ChatMessage.message`); `on`: the bubble of it that was held.
    func send(session: String, text: String, clientMessageId: String, images: [String], files: [String], replyTo: String?, on: HeldBubble?) async throws
    /// `session.react`: the person's reaction to one piece of a message of a bot's conversation; `emoji` `nil` takes it back. `words`: what the piece says, so
    /// the bot is told what was meant.
    func react(session: String, message: String, piece: String, emoji: String?, words: String) async throws
    /// `mcpApp.open` and `mcpApp.request`: a connector's page by the call it was drawn for, and one message of it (JSON). `pressed`: the app saw the person press in it.
    func openPage(session: String, call: String) async throws -> ConnectorPage
    func pageMessage(session: String, call: String, message: String, pressed: Bool) async throws -> ConnectorPageReply
    /// `session.thread`: the whole thread of replies a message is in, oldest first, also what isn't loaded.
    func thread(session: String, message: String) async throws -> MessagePage
    /// The same message, but it waits for the running turn's end even where the agent would take it now (`wait`).
    func sendWaiting(session: String, text: String, clientMessageId: String, images: [String], files: [String]) async throws
    /// `session.offers`: what a coding session's message box can do now. Throws `MessageBoxNotOffered` on an older MOSS.
    func messageBox(session: String) async throws -> MessageBox
    /// `session.takeBack`, `session.sendWaiting`, `session.compact`, `session.sideChat`, `session.branch`: the words taken back, or the id of what was made.
    @discardableResult
    func act(session: String, _ act: BoxAct) async throws -> String?
    /// `session.interrupt`: Stop.
    func stop(session: String) async throws

    /// `card.list`, and `card.answer` with a signed answer over the card's hash. `answer` throws `CardAnswerError` when the
    /// card expired or another device answered it first.
    func cards() async throws -> [Card]
    /// `children`: the ids of the checkboxes ticked on a plugin OK (signed with the answer), empty for any other card.
    func answer(card: Card, option: CardOption, children: [String]) async throws
    /// The engine's answer to which cards this app shows (MOSS the bots' cards, MOSS Code the rest, and every pending card
    /// when the other app is not installed): a setting of the client's answer, never a split the screens hard-code.
    func shows(_ card: Card, in app: PhoneApp) async -> Bool

    /// Starting a coding session (MOSS Code): `agent.backends`, `agent.options`, `agent.recent`, `agent.start`.
    /// `startSession` returns the new session's id; `sessions()` then lists it.
    /// `on`: another of the person's environments, which answers for itself; none: the one this phone is linked to.
    func backends(on computer: String?) async throws -> [AgentBackend]
    func startOptions(backend: String, on computer: String?) async throws -> BackendOptions
    func recentStart() async throws -> RecentStart
    func startSession(_ request: StartRequest) async throws -> String
    func finishProject(session: String) async throws

    /// The composer's rows: what this conversation or session offers through the doors a phone may call. Nothing offered, no row.
    func composerOffers(session: String, kind: ConversationKind) async throws -> ComposerOffers
    /// A listed agent mode, through the desktop composer's session.setConfig call.
    func setMode(session: String, option: String, mode: String) async throws
    /// `session.setModel` (a bot's effort too).
    func setModel(session: String, model: String?, effort: String?) async throws
    /// `session.stageImage`: the staged picture's path, for `send(images:)`.
    func stageImage(session: String, data: Data) async throws -> String
    /// A file for the next message, up to the engine's limit (`FileTooLarge` when over it). The shape follows the engine's door.
    func stageFile(session: String, name: String, data: Data) async throws -> StagedFile
    /// A file a reply listed (`session.replyFile`): only one an entry in this conversation lists, fetched whole.
    func filePiece(_ at: FileAt, offset: Int64) async throws -> FilePiece
    /// A small picture of a file of the library (`library.preview`), by its id in the list; one a message carries by `k.` and its id. nil: there is none now.
    func libraryPreview(_ id: String) async throws -> Data?
    /// Whether files of a conversation can be opened now (`library.files`), by the ids their entries carry.
    func keptFiles(_ ids: [String]) async throws -> [KeptFile]
    /// The library's list (`library.list`): `ask`, what of it and in which order; `cursor`: where the last page ended.
    func library(_ ask: LibraryAsk, cursor: String?) async throws -> LibraryPage
    /// What the kept files take, and where.
    func librarySpace() async throws -> LibrarySpace
    /// Deletes files the library keeps, on every environment.
    func removeFromLibrary(_ files: [String]) async throws
    /// Making a bot from the phone: the models on offer, and the new bot (its conversation opens next).
    func newBotOptions() async throws -> NewBotOptions
    /// `instructions`: what the bot should do, in the person's words; nil when they left it empty.
    func createBot(name: String, model: String?, instructions: String?) async throws -> Bot
    /// `command.run`.
    func runCommand(session: String, command: String) async throws
    /// The question waiting in a conversation, if any, and `session.answer`.
    func pendingQuestion(session: String) async throws -> AskQuestion?
    func answerQuestion(session: String, question: AskQuestion, answers: [String: String]) async throws
    /// Skips a bot's open question: no answer; the bot is told it was skipped. Only the person does this.
    func skipQuestion(session: String, question: AskQuestion) async throws

    /// The tabs on an environment the person may watch (`browser.watchable`): a bot's, a coding session's, their own. Throws
    /// when its engine doesn't offer it (no Browser button then). `on`: another environment than the one this phone is connected to, by its name; it is shown
    /// through that one, and never another one's in its place (`ScreenRefused` says why it can't be).
    func watchableTabs(on: String?) async throws -> [ViewableTab]
    /// The newest picture of a tab (`browser.picture`), nil where it is the one numbered `after` or there is none yet: what is seen of a tab that is only
    /// watched. Nothing is streamed for it. Throws `TabGone`, or `TabPicturesNotOffered` for an older engine.
    func tabPicture(id: String, after: UInt64?, on: String?) async throws -> TabPicture?
    /// Starts the stream of a tab the person takes over (`browser.stream`): H.264 or whole pictures, never VP8. One watch of a tab at a time.
    func watchTab(id: String, on: String?) async throws -> TabWatching
    /// The parts of a page the phone watches, with the picture they are chosen in (`browser.point`). It only reads.
    func pointAt(tab: String, on: String?) async throws -> PageReading
    /// What the chosen part or area of that reading says.
    func pointed(tab: String, at choice: PageChoice, on: String?) async throws -> PartWords
    /// The page this phone watches as `stream`, as a phone's or a tablet's; nil as it was (`browser.device`).
    func showPage(tab: String, stream: String, as device: PageDevice?, on: String?) async throws

    /// The computer's displays the person may watch and drive from here (`screen.displays`), and why the list is empty when
    /// it is. Throws `ScreenNotOffered` when the computer's engine doesn't offer it.
    func computerDisplays(on: String?) async throws -> ComputerDisplays
    /// Starts watching a display (`screen.watch`) and opens its input and cursor stream. One watch of a display at a time. `codecs`: what this phone can
    /// decode beyond H.264 Baseline.
    func watchScreen(display: UInt32, codecs: [ScreenCodec], on: String?) async throws -> ScreenWatching

    /// `notices.list`: what the engine has to tell the person, newest first. A client that doesn't offer it has none.
    func notices() async throws -> [EngineNotice]
    /// `notices.seen` and `notices.dismiss`: one notice, or every one when `id` is nil.
    func noticesSeen(id: String?) async throws
    func noticesDismiss(id: String?) async throws

    /// `settings.list`: every environment's settings list (or one's). Throws `SettingsNotOffered` on an older MOSS.
    func secretPending() async throws -> [PrivatePrompt]
    func secretSubmit(_ prompt: PrivatePrompt, value: String) async throws -> Bool
    /// `unlock.about` and `unlock.enter`: a card that asks to unlock an environment's screen, and the password typed on it, sealed by the phone's core. Nil: it was
    /// taken; else the card's words for why not.
    func unlockAbout(card: String) async throws -> UnlockAbout?
    func unlockEnter(card: String, about: UnlockAbout, password: String) async throws -> String?
    /// "Not now" on its card: the engine's `secret.submit` with no value, which ends the bot's request.
    func secretRefuse(_ prompt: PrivatePrompt) async throws -> Bool
    func settingsList(computer: String?) async throws -> [SettingsComputerList]
    /// The same for a page of settings that is open: an environment whose list is long is asked for all of it, and `settingsChanged` says when it is in.
    func settingsLook() async throws -> [SettingsComputerList]
    /// The environment this phone is with, alone: for what isn't a page of settings.
    func ownSettings() async throws -> SettingsComputerList?
    /// `settings.choices`: a long choice list (`choicesFrom`) from the environment that owns the entry.
    func settingsChoices(computer: String, list: String) async throws -> SettingChoices
    /// `settings.set`: changes one setting on the environment that owns it; answers with the updated entry.
    func settingsSet(computer: String, id: String, value: SettingValue, confirmed: Bool) async throws -> SettingsEntry
    /// `settings.set` for a setting that is a key: the value goes once over the live link to the environment's secret store, or nil removes it. Throws
    /// `KeyNeedsUpdate`, having sent nothing, for an environment whose MOSS is older, and `NotSaved` for anything else.
    func saveSettingKey(computer: String, id: String, value: String?) async throws -> SettingsEntry
    /// What Settings does on the paired environment beside the list (`HostRequest`). Throws `HostSettingsNotOffered` on an older
    /// MOSS and `SettingsRefused` with the engine's words when it says no.
    func host<A: Sendable>(_ request: HostRequest<A>) async throws -> A
    /// `secret.save`: the value goes once over the live link to the environment's secret store. Throws `NotSaved` for anything else.
    func saveSecret(name: String, purpose: String, value: String) async throws
    /// `plugin.auth.signIn` with a provider's key, once over the live link: whether the key was taken.
    func saveProviderKey(plugin: String, index: Int, key: String) async throws -> Bool
    func providerBrowser(plugin: String, index: Int) async throws -> URL?

    /// The state of the link now (`events()` tells the changes), and forgetting this computer.
    func connectionState() async -> ConnectionState
    func unpair() async

    /// Every paired host kept by this app, in order, with the active one marked.
    func hosts() async -> [PairedHost]
    /// Switches the active host: disconnects the previous host's link and connects only to `id`.
    func selectHost(id: String) async throws -> PairedComputer
    /// Removes one host (active or inactive) and wipes its keys. Returns the newly active host, or `nil` when none remain.
    func removeHost(id: String) async -> PairedComputer?

    /// `events.subscribe`: what happens next, until the stream is dropped.
    func events() async -> AsyncStream<EngineEvent>

    /// `session.setIcon`: the icon the person gives a session (an id of the icon set), or `nil` for none. A change comes back
    /// to every device as that session's `sessionChanged`.
    func setSessionIcon(session: String, icon: String?) async throws
    /// `session.setLevel`: the session's approval level, the same call the computer's own app makes. Throws `LevelNotOffered` when the
    /// computer's engine is older and refuses it from a phone. `replacedAtIdle`: a running turn keeps the old level until it ends.
    /// `confirmed`: the person confirmed fully automatic on the phone; the call carries `confirmed: true` for that level only, and the
    /// engine refuses it from a phone without.
    func setSessionLevel(session: String, level: String, confirmed: Bool) async throws -> LevelChange
    /// The phone came back to the front (or the network changed): dial the computer again now. The core then follows every
    /// session it was following again from the last event it saw in each, in one pass. A client with no link does nothing.
    func networkChanged() async
    /// How it stands with reaching the environment now.
    func linkReach() async -> LinkReach
    /// The person asked to try again: from the start, as when the app opens.
    func tryAgain() async
    /// When the environment in use doesn't answer, or can't be used, and another one of this phone's does: the app goes to that one, which is returned.
    /// Nil: nothing changed. One that is still being tried, as after a choice by hand, is left alone.
    func goToOneThatAnswers() async -> PairedComputer?
    /// The app is in front of the person, or was put away: in front, an environment that comes back is found within seconds.
    func inFront(_ front: Bool) async
    func userInput() async
    /// The sessions the tab bar keeps live: the client never drops one of them to make room for another conversation.
    func keepFollowing(_ sessions: [String]) async
    /// A conversation that is neither on the bar nor on screen any more: no longer followed live.
    func stopFollowing(session: String) async
}

/// What `session.setLevel` said: the level is in force now, or (a running turn crossing the fully automatic boundary) at the turn's end.
public struct LevelChange: Equatable, Sendable {
    public var appliesWhenTurnEnds: Bool
    public init(appliesWhenTurnEnds: Bool = false) { self.appliesWhenTurnEnds = appliesWhenTurnEnds }
}
public struct SessionEditUnavailable: Error, Sendable { public init() {} }

public enum SessionEdit: Sendable, Encodable {
    case title(String), pinned(Bool), archived(Bool), label(String?), unread, transcript(String)
    /// Under another session in the list, or at the top level.
    case under(String?)

    public func encode(to encoder: Encoder) throws {
        var value = encoder.singleValueContainer()
        switch self {
        case .title(let title): try value.encode(["title": title])
        case .label(let name): try value.encode(["label": name])
        case .unread: try value.encode(["unread": true])
        case .transcript(let style): try value.encode(["transcript": style])
        case .pinned(let pinned): try value.encode(["pinned": pinned])
        case .archived(let archived): try value.encode(["archived": archived])
        case .under(let session): try value.encode(["under": session])
        }
    }
}

/// One session's own switches: its environment stays awake for it, and which connectors it may use.
public struct SessionOptions: Equatable, Sendable {
    public struct Connector: Equatable, Identifiable, Sendable {
        public let id: String
        public let name: String
        public var on: Bool
        public var needsSignIn: Bool
        public var canSignIn: Bool
        public struct Page: Equatable, Identifiable, Sendable {
            public let id, name: String
            public init(id: String, name: String) { self.id = id; self.name = name }
        }
        public let pages: [Page]
        public init(id: String, name: String, on: Bool, needsSignIn: Bool = false, canSignIn: Bool = false, pages: [Page] = []) {
            self.pages = pages
            self.id = id; self.name = name; self.on = on; self.needsSignIn = needsSignIn; self.canSignIn = canSignIn
        }
    }
    public var awake: Bool
    public var connectors: [Connector]
    public init(awake: Bool, connectors: [Connector]) { self.awake = awake; self.connectors = connectors }
}

/// `session.keepAwake` or `session.setPlugin`.
public enum SessionOption: Equatable, Sendable {
    case awake(Bool), connector(String, Bool)
}

public struct RoutineListUnavailable: Error, Sendable { public init() {} }

/// A computer whose MOSS does not let a phone set the approval level yet (an older engine refuses the call).
public struct LevelNotOffered: Error, LocalizedError, Equatable, Sendable {
    public init() {}
    public var errorDescription: String? { "Update MOSS on the environment to change this here." }
}

/// A computer whose MOSS does not keep session icons yet.
public struct IconsNotKept: Error, LocalizedError, Equatable, Sendable {
    public init() {}
    public var errorDescription: String? { "This environment's MOSS can't keep icons yet." }
}

public extension EngineClient {
    func conversation(bot: String, before: Int64?, limit: Int, from: Int64?, back: Int64?) async throws -> MessagePage { try await conversation(bot: bot, before: before, limit: limit) }
    func history(session: String, before: Int64?, limit: Int, from: Int64?, back: Int64?) async throws -> MessagePage { try await history(session: session, before: before, limit: limit) }
    var keepsReplies: Bool { false }
    func finishProject(session: String) async throws { throw SessionEditUnavailable() }
    func send(session: String, text: String, clientMessageId: String, images: [String], files: [String], replyTo: String?, on: HeldBubble?) async throws {
        try await send(session: session, text: text, clientMessageId: clientMessageId, images: images, files: files)
    }
    func react(session: String, message: String, piece: String, emoji: String?, words: String) async throws { throw RepliesNotOffered() }
    func thread(session: String, message: String) async throws -> MessagePage { throw RepliesNotOffered() }
    func openPage(session: String, call: String) async throws -> ConnectorPage { throw RepliesNotOffered() }
    func pageMessage(session: String, call: String, message: String, pressed: Bool) async throws -> ConnectorPageReply { throw RepliesNotOffered() }
    func sendWaiting(session: String, text: String, clientMessageId: String, images: [String], files: [String]) async throws { throw MessageBoxNotOffered() }
    func messageBox(session: String) async throws -> MessageBox { throw MessageBoxNotOffered() }
    @discardableResult
    func act(session: String, _ act: BoxAct) async throws -> String? { throw MessageBoxNotOffered() }
    func memberActivity(session: String) async throws -> String? { nil }
    func botMoods() async -> [String: String] { [:] }
    func sessionActivity() async -> [PhoneActivity] { [] }
    func botOrder() async throws -> BotOrder? { nil }
    func setBotOrder(_ order: BotOrder) async throws -> BotOrder? { nil }
    func sessionConnections() async throws -> [SessionConnection] { [] }
    func environmentStates() async throws -> [CodeEnvironment] { [] }
    func moveStand(session: String) async throws -> MoveStand? { nil }
    func move(session: String, _ act: MoveAct) async throws -> String? { throw EnvironmentRefused(words: "That didn't work.") }
    func changes(session: String) async throws -> SessionChanges { throw SessionPanelUnavailable() }
    func files(session: String, path: String, offset: Int) async throws -> SessionFilePage { throw SessionPanelUnavailable() }
    func saveFile(session: String, path: String, data: Data, was: FileStamp?) async throws -> FileSaved { throw SessionPanelUnavailable() }
    func findFiles(session: String, query: String, mode: String, cursor: String?) async throws -> FolderMatches { throw SessionPanelUnavailable() }
    func createFile(name: String, format: String) async throws -> CreatedFile { throw SessionPanelUnavailable() }
    func organize(session: String, edit: SessionEdit) async throws { throw SessionEditUnavailable() }
    func deleteCodingSession(_ id: String, confirmed: Bool) async throws -> [String] { throw SessionEditUnavailable() }
    func options(session: String) async throws -> SessionOptions { throw SessionEditUnavailable() }
    func setOption(session: String, _ change: SessionOption) async throws { throw SessionEditUnavailable() }
    func routines(bot: String) async throws -> RoutineListing { throw RoutineListUnavailable() }
    func memory(bot: String) async throws -> [BotMemoryFile] { [] }
    func memoryText(bot: String, path: String) async throws -> String { "" }
    func botScreen(bot: String, after: UInt64?, on: String?) async throws -> BotScreenNow? { nil }
    func screenWorks() async throws -> [ScreenWork] { [] }
    func screenWork(_ worker: ScreenWorker, after: UInt64?, on: String?) async throws -> (now: ScreenWork, picture: ScreenPicture?)? { nil }
    func giveBackScreen(_ worker: ScreenWorker, on: String?) async throws {}
    func searchPage(bot: String, cursor: Int64?) async throws -> (messages: [ChatMessage], next: Int64?) {
        let page = try await conversation(bot: bot, before: cursor, limit: 60)
        return (page.messages, page.hasMore ? page.messages.first?.at : nil)
    }
    func joinSharedEnvironments() async {}
    func markSeen(session: String, upTo: Int64) async throws {}
    func setSessionIcon(session: String, icon: String?) async throws { throw IconsNotKept() }
    func setSessionLevel(session: String, level: String, confirmed: Bool) async throws -> LevelChange { throw LevelNotOffered() }
    func networkChanged() async {}
    /// A client that can't tell more says only whether it is connected.
    func linkReach() async -> LinkReach { await connectionState() == .connected ? .up : .cantReach }
    func tryAgain() async { await networkChanged() }
    func goToOneThatAnswers() async -> PairedComputer? { nil }
    func inFront(_ front: Bool) async {}
    func userInput() async {}
    func keepFollowing(_ sessions: [String]) async {}
    func stopFollowing(session: String) async {}
    func send(session: String, text: String, clientMessageId: String) async throws {
        try await send(session: session, text: text, clientMessageId: clientMessageId, images: [], files: [])
    }
    /// An answer to a card with no checkboxes.
    func answer(card: Card, option: CardOption) async throws {
        try await answer(card: card, option: option, children: [])
    }
    /// A client that doesn't watch screens yet offers none.
    func computerDisplays(on: String?) async throws -> ComputerDisplays { throw ScreenNotOffered() }
    func watchScreen(display: UInt32, codecs: [ScreenCodec], on: String?) async throws -> ScreenWatching { throw ScreenNotOffered() }
    func tabPicture(id: String, after: UInt64?, on: String?) async throws -> TabPicture? { throw TabPicturesNotOffered() }
    /// Of the environment this phone is connected to.
    func watchableTabs() async throws -> [ViewableTab] { try await watchableTabs(on: nil) }
    func pointAt(tab: String, on: String?) async throws -> PageReading { throw SessionPanelUnavailable() }
    func pointed(tab: String, at choice: PageChoice, on: String?) async throws -> PartWords { throw SessionPanelUnavailable() }
    func showPage(tab: String, stream: String, as device: PageDevice?, on: String?) async throws { throw SessionPanelUnavailable() }
    func watchTab(id: String) async throws -> TabWatching { try await watchTab(id: id, on: nil) }
    func computerDisplays() async throws -> ComputerDisplays { try await computerDisplays(on: nil) }
    func watchScreen(display: UInt32) async throws -> ScreenWatching { try await watchScreen(display: display, codecs: [], on: nil) }
    /// A client that doesn't know the engine's notices has none.
    func notices() async throws -> [EngineNotice] { [] }
    func noticesSeen(id: String?) async throws {}
    func noticesDismiss(id: String?) async throws {}
    /// A client that doesn't offer the one settings list reads as an older MOSS.
    func secretPending() async throws -> [PrivatePrompt] { [] }
    func secretSubmit(_ prompt: PrivatePrompt, value: String) async throws -> Bool { throw PrivateEntryUnavailable() }
    func unlockAbout(card: String) async throws -> UnlockAbout? { nil }
    func unlockEnter(card: String, about: UnlockAbout, password: String) async throws -> String? { throw PrivateEntryUnavailable() }
    func secretRefuse(_ prompt: PrivatePrompt) async throws -> Bool { throw PrivateEntryUnavailable() }
    func settingsList(computer: String? = nil) async throws -> [SettingsComputerList] { throw SettingsNotOffered() }
    func settingsLook() async throws -> [SettingsComputerList] { try await settingsList(computer: nil) }
    func ownSettings() async throws -> SettingsComputerList? { try await settingsList(computer: nil).first { $0.isSelf } }
    func settingsChoices(computer: String, list: String) async throws -> SettingChoices { throw SettingsNotOffered() }
    func settingsSet(computer: String, id: String, value: SettingValue, confirmed: Bool) async throws -> SettingsEntry { throw SettingsNotOffered() }
    func createBot(name: String, model: String?) async throws -> Bot { try await createBot(name: name, model: model, instructions: nil) }
    func host<A: Sendable>(_ request: HostRequest<A>) async throws -> A { throw HostSettingsNotOffered() }
    func saveSecret(name: String, purpose: String, value: String) async throws { throw NotSaved() }
    func saveProviderKey(plugin: String, index: Int, key: String) async throws -> Bool { throw NotSaved() }
    func providerBrowser(plugin: String, index: Int) async throws -> URL? { throw HostSettingsNotOffered() }
    func saveSettingKey(computer: String, id: String, value: String?) async throws -> SettingsEntry { throw NotSaved() }
    /// Single-host fallback for clients that do not track multiple hosts.
    func keptFiles(_ ids: [String]) async throws -> [KeptFile] { [] }
    func library(_ ask: LibraryAsk, cursor: String?) async throws -> LibraryPage { throw NoEngineClient.NoEngine() }
    func librarySpace() async throws -> LibrarySpace { throw NoEngineClient.NoEngine() }
    func removeFromLibrary(_ files: [String]) async throws { throw NoEngineClient.NoEngine() }
    func hosts() async -> [PairedHost] {
        guard let c = await pairedComputer else { return [] }
        return [PairedHost(id: c.id, name: c.name, deviceName: c.deviceName, lastSeen: c.lastSeen, isActive: true)]
    }
    func selectHost(id: String) async throws -> PairedComputer {
        guard let c = await pairedComputer, c.id == id else { throw PairingError.unreachable }
        return c
    }
    func removeHost(id: String) async -> PairedComputer? {
        await unpair()
        return nil
    }
}

public extension EngineClient {
    func backends() async throws -> [AgentBackend] { try await backends(on: nil) }
    func startOptions(backend: String) async throws -> BackendOptions { try await startOptions(backend: backend, on: nil) }
}
