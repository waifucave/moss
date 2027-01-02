import Foundation
import MossPhoneKit

// What `CoreEngineClient` needs from the phone core (native/phone-core), one to one with its Swift binding. The core
// decodes the engine's payloads once, in Rust, into typed records (lane PC3); `MossEngineCore` conforms the binding to
// these protocols and maps each record onto the screens' models (MossPhoneKit) and nothing else. Keeping the client on
// this mirror lets it build and test without the core's XCFramework (built only in CI).

/// Which of the two phone apps a pairing is for (`PhoneApp` in the core).
public enum LinkApp: String, Sendable, Hashable { case moss, code }

/// A computer this phone is paired with (`PairedComputer` in the core).
public struct LinkComputer: Sendable, Hashable {
    public var id: String
    public var name: String
    public var app: LinkApp
    public var pairedAt: Int64
    public init(id: String, name: String, app: LinkApp, pairedAt: Int64) { self.id = id; self.name = name; self.app = app; self.pairedAt = pairedAt }
}

/// What the person's environments are now, as the one asked and the devices' signed statements say (`GroupChange`).
public struct LinkGroup: Sendable, Equatable {
    /// Every environment this core may link with.
    public var environments: [LinkComputer]
    /// This phone itself is out of the person's devices.
    public var selfOut: Bool
    /// The key this phone's other app has at the environment asked: what an introduction in its place names. Nil from an older MOSS.
    public var otherApp: String?
    public init(environments: [LinkComputer], selfOut: Bool = false, otherApp: String? = nil) { self.environments = environments; self.selfOut = selfOut; self.otherApp = otherApp }
}

/// One of the phone's keys says that another is the same phone's (`SamePhone`).
public struct LinkSamePhone: Sendable, Equatable {
    public var publicKey: String
    public var sig: String
    public init(publicKey: String, sig: String) { self.publicKey = publicKey; self.sig = sig }
}

/// The link's state (`LinkState`).
public enum LinkState: Sendable, Equatable { case connecting, up, down, unpaired, revoked, closed }

/// A card the core issued for display (`CardView`, an object only the core makes). `card` is what the screen draws, read from
/// the very JSON the core checked against its hash (`Card.read`, every string through the core's visible-text rule), or nil
/// when that is no card at all; `handle` is the core's own object, handed back unchanged to
/// answer it: the client never builds one.
public final class ShownCard: @unchecked Sendable {
    public let id: String
    public let hash: String
    public let card: Card?
    /// Whose it is, as the core read it from the card: the bot or the session that raised it.
    public let bot: String?
    public let session: String?
    public let handle: AnyObject
    public init(id: String, hash: String, card: Card?, bot: String? = nil, session: String? = nil, handle: AnyObject) {
        self.id = id; self.hash = hash; self.card = card; self.bot = bot; self.session = session; self.handle = handle
    }
}

/// How a card was settled (`card.get`), read back after an answer timed out.
public struct LinkCardOutcome: Sendable, Equatable {
    public var outcome: String?
    public var option: String?
    public init(outcome: String?, option: String?) { self.outcome = outcome; self.option = option }
}

/// One event of a session's log as the core typed it (`SessionItem`): a message the conversation draws, a turn's start
/// or end (the one status line), a question, or something the phone doesn't draw.
public enum LinkItem: Sendable, Equatable {
    case message(ChatMessage)
    /// The active tool's drawing and the step it updates. A matching result retires the drawing.
    case toolActivity(callId: String, icon: MossIcon?, row: ChatMessage? = nil)
    /// A call that drew a page: it ended, and a coding session shows its page there. (A bot sends one with a message of its own.)
    case drew(ChatMessage)
    /// A turn started; `messages` are the seqs of the messages it starts with (no longer queued). `tellsSent`: a `delivery` says when the
    /// model has them; else the start does.
    case turnStarted(messages: [UInt64], at: Int64? = nil, tellsSent: Bool = false)
    case turnEnded
    /// A failed turn is distinct from an interruption and an ordinary status update.
    case turnFailed(ChatMessage)
    /// What a bot is doing right now, in the engine's words (`turn_step`); `nil`: it has answered.
    case turnStep(String?, told: Told? = nil)
    /// The next whole bubbles of the answer a bot is writing (`reply_bubble`); `first`: they begin it.
    case replyBubble(String, first: Bool, answers: ReplyLink? = nil)
    /// A turn ended by the person's Stop (`stopReason` `aborted`): its "Interrupted" note.
    case turnAborted(ChatMessage)
    /// Messages already shown changed how they stand (`message_delivery`).
    case delivery(messages: [UInt64], change: DeliveryChange, why: String?)
    /// A bot corrected the message shown under `of` (`message_changed`).
    case corrected(of: UInt64, text: String)
    /// A reaction to the message shown under `of` (`message_reaction`).
    case reacted(of: UInt64, mine: Bool, piece: String, emoji: String?)
    /// A question closed, and how (`question_resolved`).
    /// `answers`: what the person gave, when the answer went to the bot as their message.
    case questionResolved(callId: String, state: AskedQuestion.State, answers: [QuestionAnswer]? = nil)
    /// The provider is asked again for the running turn (`provider_retry`), live only.
    case retrying(TurnRetry)
    /// The answer is being written (`assistant_delta`).
    case answering
    case other
}

/// A page of a session's log, oldest first (`MessagePage`). `seq` orders it; the oldest is where "earlier" starts.
public struct LinkPage: Sendable {
    public var session: String
    public var items: [(seq: UInt64, item: LinkItem)]
    public var hasMore: Bool
    public init(session: String, items: [(seq: UInt64, item: LinkItem)], hasMore: Bool) { self.session = session; self.items = items; self.hasMore = hasMore }
}

/// What the computer's `browser.phone` stream brings (`PhoneBrowserItem`).
public enum PhoneLinkItem: Sendable, Equatable {
    case request(String)
    /// The stream ended, or a newer one replaced it: the tabs its bot opened are no longer the computer's.
    case streamEnded
}

/// What a connection tells, in order (`ConnEvent`).
public enum LinkEvent: Sendable {
    case connecting
    case up
    case pendingCards([ShownCard])
    case cardRequested(ShownCard)
    case cardResolved(id: String, outcome: String)
    case activity(PhoneActivity)
    case botChanged(Bot)
    case botSummaryChanged(BotSummary)
    case botOrderChanged(BotOrder)
    case botScreenChanged(bot: String)
    case screenWorkChanged(ScreenWorker, computer: String, ScreenWork?)
    case botRemoved(id: String)
    case sessionChanged(SessionRow)
    case sessionRemoved(id: String)
    case sessionItem(session: String, seq: UInt64, item: LinkItem)
    /// The engine's notices changed (`notice_changed`): each as it is now, or (`gone`) removed.
    case noticeChanged([EngineNotice], gone: Bool)
    /// Settings of one environment changed (`settings_changed`).
    case secretPromptsChanged
    case settingsChanged(computer: String, ids: [String])
    /// A card whose hash didn't match: not shown, never signed.
    case tamperedCard
    /// A message larger than the phone takes was dropped.
    case messageDropped
    /// Any other notification the core passes on untyped.
    case notification(method: String, paramsJSON: String)
    case down(reason: String)
    case unpaired
    case revoked
    case lagged
    case closed
}

/// The core's errors (`CoreError`), in the client's terms. The texts are the core's own words.
public enum LinkError: Error, Sendable, Equatable {
    /// The store can't be read now (the Keychain before the first unlock): try again later. Never "not paired".
    case storageNotAvailable(String)
    case storage(String)
    case invalid(String)
    case refused(String)
    case protocolError(String)
    case offline(String)
    case timeout(String)
    /// The engine answered with a JSON-RPC error; `words` is the engine's message, cleaned by the core.
    case rpc(code: Int64, words: String, dataJSON: String?)
    case revoked(String)
    case closed(String)
    case tamperedCard(String)

    /// The engine has no such door, or doesn't open it to a phone (an older engine, or a door not merged yet).
    public var isNotOffered: Bool {
        if case .rpc(let code, let words, _) = self { return code == -32601 || code == -32010 || (code == -32001 && words.contains("may not call")) }
        return false
    }
}

/// A pairing in progress (`Pairing`).
public protocol PairingLink: AnyObject, Sendable {
    var words: [String] { get }
    var computerName: String { get }
    func confirm() async throws -> LinkComputer
    func reject() async
}

/// One computer's link and client connection (`Connection`): the core's typed calls, already decoded.
public protocol ConnectionLink: AnyObject, Sendable {
    func nextEvent() async -> LinkEvent?
    /// The person's environments, asked of this one: from then on the core pairs with those that belong, and with none that is out.
    func readEnvironments() async throws -> LinkGroup
    /// Whether this environment took it that the other key is this phone too; false: it doesn't know that key yet.
    func saySamePhone(_ other: LinkSamePhone) async throws -> Bool
    /// Tells it which of its entries this phone had before it was paired anew (`keepReplaced`), once.
    func sayReplaced() async throws
    func fetchCard(_ id: String) async throws -> ShownCard
    /// Follows a conversation live (`session.attach`): the newest place in its log.
    func attach(session: String, since: UInt64?) async throws -> UInt64
    func detach(session: String) async throws
    /// The ids of the cards pending now (`card.list`).
    func pendingCardIDs() async throws -> [String]
    /// How a card was settled (`card.get`).
    func cardOutcome(id: String) async throws -> LinkCardOutcome
    /// Signs and sends the answer to the card the core issued (`answer_card`): `card.handle` goes back as it came.
    func answer(_ card: ShownCard, option: String, children: [String]) async throws -> (accepted: Bool, reason: String?)
    func sendMessage(session: String, text: String, clientMessageId: String, images: [String], files: [String], wait: Bool) async throws -> UInt64
    /// The same as an answer to a message of a bot's conversation, or to one bubble of it.
    func sendReply(session: String, text: String, clientMessageId: String, images: [String], files: [String], to message: String, on: HeldBubble?) async throws -> UInt64
    func react(session: String, message: String, piece: String, emoji: String?, words: String) async throws
    func thread(session: String, message: String) async throws -> LinkPage
    func openPage(session: String, call: String) async throws -> ConnectorPage
    func pageMessage(session: String, call: String, message: String, pressed: Bool) async throws -> ConnectorPageReply
    func stageFile(session: String, name: String, data: Data) async throws -> (name: String, path: String)
    func stageImage(session: String, mediaType: String, data: Data) async throws -> String
    /// A file a reply listed (`session.replyFile`): the full bytes, fetched in chunks by the core.
    func filePiece(_ at: FileAt, offset: Int64) async throws -> FilePiece
    func libraryPreview(_ id: String) async throws -> Data?
    /// Whether files of a conversation can be opened now (`library.files`).
    func libraryFiles(_ ids: [String]) async throws -> [KeptFile]
    func library(_ ask: LibraryAsk, cursor: String?) async throws -> LibraryPage
    func librarySpace() async throws -> LibrarySpace
    func removeFromLibrary(_ files: [String]) async throws
    func memory(bot: String) async throws -> [BotMemoryFile]
    func memoryText(bot: String, path: String) async throws -> String

    func activities(kind: String) async throws -> [PhoneActivity]
    func routines(bot: String) async throws -> RoutineListing
    func bots() async throws -> [Bot]
    func botSummaries() async throws -> [BotSummary]
    func conversation(bot: String, beforeSeq: Int64?, limit: UInt32) async throws -> LinkPage
    func markRead(bot: String, at: Int64) async throws
    /// The person has seen a coding session up to this event (`session.read`).
    func markSeen(session: String, upTo: Int64) async throws
    /// `nil`: an engine that keeps no order.
    func botOrder() async throws -> BotOrder?
    func setBotOrder(_ order: BotOrder) async throws -> BotOrder?
    func createBot(name: String, model: String?, instructions: String?) async throws -> Bot
    func sessionConnections() async throws -> [SessionConnection]
    func environmentStates() async throws -> [CodeEnvironment]
    func changes(session: String) async throws -> SessionChanges
    func files(session: String, path: String, offset: Int) async throws -> SessionFilePage
    func findFiles(session: String, query: String, mode: String, cursor: String?) async throws -> FolderMatches
    func createFile(name: String, format: String) async throws -> CreatedFile
    func organize(session: String, edit: SessionEdit) async throws
    func deleteCodingSession(_ id: String, confirmed: Bool) async throws -> [String]
    func options(session: String) async throws -> SessionOptions
    func setOption(session: String, _ change: SessionOption) async throws
    func sessions() async throws -> [SessionRow]
    func history(session: String, beforeSeq: Int64?, limit: UInt32) async throws -> LinkPage
    func stop(session: String) async throws
    func setMode(session: String, option: String, mode: String) async throws
    func setModel(session: String, model: String, effort: String?) async throws
    /// `session.setIcon`: the person's icon for a session (an id of the icon set); `nil` clears it.
    func setSessionIcon(session: String, icon: String?) async throws
    /// `session.setLevel`: the session's approval level; true when a running turn keeps the old level until it ends.
    func setSessionLevel(session: String, level: String, confirmed: Bool) async throws -> Bool
    func composerOffers(session: String) async throws -> ComposerOffers
    func pendingQuestion(session: String) async throws -> AskQuestion?
    func answerQuestion(session: String, callId: String, answers: [String: String]) async throws
    func skipQuestion(session: String, callId: String) async throws
    func backends(computer: String?) async throws -> [AgentBackend]
    func startOptions(backend: String, computer: String?) async throws -> BackendOptions
    func recentStart() async throws -> RecentStart
    func startSession(_ request: StartRequest) async throws -> String
    func finishProject(session: String) async throws
    /// `models.list`: the models on offer (signed in), and the default.
    func models(session: String?) async throws -> NewBotOptions
    func runCommand(name: String) async throws
    /// `browser.watchable`: the tabs on the computer this phone may watch.
    func watchable(on: String?) async throws -> [ViewableTab]
    /// The next request the computer made of the phone's own browser (JSON, on its `browser.phone` stream); nil once closed.
    func nextPhoneItem() async -> PhoneLinkItem?
    /// Sends the computer one JSON message on that stream (an answer or a tab event); throws while it has none open.
    func sendPhoneMessage(_ json: String) throws
    /// `browser.stream`: starts watching a tab, H.264 or pictures; the core's `TabWatch`, in the screens' terms.
    func watchTab(id: String, maxKbps: Int?, on: String?) async throws -> TabWatching
    /// `screen.displays`: the computer's displays this phone may watch and drive, and why the list is empty when it is.
    func screenDisplays(on: String?) async throws -> ComputerDisplays
    /// `screen.bot` and `screen.giveBack`: what a bot does on an environment's screen, and its screen given back to it.
    func botScreen(bot: String, after: UInt64?, on: String?) async throws -> BotScreenNow?
    func giveBackScreen(_ worker: ScreenWorker, on: String?) async throws
    func screenWorks() async throws -> [ScreenWork]
    func screenWork(_ worker: ScreenWorker, after: UInt64?, on: String?) async throws -> (now: ScreenWork, picture: ScreenPicture?)?
    /// `notices.list`, `notices.seen` and `notices.dismiss` (an nil id is every notice).
    func notices() async throws -> [EngineNotice]
    func noticesSeen(id: String?) async throws
    func noticesDismiss(id: String?) async throws
    /// The features the paired environment named in `protocol.hello` (for example `"settings.list"`).
    func features() -> [String]
    /// `settings.list`, `settings.choices` and `settings.set`.
    func secretPending() async throws -> [PrivatePrompt]
    func secretRefuse(request: String) async throws -> Bool
    func secretSubmit(request: String, value: String) async throws -> Bool
    func unlockAbout(card: String) async throws -> UnlockAbout?
    func unlockEnter(card: String, about: UnlockAbout, password: String) async throws -> String?
    func settingsList(computer: String?) async throws -> [SettingsComputerList]
    /// The same for a page of settings that is open.
    func settingsLook() async throws -> [SettingsComputerList]
    func settingsChoices(computer: String, list: String) async throws -> SettingChoices
    func settingsSet(computer: String, id: String, value: SettingValue, confirmed: Bool) async throws -> SettingsEntry
    /// One of `HostRequest`'s calls, over the core's plain `call`: the params and the answer as JSON.
    func hostCall(method: String, params: String) async throws -> String
    /// The core's typed calls for a value the person typed: sent once on the live link, and a failure repeats nothing.
    func secretSave(name: String, purpose: String, value: String) async throws
    func providerKey(plugin: String, index: Int, key: String) async throws -> Bool
    func providerBrowser(plugin: String, index: Int) async throws -> String?
    func settingsSecret(computer: String, id: String, value: String?) async throws -> SettingsEntry
    /// `screen.watch`: starts watching a display and opens its control stream; the core's `ScreenWatch`, in the screens' terms.
    func watchScreen(display: UInt32, maxKbps: Int?, codecs: [ScreenCodec], on: String?) async throws -> ScreenWatching

    func state() -> LinkState
    func networkChanged()
    /// How it stands with reaching the environment (`Reach`).
    func reach() -> LinkReach
    /// From the start, on a fresh network endpoint (`try_again`).
    func tryAgain()
    func inFront(_ front: Bool)
    /// The link's own plain log lines since last asked: no address, key or code in them.
    func takeLog() -> [String]
    func disconnect()
}

public extension ConnectionLink {
    func finishProject(session: String) async throws { throw SessionEditUnavailable() }
    func activities(kind: String) async throws -> [PhoneActivity] { throw NotAvailableYet("activity.list") }
    func sessionConnections() async throws -> [SessionConnection] { [] }
    func environmentStates() async throws -> [CodeEnvironment] { [] }
    func changes(session: String) async throws -> SessionChanges { throw SessionPanelUnavailable() }
    func files(session: String, path: String, offset: Int) async throws -> SessionFilePage { throw SessionPanelUnavailable() }
    func findFiles(session: String, query: String, mode: String, cursor: String?) async throws -> FolderMatches { throw SessionPanelUnavailable() }
    func createFile(name: String, format: String) async throws -> CreatedFile { throw SessionPanelUnavailable() }
    func organize(session: String, edit: SessionEdit) async throws { throw SessionEditUnavailable() }
    func deleteCodingSession(_ id: String, confirmed: Bool) async throws -> [String] { throw SessionEditUnavailable() }
    func options(session: String) async throws -> SessionOptions { throw SessionEditUnavailable() }
    func setOption(session: String, _ change: SessionOption) async throws { throw SessionEditUnavailable() }
    func routines(bot: String) async throws -> RoutineListing { throw RoutineListUnavailable() }
    /// A link without screens reads as an engine that doesn't offer them.
    func screenDisplays(on: String?) async throws -> ComputerDisplays { throw ScreenNotOffered() }
    func botScreen(bot: String, after: UInt64?, on: String?) async throws -> BotScreenNow? { throw ScreenNotOffered() }
    func giveBackScreen(_ worker: ScreenWorker, on: String?) async throws { throw ScreenNotOffered() }
    func screenWorks() async throws -> [ScreenWork] { throw ScreenNotOffered() }
    func screenWork(_ worker: ScreenWorker, after: UInt64?, on: String?) async throws -> (now: ScreenWork, picture: ScreenPicture?)? { throw ScreenNotOffered() }
    /// A link that doesn't know the call keeps nothing.
    func markSeen(session: String, upTo: Int64) async throws {}
    /// A link that doesn't know icons can't keep one.
    func setSessionIcon(session: String, icon: String?) async throws { throw IconsNotKept() }
    /// A link that doesn't know the call can't set a level.
    func setSessionLevel(session: String, level: String, confirmed: Bool) async throws -> Bool { throw LevelNotOffered() }
    func watchScreen(display: UInt32, maxKbps: Int?, codecs: [ScreenCodec], on: String?) async throws -> ScreenWatching { throw ScreenNotOffered() }
    /// A link that doesn't know the notices has none.
    func notices() async throws -> [EngineNotice] { [] }
    func noticesSeen(id: String?) async throws {}
    func noticesDismiss(id: String?) async throws {}
    /// A link that doesn't report features or settings reads as an older MOSS.
    func features() -> [String] { [] }
    func secretPending() async throws -> [PrivatePrompt] { [] }
    func secretRefuse(request: String) async throws -> Bool { throw PrivateEntryUnavailable() }
    func secretSubmit(request: String, value: String) async throws -> Bool { throw PrivateEntryUnavailable() }
    func unlockAbout(card: String) async throws -> UnlockAbout? { nil }
    func unlockEnter(card: String, about: UnlockAbout, password: String) async throws -> String? { throw PrivateEntryUnavailable() }
    func settingsList(computer: String?) async throws -> [SettingsComputerList] { throw SettingsNotOffered() }
    func settingsLook() async throws -> [SettingsComputerList] { try await settingsList(computer: nil) }
    func settingsChoices(computer: String, list: String) async throws -> SettingChoices { throw SettingsNotOffered() }
    func settingsSet(computer: String, id: String, value: SettingValue, confirmed: Bool) async throws -> SettingsEntry { throw SettingsNotOffered() }
    func hostCall(method: String, params: String) async throws -> String { throw LinkError.rpc(code: -32601, words: "", dataJSON: nil) }
    func secretSave(name: String, purpose: String, value: String) async throws { throw NotSaved() }
    func providerKey(plugin: String, index: Int, key: String) async throws -> Bool { throw NotSaved() }
    func providerBrowser(plugin: String, index: Int) async throws -> String? { throw NotSaved() }
    func settingsSecret(computer: String, id: String, value: String?) async throws -> SettingsEntry { throw NotSaved() }
}

/// The phone core (`PhoneCore`), made over the host's store.
public protocol CoreLink: AnyObject, Sendable {
    func pairedComputers() throws -> [LinkComputer]
    var deviceName: String { get }
    /// This core's own id on the link.
    var deviceID: String { get }
    /// Said with this core's key to an environment, over the link `first` proved: both are this phone's.
    func samePhone(computerId: String, first: String) throws -> LinkSamePhone
    /// Said with this core's key, the one the phone had with an environment, as it is paired anew: the key with the id `new` takes its place there.
    func replacedBy(computerId: String, new: String) throws -> LinkSamePhone
    /// Kept in this core's store until that environment has taken it (`sayReplaced`).
    func keepReplaced(computerId: String, _ said: LinkSamePhone) throws
    func sharePhonePairing(_ id: String) throws
    /// Leaves an introduction that this phone's other app can take its pairing over again with, in place of the key `replaces` it has there.
    func sharePhonePairingAgain(_ id: String, replaces: String) throws
    func joinPhonePairing(_ id: String, app: LinkApp) async throws -> LinkComputer
    func beginPairing(qr: String, app: LinkApp) async throws -> PairingLink
    /// Pairs again by the key this store has with that environment; refused when that key is out, or by an older MOSS.
    func pairAgain(qr: String, app: LinkApp) async throws -> PairingLink
    func connect(computerId: String, clientName: String, areas: [String]) async throws -> ConnectionLink
    /// The environment a code names, when this core is paired with it: where it is now is taken from the code.
    func pairedByCode(_ qr: String) throws -> LinkComputer?
    func forgetComputer(_ id: String) throws
    func shutdown() async
}

public extension ConnectionLink {
    func libraryFiles(_ ids: [String]) async throws -> [KeptFile] { [] }
    func library(_ ask: LibraryAsk, cursor: String?) async throws -> LibraryPage { throw LinkError.rpc(code: -32601, words: "no such method", dataJSON: nil) }
    func librarySpace() async throws -> LibrarySpace { throw LinkError.rpc(code: -32601, words: "no such method", dataJSON: nil) }
    func libraryPreview(_ id: String) async throws -> Data? { throw LinkError.rpc(code: -32601, words: "no such method", dataJSON: nil) }
    func memory(bot: String) async throws -> [BotMemoryFile] { throw LinkError.rpc(code: -32601, words: "no such method", dataJSON: nil) }
    func memoryText(bot: String, path: String) async throws -> String { throw LinkError.rpc(code: -32601, words: "no such method", dataJSON: nil) }
    func removeFromLibrary(_ files: [String]) async throws { throw LinkError.rpc(code: -32601, words: "no such method", dataJSON: nil) }
    func readEnvironments() async throws -> LinkGroup { throw LinkError.rpc(code: -32601, words: "no such method", dataJSON: nil) }
    func saySamePhone(_ other: LinkSamePhone) async throws -> Bool { false }
    func sayReplaced() async throws {}
    func reach() -> LinkReach { state() == .up ? .up : .trying }
    func tryAgain() { networkChanged() }
    func inFront(_ front: Bool) {}
    func takeLog() -> [String] { [] }
}

public extension CoreLink {
    var deviceID: String { "" }
    func samePhone(computerId: String, first: String) throws -> LinkSamePhone { throw LinkError.invalid("not offered") }
    func replacedBy(computerId: String, new: String) throws -> LinkSamePhone { throw LinkError.invalid("not offered") }
    func keepReplaced(computerId: String, _ said: LinkSamePhone) throws {}
    func pairedByCode(_ qr: String) throws -> LinkComputer? { nil }
    func sharePhonePairing(_ id: String) throws {}
    func sharePhonePairingAgain(_ id: String, replaces: String) throws {}
    func joinPhonePairing(_ id: String, app: LinkApp) async throws -> LinkComputer { throw PairingError.unreachable }
}

/// How the client reaches the core and its store: making a core per host prefix (again, after an unpair or a locked
/// Keychain), emptying one host's items or the whole service (when the last host is removed, leaving nothing of any
/// pairing), reading/writing the host index in the same Keychain service, and the engine's one rule for drawing text
/// outside a typed field (`visible_text`).
public struct CoreFactory: Sendable {
    public var invitations: @Sendable () throws -> [String] = { [] }
    public var withdrawInvitation: @Sendable (String) throws -> Void = { _ in }
    /// Whether the store under this prefix keeps a list of paired environments: asked without opening it, which would make keys in an empty one.
    public var holdsPairing: @Sendable (String) -> Bool = { _ in false }
    /// The environment a pairing code names (its id), read from the code alone; nil when it isn't one.
    public var environmentOfCode: @Sendable (String) -> String? = { _ in nil }
    /// How long a paired environment's link has to come up when its code is read again; one that is only slow stays the pairing it is.
    var linkWait: Duration = .seconds(20)
    /// How long an environment beside the one in use has to answer, when that one doesn't.
    var answerWait: Duration = .seconds(8)
    /// How long it waits between two tries to take one pairing over again, and between two looks for an environment that answers.
    var againAfter: Duration = .seconds(60)
    var lookAfter: Duration = .seconds(20)
    public var makeForPrefix: @Sendable (String) throws -> CoreLink
    public var wipePrefix: @Sendable (String) throws -> Void
    public var wipeStore: @Sendable () throws -> Void
    public var loadIndex: @Sendable () throws -> Data?
    public var saveIndex: @Sendable (Data) throws -> Void
    public var deleteIndex: @Sendable () throws -> Void
    public var visible: @Sendable (String) -> String
    /// The same rule for a name (a computer's): `visible_text(text, name: true)`.
    public var visibleName: @Sendable (String) -> String

    public init(
        makeForPrefix: @escaping @Sendable (String) throws -> CoreLink,
        wipePrefix: @escaping @Sendable (String) throws -> Void,
        wipeStore: @escaping @Sendable () throws -> Void,
        loadIndex: @escaping @Sendable () throws -> Data?,
        saveIndex: @escaping @Sendable (Data) throws -> Void,
        deleteIndex: @escaping @Sendable () throws -> Void,
        visible: @escaping @Sendable (String) -> String = { $0 },
        visibleName: @escaping @Sendable (String) -> String = { $0 }
    ) {
        self.makeForPrefix = makeForPrefix
        self.wipePrefix = wipePrefix
        self.wipeStore = wipeStore
        self.loadIndex = loadIndex
        self.saveIndex = saveIndex
        self.deleteIndex = deleteIndex
        self.visible = visible
        self.visibleName = visibleName
    }

    /// Single-host convenience initializer (used by existing tests).
    public init(make: @escaping @Sendable () throws -> CoreLink, wipeStore: @escaping @Sendable () throws -> Void, visible: @escaping @Sendable (String) -> String = { $0 },
                visibleName: @escaping @Sendable (String) -> String = { $0 }) {
        final class IndexBox: @unchecked Sendable {
            let lock = NSLock()
            var data: Data?
        }
        let box = IndexBox()
        self.init(
            makeForPrefix: { _ in try make() },
            wipePrefix: { _ in try wipeStore() },
            wipeStore: {
                box.lock.withLock { box.data = nil }
                try wipeStore()
            },
            loadIndex: { box.lock.withLock { box.data } },
            saveIndex: { d in box.lock.withLock { box.data = d } },
            deleteIndex: { box.lock.withLock { box.data = nil } },
            visible: visible,
            visibleName: visibleName
        )
    }
}
