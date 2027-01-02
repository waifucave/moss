import Foundation

// Debug only: a Release build carries no fake and no sample data (see Roots.swift `Fake`).
#if DEBUG
import UIKit

/// Give the file editor its reply only after the next keystroke. No timer or file contents are needed.
@MainActor private func waitForTyping() async {
    for await _ in NotificationCenter.default.notifications(named: UITextView.textDidChangeNotification) { return }
}

@MainActor private func waitForEntry() async {
    for await _ in NotificationCenter.default.notifications(named: UITextField.textDidChangeNotification) { return }
}

/// Exercise the live controls without opening the microphone, speaker or a network connection.
@MainActor
final class SilentTalkDevice: TalkDevice {
    let audio: AsyncStream<Data>
    private let input: AsyncStream<Data>.Continuation

    init() { (audio, input) = AsyncStream<Data>.makeStream() }
    func play(_ part: VoiceAudio) {}
    func mute(_ on: Bool) {}
    func close() { input.finish() }
}

/// The engine client the screens run on until lane PC's core exists: in memory, serving `SampleData`, and
/// deterministic. A turn it starts is finished by `finishTurn` (the apps call it after a short
/// delay, tests call it directly).
public actor FakeEngineClient: EngineClient {
    public enum Scenario: Sendable {
        /// Paired, everything quiet.
        case idle
        /// Paired, and nothing waits for the person (no cards): the plain list.
        case quiet
        case privateEntry
        case codeLayout
        case work
        /// Paired; two sessions stand under another one, one of them a step further in.
        case nested
        case replyFiles
        /// Files the library keeps: one that can be opened, one on an environment that is off, one deleted from the library.
        case keptFiles
        /// A file's card in each of its states: where it lies, on its way with a stop, too large, why it can't be had.
        case fileStates
        /// The README's pictures; the same with a bot's card waiting.
        case readme, readmeCard
        case paleRail
        case seenSpacing
        /// Paired; under a message that was seen Luna asks one thing, Juniper two (several may be picked), and Ember thinks. `-asked end`: the questions' own messages aren't loaded.
        case asking
        /// The same conversation as its newest message's turn begins; its request goes out a while later.
        case seenLater
        case headerFade
        case bottomEdge
        /// Paired, and Alpha's turn is running (status line, Stop showing).
        case midTurn
        case toolActivity
        /// Paired; coding sessions with sessions of their own under them, one that asks two questions.
        case codeNested
        /// Paired; a message is sent and Alpha answers it, again and again (the film of the message motion).
        case botSteps
        /// The same under a long conversation, all of it loaded (240 messages, or `-messages`): does it stay as smooth?
        case botStepsLong
        /// 130 numbered messages, then a turn of 300 calls that goes on, over an engine that pages by events (`-scenario longTurn`).
        case longTurn
        /// A step that stands for ten seconds, the next one, and the answer in the middle of its words.
        case botStepStands
        /// Not paired yet.
        case unpaired
        /// Paired, but the computer cannot be reached: every call fails.
        case unreachable
        /// Paired, and nothing exists yet: no bots, sessions or cards.
        case empty
        /// Paired, and every call waits (the loading state).
        case loading
        /// Paired; one card has expired and another was answered on another device.
        case cardStates
        /// Paired; sending a message fails.
        case sendFails
        /// Paired; the provider-consent card waits (its provider is in `host` only).
        case providerConsent
        /// A plugin was installed from a terminal: its card is no bot's and no session's.
        case looseCard
        /// Paired; the one card waiting is the engine's with no internet.
        case noInternet
        /// Paired; Claude Opus 5.6 was refused for want of data retention: the card in the bot's chat offers Opus 5.5.
        case modelRefused
        case pictureCard
        /// Paired; Alpha asks to start a coding agent on another environment, the card at the foot of its conversation: from an older
        /// engine (`startAgentOld`).
        case startAgentOld
        /// The same, from an engine that says the card in words.
        case startAgent
        /// The same on a model with no plain name, with a saved key.
        case startAgentModel
        /// Paired; Alpha asks to use an app, the small card at the foot of its conversation; and all three such cards (an app, one that can
        /// run commands, the mouse and keyboard).
        case appAccess
        case appAccessAll
        /// A locked Mac that Alpha needs: with the password's field, with one kept, and back after a wrong one.
        case unlockScreen, unlockKept, unlockWrong
        case macosAsks, macosStays
        /// What a bot proposes to connect: one in its conversation, and all of them.
        case connect
        case connectHistory
        case connectService
        case connectSetUp
        case connectSetUpCanva
        /// GitHub proposed, which isn't set up yet: its token is entered on the computer.
        case connectToken
        /// The same with a token already kept.
        case connectTokenKept
        /// The same of a bot on another environment, Laptop, which is on.
        case connectThere
        /// Paired; Claude on Google Cloud has no key yet, one kept for Gemini fits it, and its place is Belgium.
        case claudeOnGoogle
        /// Paired and the bots are here; the environment's settings are on their way, or it went off before they came.
        case settingsWait, settingsOff
        case connectAll
        /// Paired; Alpha asks for the person's own browser, or can't use it: refused, or macOS's permissions missing.
        case browserAsks, browserRefused, browserPermissions
        /// Paired; a card of a kind, fields, shapes and an answer this phone has never heard of, at the foot of Alpha's conversation.
        case inventedCard
        /// Paired; one card of each kind a bot can bring up, one after the other (`-kind N`: that one alone).
        case cardKinds
        /// Paired, with something in every tab: files, agents, routines, memory, a screen.
        case everything
        /// Paired; a change another bot wanted, at the foot of Alpha's conversation, and a plugin's OK card it wanted (no bot's, MOSS Code's).
        case wantedBy
        /// An agent proposed a connector from its session.
        case proposal
        /// Paired; a card with nine files and a long reason waits: both cut, its buttons wait until both are opened.
        case manyPaths
        /// Paired; a card with 38 paths (one cut list) at the foot of Alpha's conversation.
        case longCardChat
        /// Paired; a card taller than the screen at the foot of Alpha's conversation.
        case tallCardChat
        /// Paired; a card with 120 paths (one cut list) at the foot of Alpha's conversation: opening it cannot show the rest at once.
        case hugeCardChat
        /// This phone has already made the day's 5 bots: the next `createBot` is refused.
        case botLimit
        /// Paired; Alpha asks a question with four options, and a few seconds after it is first read a question with two
        /// takes its place (the switch a person may be tapping through).
        case questionSwitch
        /// Paired; two plugin OKs wait: three checkboxes (one unticked), and twelve (cut at eight).
        case pluginOK
        /// Paired; Alpha has a tab open on the computer that the phone may watch (the Browser button).
        case browserTab
        /// Paired; Alpha's conversation (and MOSS Code's session c2) holds replies with interface: the desktop
        /// gallery's table and chart, form, calculator and a block that can't be drawn, and last a choice to press.
        case visualReply
        /// Paired; the trip card in the replies of Alpha (coral), Wren (sky) and Ember (violet), a chart in Wren's colours, a text
        /// card in Alpha's, and a chart the coding session c2's agent coloured itself.
        case cardColours
        /// Paired; Alpha's conversation holds four notes about commands that waited for the person: allowed, finished (exit 0 and 2) and declined.
        case approvals
        /// Paired; the person's own long messages from edge to edge, so one lies under the bot's name wherever the chat stands.
        case longSaid
        /// Paired; every warning a bot's chat can hold, one of each kind, at the foot of Alpha's conversation.
        case warnings
        /// Paired; Alpha's and the coding session c2's conversations hold a Queued message, a Not delivered one and a Not run one.
        case delivery
        /// Paired; the computer shares its two displays (Settings, Screen): still pictures, the pointer and its shape.
        case screenShare
        /// Paired; Ember and the coding session c2 use the computer (`-use waiting|browser|held|other`: the card's other states).
        case computer
        /// Paired; the engine has three notices for the person (one with where names, one said 3 times, one with "and 2 more").
        case notices
        /// Paired; MOSS Code's tab bar: four sessions running (two with an icon of their own).
        case tabBar
        /// Paired; the coding session c2 runs 6.3 Astra (six effort levels) at High, on the "ask before risky actions" level.
        case composerControls
        /// Paired; the coding session c2 runs Claude Opus 5.6 at Medium and offers the models of today, in the engine's own order.
        case newModels
        /// Paired; the one card waiting is for removing an environment that is off.
        case deviceAway
        /// Paired; two bots and three sessions whose names are longer than their rows (the names fade out at their ends).
        case projects
        /// Paired; the coding session c1 has two side chats, one with a question for the person.
        case sideChats
        /// Paired; the coding session c1 went on while the person was away: two answers came since they saw it. At work still, or done.
        case newReplies, newRepliesDone
        /// Paired; the coding session c1 has questions that are over: one choice, several with own words, one of two skipped, skipped, a long answer.
        case codeQuestionsOver
        /// A coding session that plans: its finished plan waits, an earlier one is over.
        case codePlan
        /// The coding session c1 ended its turn with a card: where things stand, a question and its answers (the second in Japanese, four of them).
        case closingCard, closingCardJa
        /// Paired; two chats among the sessions, one still without a title.
        case chats
        /// The same, the first chat with two versions.
        case chatVersions
        /// Paired; sessions whose answers stand in an environment's log, so that a new session can go on from them: c2 with a branch of its own, c3 with
        /// none, c4 with no answer yet, c5's agent can't, c6's only from its last answer.
        case branches
        /// Paired; a session waits with a card, and answers keep coming in above it. Its environment is away. It can be answered only there.
        case heldCard, cardAway, answerThere
        /// Paired; the coding session c1 works, and two messages wait for its turn's end.
        case messageBox
        case longNames
        /// Paired; MOSS Code's tab bar the person made his own, seven long, and sixty more sessions on three computers.
        case tabBarMany
        /// Paired; a running coding session (c1) with its reasoning rows: titled and done, done with no title, hidden, and
        /// one still thinking.
        case thinking
        /// Paired; a running coding session (c1) with its quiet lines: a compaction, the model out of reach, background tasks that ended, and the request
        /// that is tried again.
        case quietLines
        /// Paired with two separate hosts (Studio active, Workstation inactive), each with its own bots, sessions,
        /// environments, settings, notices and cards.
        case multiHost
        /// As `multiHost`, and a third host, Laptop, that can't be reached now (the host rail's three hosts).
        case threeHosts
        /// As `multiHost`, the two by one pairing with either: the person's devices are one group.
        case joinedHosts
    }

    private struct HostRecord {
        var id: String
        var paired: PairedComputer
        var bots: [Bot]
        var summaries: [BotSummary]
        var conversations: [String: [ChatMessage]]
        var sessions: [SessionRow]
        var cards: [Card]
        var notices: [EngineNotice]
        var settingsEnvironments: [SettingsComputerList]
        var settingsChoicesByList: [String: [SettingChoice]]
        var olderSettings: Bool
        var connection: ConnectionState
        var statusLines: [String: String]
        var delivered: [String: Card]
        var answeredElsewhereIDs: Set<String>
        var efforts: [String: String]
        var models: [String: String]
        var recent: RecentStart
    }

    public struct Failure: Error, LocalizedError, Equatable, Sendable { public var message: String; public init(_ m: String) { message = m }; public var errorDescription: String? { message } }

    private var hostOrder: [String] = []
    private var hostRecords: [String: HostRecord] = [:]
    private var activeHostID: String?
    private var nextHostSeq = 2
    private var sharedPhone: Bool
    private var paired: PairedComputer?
    private var archivedBots: [String: (Bot, BotSummary?)] = [:]
    private var botList: [Bot]
    private var summaryList: [BotSummary]
    private var conversations: [String: [ChatMessage]] = [:]      // by session id
    private var sessionList: [SessionRow]
    private var optionsBySession: [String: SessionOptions] = [:]
    private var cardList: [Card]
    private var noticeList: [EngineNotice] = []
    private var settingsEnvironments: [SettingsComputerList] = SampleData.withLocalModel(SampleData.settingsEnvironments)
    private var settingsChoicesByList: [String: [SettingChoice]] = ["models": SampleData.settingsModelChoices]
    private var olderSettings = false
    private var nextSettingsRefusal: String?
    private var refuseSettingsList = false
    private var refusedRead = false
    private var beforeSetting: (@Sendable () async -> Void)?
    func beforeNextSetting(_ act: @escaping @Sendable () async -> Void) { beforeSetting = act }
    private var statusLines: [String: String] = [:]               // by session id
    private var continuations: [UUID: AsyncStream<EngineEvent>.Continuation] = [:]
    private var clock: @Sendable () -> Int64
    private var privatePrompts: [PrivatePrompt] = []
    private var scenario: Scenario
    private var connection: ConnectionState = .connected
    private var otherAppInstalled = true
    private var answeredElsewhereIDs: Set<String> = []
    private let acceptedCodePrefix = "moss-pair:"

    /// Everything the client was asked to do, in order: tests read it.
    public private(set) var sent: [(session: String, text: String, clientMessageId: String)] = []
    /// The pictures each of them took along.
    public private(set) var sentPictures: [[String]] = []
    public private(set) var stopped: [String] = []
    public private(set) var answered: [(card: String, option: String)] = []
    public private(set) var markedRead: [String] = []
    /// What the client was asked to do to the engine's notices: `("seen", id)` or `("dismiss", id)`, a nil id meaning all.
    public private(set) var noticeCalls: [(call: String, id: String?)] = []
    /// Settings calls made against this fake: tests read them.
    private var takesKeys = true
    public private(set) var settingsSetCalls: [(computer: String, id: String, value: SettingValue, confirmed: Bool)] = []
    /// The lists that aren't all there is.
    private var openLists: Set<String> = []
    public private(set) var settingsChoicesCalls: [(computer: String, list: String)] = []
    /// Settings' own pages: each host's state, the calls made (never a typed value) and how many typed values were taken.
    private var hostStates: [String: FakeHostSettings] = [:]
    private var hostCards: [String: (method: String, params: String)] = [:]
    private var hostPagesOffered = true
    public private(set) var hostCalls: [(method: String, params: String)] = []
    public private(set) var typedValuesTaken = 0
    /// The character one bot has, and whose it is; nil: this environment is from before characters.
    private var character: SampleCharacter?
    private var characterOf = ""
    func setCharacter(_ c: SampleCharacter?, of bot: String, portrait: String?) {
        let had = characterOf
        character = c; characterOf = bot
        if let i = botList.firstIndex(where: { $0.id == bot }) { botList[i].portrait = portrait }
        for id in Set([had, bot]) where !id.isEmpty { emit(.botRecordChanged(bot: id)) }
    }
    /// When set, the next call that can fail throws it, once.
    public private(set) var failNext: Failure?
    private var editRefusal: EnvironmentRefused?
    func refuseNextEdit(_ words: String) { editRefusal = EnvironmentRefused(words: words) }
    /// `-refusesOnce`: what is pressed is refused the first time, in these words, and done the second.
    static let refusesOnce = ProcessInfo.processInfo.arguments.contains("-refusesOnce")
    private var refusedOnce: Set<String> = []
    private func once(_ words: String) throws {
        if Self.refusesOnce, refusedOnce.insert(words).inserted { throw EnvironmentRefused(words: words) }
    }
    /// `-readsRefused`: these lists, and a search of each words, aren't read the first time.
    private var readsRefused: Set<String> = []
    private func readsOnce(_ what: String) -> Bool { ProcessInfo.processInfo.arguments.contains("-readsRefused") && readsRefused.insert(what).inserted }
    /// (Who is signed in, and `-pagesRefused` the environment's own pages, are asked for twice as Settings opens: busy for their first ten seconds.)
    private var firstAsked: [String: Date] = [:]
    private func busy(_ what: String, _ argument: String) -> Bool {
        guard ProcessInfo.processInfo.arguments.contains(argument) else { return false }
        let first = firstAsked[what] ?? Date()
        firstAsked[what] = first
        return Date().timeIntervalSince(first) < 10
    }
    private static let hostRefusals = ["main.set": "Laptop runs an older MOSS.", "device.revoke": "Its bots are still moving.", "device.leave": "Nobody could be asked.",
        "bot.remove": "Alpha is in the middle of a turn.", "account.signOut": "A backup is running.", "account.signIn": "No browser opens there.",
        "secret.remove": "The keychain is locked.", "plugin.pin": "An update of it is running.", "session.connectorSignIn": "No browser opens there."]
    public func setFail(_ f: Failure?) { failNext = f }

    public func voiceReady() async throws -> Bool {
        ProcessInfo.processInfo.arguments.contains("-botVoiceSheet") || ProcessInfo.processInfo.arguments.contains("-botVoiceReady") || ProcessInfo.processInfo.arguments.contains("-everyPlace")
    }

    public func startVoice(_ session: String) async throws -> String {
        guard try await voiceReady(), botList.contains(where: { $0.mainSession == session }) else { throw SessionPanelUnavailable() }
        return session
    }

    public func readVoice(_ id: String) async throws -> VoiceAudio {
        try await Task.sleep(for: .seconds(2))
        return VoiceAudio()
    }

    private let waitForComputer: Bool
    public init(scenario: Scenario = .idle, sharedPhone: Bool = false, waitForComputer: Bool = false, previewGlow: Bool = false, everyLook: Bool = false, replyPage: String? = nil, clock: @escaping @Sendable () -> Int64 = { SampleData.now }) {
        self.clock = clock
        self.sharedPhone = sharedPhone
        self.scenario = scenario
        self.waitForComputer = waitForComputer
        botList = SampleData.bots
        summaryList = SampleData.summaries
        sessionList = SampleData.sessions
        cardList = SampleData.cards
        for bot in SampleData.bots { conversations[bot.mainSession] = SampleData.conversation(for: bot.id) }
        conversations["s_alpha"] = SampleData.conversation(for: "alpha")
        for s in SampleData.sessions { conversations[s.id] = SampleData.sessionMessages(for: s.id) }
        if everyLook { settingsEnvironments[0].entries += SampleData.looks(like: settingsEnvironments[0].entries) }
        if previewGlow, let i = settingsEnvironments[0].entries.firstIndex(where: { $0.id == "bot:alpha.material" }) {
            settingsEnvironments[0].entries[i].value = .text("glow")
            botList[0].face?.material = "glow"
        }
        #if DEBUG
        // For pictures: what the engine has to say, beside whatever the scenario holds.
        if ProcessInfo.processInfo.arguments.contains("-withNotices") { noticeList = SampleData.notices }
        // A bot with a character, in the chat the run opens.
        if let c = SampleCharacter.fromProcess {
            let bot = UserDefaults.standard.string(forKey: "open") ?? "alpha", i = botList.firstIndex { $0.id == bot } ?? 0
            character = c; characterOf = botList[i].id
            botList[i].portrait = SampleCharacter.portrait
        }
        // And a coding session (c3) that wrote to other agents.
        if ProcessInfo.processInfo.arguments.contains("-sentMessages") { conversations["c3"] = SampleData.sentMessages }
        #endif
        switch scenario {
        case .paleRail:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            if let i = botList.firstIndex(where: { $0.id == "juniper" }) {
                botList[i].face = BotFaceSpec(shape: "tile", color: "ink", eyes: "round", seed: 70)
            }
        case .seenSpacing, .seenLater:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            let rows = [
                ChatMessage(id: "seen1", role: .user, text: "Save the outline", at: SampleData.now - 6000, delivery: .taken),
                ChatMessage(id: "seen2", role: .user, text: "Keep both drafts", at: SampleData.now - 5000, device: "Laptop", delivery: .taken),
                ChatMessage(id: "seen3", role: .bot, text: "Done.", at: SampleData.now - 4000),
                ChatMessage(id: "seen4", role: .bot, text: "I put the drafts in the working folder so you can compare them before the meeting.", at: SampleData.now - 3000),
                ChatMessage(id: "seen5", role: .user, text: "Can you also save a copy of the shorter introduction alongside the original?", at: SampleData.now - 2000, delivery: .taken),
                ChatMessage(id: "seen6", role: .bot, text: "Both introductions are in the folder.", at: SampleData.now - 1000)
            ]
            conversations["s_alpha"] = rows
            if scenario == .seenLater {
                conversations["s_alpha"]?.removeLast()
                conversations["s_alpha"]?[4].delivery = nil
                statusLines["s_alpha"] = "Alpha is thinking"
            }
            conversations["c1"] = rows.map { row in
                var copy = row
                if copy.role == .bot { copy.role = .agent }
                return copy
            }
        case .asking:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            self.clock = Self.wall
            let now = Self.wall(), talk: [(MessageRole, String)] = [(.user, "What can I cook with eggs and rice?"), (.bot, "Egg fried rice. Ten minutes, one pan.\n\nCold rice from yesterday works even better than fresh."),
                                                                   (.user, "No need, I have everything"), (.bot, "Perfect. Do you want something green in it?"), (.user, "Yes, and keep the week's papers in order")]
            for bot in ["luna", "juniper", "ember"] {
                conversations["s_" + bot] = talk.enumerated().map { i, t in ChatMessage(id: "asking-\(i)", role: t.0, text: t.1, at: now - Int64(60 - i * 10) * 1000, delivery: t.0 == .user ? .taken : nil) }
                if let q = SampleData.questions["s_" + bot], UserDefaults.standard.string(forKey: "asked") != "end" { conversations["s_" + bot]!.append(Self.asked(q, .open, at: now - 5_000)) }
            }
            statusLines["s_ember"] = "Ember is thinking"
            if let i = botList.firstIndex(where: { $0.id == "ember" }) { botList[i].state = .thinking }
        case .bottomEdge:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            conversations["s_alpha"] = SampleData.bottomEdgeConversation(role: .bot)
            conversations["c2"] = SampleData.bottomEdgeConversation(role: .agent)
        case .headerFade:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            conversations["s_alpha"] = [
                ChatMessage(id: "header", role: .user, text: String(repeating: "A line of text.\n", count: 60), at: SampleData.now)
            ]
        case .replyFiles:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            conversations["s_alpha"] = [
                ChatMessage(id: "s_alpha#1", role: .bot, text: "", at: SampleData.now - 2000,
                            files: [ChatReplyFile(n: 0, name: "Notes.txt", picture: false, state: "ok")]),
                ChatMessage(id: "s_alpha#2", role: .bot, text: "", at: SampleData.now - 1000,
                            files: [ChatReplyFile(n: 0, name: "Sketch.png", picture: true, state: "too_large")])
            ]
        case .keptFiles:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            conversations["s_alpha"] = ProcessInfo.processInfo.arguments.contains("-chatPhotos") ? SampleData.photoConversation : SampleData.keptConversation
            if ProcessInfo.processInfo.arguments.contains("-phoneMedia") {
                let lake = ChatReplyFile(n: 1, name: "Sunrise.gif", picture: true, state: "ok", size: Int64(SampleData.lake.count),
                                         preview: SampleData.lakePreview.base64EncodedString())
                let second = ChatReplyFile(n: 2, name: "Hills.jpg", picture: true, state: "ok", preview: SampleData.picture(0.45))
                conversations["s_alpha"] = [
                    ChatMessage(id: "s_alpha#1", role: .bot, text: "Sunrise at the lake", at: SampleData.now - 2000, files: [lake]),
                    ChatMessage(id: "s_alpha#2", role: .bot, text: "Both views", at: SampleData.now - 1000, files: [lake, second])
                ]
                replyFileBytes["s_alpha#1#1"] = SampleData.lake
                replyFileBytes["s_alpha#2#1"] = SampleData.lake
                libraryItems = [
                    LibraryItem(id: "lake", name: lake.name, kind: "picture", at: SampleData.now, size: lake.size, on: "Studio"),
                    LibraryItem(id: "audio", name: "Field recording.wav", kind: "sound", at: SampleData.now, on: "Studio"),
                    LibraryItem(id: "movie", name: "Harbour.mp4", kind: "video", at: SampleData.now, on: "Studio")
                ]
                libraryBytes["lake"] = SampleData.lake
                libraryBytes["audio"] = SampleData.silence
            }
        case .fileStates:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            conversations["s_alpha"] = SampleData.fileStatesConversation
            keptStates = Dictionary(uniqueKeysWithValues: SampleData.fileStates.map { ($0.id, $0) })
            #if DEBUG
            Task { @MainActor in Fetches.shared.pose(SampleData.filesComing, here: [SampleData.fileStates[1].id]) }
            #endif
        case .readme, .readmeCard:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = scenario == .readmeCard ? [SampleData.readmeCard] : []
            conversations["s_juniper"] = SampleData.readmeChat
            if let i = botList.firstIndex(where: { $0.id == "juniper" }) { botList[i].name = SampleData.readmeName; botList[i].face = SampleData.readmeFace }
            answeredQuestions.insert(SampleData.twoQuestions.callId)
            conversations["c2"] = SampleData.readmeSession
            keptStates[SampleData.readmeFile] = KeptFile(id: SampleData.readmeFile, state: .ready, on: "Studio", size: 1_240_000)
            libraryItems = SampleData.readmeLibrary
            if let i = sessionList.firstIndex(where: { $0.id == "c2" }) {
                sessionList[i].title = "Faster orders page"
                sessionList[i].root = "home/Studio/code/shop"
                sessionList[i].needsYou = nil
            }
        case .work:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            libraryBytes["o.c3.Test report.html"] = Data("<h1>Folder picker</h1><p>12 passed. 0 failed.</p>".utf8)
            if let i = sessionList.firstIndex(where: { $0.id == "c3" }) {
                sessionList[i].title = "Check the folder picker"
                sessionList[i].backend = "moss-code"
            }
            for id in ["c1", "c2"] {
                if let index = sessionList.firstIndex(where: { $0.id == id }) {
                    sessionList[index].status = .idle
                    sessionList[index].title = "Check the shopping list"
                }
                var suggestion = ChatMessage(id: id + "#2", role: .note, text: "", at: SampleData.ago(8))
                suggestion.proposal = WorkProposal(id: "addition", state: "open", title: "Test the list offline",
                    task: "Check that items added on the train are still there when the connection returns.",
                    root: "home/Studio/shop", session: nil, worktree: id == "c1", conversation: id == "c1")
                conversations[id] = [
                    ChatMessage(id: id + "#1", role: .agent, text: "I can check offline changes in a separate session.", at: SampleData.ago(12)),
                    suggestion,
                ]
            }
            var call = ChatMessage(id: "c3#2", role: .note, text: "", at: SampleData.ago(60))
            call.step = WorkStep(call: "watch", name: "Bash", mark: .longLabel)
            var result = ChatMessage(id: "c3#3", role: .note, text: "", at: SampleData.ago(55))
            result.step = WorkStep(call: "watch", name: nil, failed: false)
            conversations["c3"] = [
                ChatMessage(id: "c3#1", role: .user, text: "Run the folder picker tests and keep watching for changes.", at: SampleData.ago(75)),
                call, result,
                ChatMessage(id: "c3#4", role: .agent, text: "All 12 tests passed. I’ll run them again when a file changes.", at: SampleData.ago(12)),
            ]
            if ProcessInfo.processInfo.arguments.contains("-agentGroup"), let index = sessionList.firstIndex(where: { $0.id == "c3" }) {
                sessionList[index].many = AgentGroup(call: "split", running: 1, finished: 2, tokens: 840)
                let answer = "The folder picker now remembers the last folder."
                var split = ChatMessage(id: "c3#3", role: .note, text: "", at: SampleData.ago(50))
                split.step = WorkStep(call: "split", name: "Workflow")
                conversations["c3"] = [
                    ChatMessage(id: "c3#1", role: .user, text: "Check the folder picker on each platform.", at: SampleData.ago(75)),
                    ChatMessage(id: "c3#2", role: .agent, text: answer, at: SampleData.ago(60)), split,
                ]
                if ProcessInfo.processInfo.arguments.contains("-agentHistory") {
                    // Leave more than a full screen to scroll even on an iPad where each case fits on one line.
                    let cases = (1...96).map { "• Restore folder \($0) after restarting." }.joined(separator: "\n")
                    conversations["c3"]?.insert(ChatMessage(id: "c3#0", role: .user, text: "Check these cases before the next build:\n" + cases, at: SampleData.ago(120)), at: 0)
                }
                pinnedAnswers = [.init(seq: 2, text: answer)]
                sectionOrder = "pins,agents,environment,connectors,outputs,changes,tasks"
                jobs = [
                    .init(id: "picker", kind: "agent", title: "Check the folder picker", state: "running", startedAt: SampleData.ago(50), canStop: false, many: .init(running: 1, finished: 2)),
                    .init(id: "keyboard", kind: "agent", title: "Check keyboard navigation", state: "running", startedAt: SampleData.ago(44), canStop: false, note: "Testing the arrow keys", of: "picker"),
                    .init(id: "recent", kind: "agent", title: "Restore the last folder", state: "done", startedAt: SampleData.ago(42), endedAt: SampleData.ago(20), canStop: false, of: "picker"),
                    .init(id: "empty", kind: "agent", title: "Open an empty folder", state: "failed", startedAt: SampleData.ago(40), endedAt: SampleData.ago(15), canStop: false, of: "picker"),
                ]
            }
        case .codeLayout:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            conversations["c1"] = SampleData.codeReview
            conversations["c3"] = SampleData.codeWords
            efforts["c1"] = "medium"
            if let i = sessionList.firstIndex(where: { $0.id == "c1" }) {
                sessionList[i].title = "Check the changes to the folder picker and session list"
                // Exercise Speed with an existing offered variant and its base.
                let backend = "moss-code"
                if let base = SampleData.options(for: backend).models.compactMap({ $0.variantOf?.model }).first {
                    sessionList[i].backend = backend
                    sessionList[i].model = base
                }
                sessionList[i].status = .idle
            }
            if let i = sessionList.firstIndex(where: { $0.id == "c5" }) {
                sessionList[i].computer = "Notebook"
                sessionList[i].status = .prompting
            }
        case .privateEntry:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            privatePrompts = [PrivatePrompt(request: "dc17303e-9097-4657-b9b5-e428853bf249", bot: "alpha",
                                            name: "Weather service key", purpose: "Alpha needs your weather key to add the forecast to your morning summary.", replacing: false)]
            conversations["s_alpha"] = [.receipt(id: "calendar", name: "CALENDAR_KEY", at: SampleData.ago(100)), ChatMessage(id: "weather", role: .user, text: "Add the forecast to my morning summary.", at: SampleData.ago(90))]
        case .quiet:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            if replyPage == "look-refused" { nextSettingsRefusal = "That colour is unavailable." }
            if replyPage == "look-list" { refuseSettingsList = true }
            if let replyPage, let sample = BasicReplySamples.messages(replyPage) { conversations["s_alpha"] = sample }
            if let replyPage, replyPage.hasPrefix("code-table-") {
                // The Mac's release notes in pictures-probe.ts, or the long and wide bot samples.
                let page = String(replyPage.dropFirst("code-table-".count))
                let source = BasicReplySamples.messages("basic-table-" + page)?.last?.text ?? """
                    How long the pages take now:

                    | Page | Before | Now |
                    | --- | --- | --- |
                    | Orders | 2.4 s | 0.6 s |
                    | Cart | 0.9 s | 0.5 s |
                    | Checkout | 1.1 s | 1.0 s |
                    """
                var message = ChatMessage(id: "c1#1", role: .agent, text: source, at: SampleData.ago(15))
                message.coming = page == "writing"
                conversations["c1"] = [message]
            }
            if let replyPage, let answer = BasicReplySamples.codeAnswer(replyPage) { conversations["c2"] = answer }
            if replyPage == "connector-page" { conversations["s_alpha"] = ConnectorPageSample.chat; conversations["c2"] = ConnectorPageSample.session }
            if replyPage == "connector-page-gone" { conversations["s_alpha"] = ConnectorPageSample.gone }
            if replyPage == "provider-words" || replyPage == "provider-words-long" {
                let long = replyPage == "provider-words-long"
                let text = long ? "Your account with Anthropic has no credit left or has reached its spending limit. Add credit there, or choose another model. Anthropic said: Your organization has reached its monthly spending limit for this workspace. The account owner can review the billing settings, increase the budget or add credit before the next billing period begins. No funds were taken for this last call."
                    : "MOSS couldn't send this chat in a format the provider accepts. Nothing was lost. Shortening the chat summarizes earlier messages so you can continue."
                var failure = ChatMessage.turnError(id: "s_alpha#4", text: text, at: SampleData.ago(10))
                if !long { failure.failureDetails = "messages.84.content.0.tool_result: all content must be type `text` if `is_error` is true." }
                failure.failureCode = long ? "billing" : "malformed_request"
                failure.shortenChat = !long
                conversations["s_alpha"] = [
                    ChatMessage(id: "s_alpha#1", role: .user, text: "Check the receipts for April.", at: SampleData.ago(90)),
                    ChatMessage(id: "s_alpha#2", role: .bot, text: "I found six receipts in the April folder.", at: SampleData.ago(80)),
                    ChatMessage(id: "s_alpha#3", role: .user, text: "Which ones are still missing?", at: SampleData.ago(20)),
                    failure,
                ]
            }
            if let replyPage, replyPage.hasPrefix("widgets-") {
                let key = String(replyPage.dropFirst("widgets-".count))
                if let example = CodeReplySamples.pages[key] {
                    let files = key == "gallery" ? CodeReplySamples.artwork : []
                    conversations["c2"] = [
                        ChatMessage(id: "question", role: .user, text: example.question, at: SampleData.ago(90)),
                        ChatMessage(id: "reply", role: .agent, text: SampleData.fenced(example.program), at: SampleData.ago(60), files: files),
                    ]
                }
            }
            if let replyPage, replyPage.hasPrefix("catalogue-") {
                let key = String(replyPage.dropFirst("catalogue-".count))
                let questions = ["report": "Can you put together a weekend by the coast?", "charts": "How does the weather look this weekend?",
                                 "choices": "What can I change about the booking?", "fields": "What details do you need for the hotel?"]
                if let program = ReplyGallery.programs[key], let question = questions[key] {
                    for session in ["s_alpha", "c2"] {
                        conversations[session] = [
                            ChatMessage(id: "question", role: .user, text: question, at: SampleData.ago(90)),
                            ChatMessage(id: "reply", role: session == "c2" ? .agent : .bot, text: SampleData.fenced(program), at: SampleData.ago(60)),
                        ]
                    }
                }
            }
        case .idle: paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
        case .longTurn:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            statusLines["s_alpha"] = "Alpha is thinking"
            let now = Self.wall()
            logs["s_alpha"] = (0..<130).map { ChatMessage(id: "s_alpha#\($0)", role: $0 % 2 == 0 ? .user : .bot, text: "Message \($0).", at: now - Int64(4_000 - $0) * 1000) } + Self.calls(300)
        case .botSteps, .botStepsLong, .botStepStands:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            let talk: [(MessageRole, String)] = [(.user, "What can I cook with eggs and rice?"), (.bot, "Egg fried rice. Ten minutes, one pan.\n\nCold rice from yesterday works even better than fresh.\n\nWant me to turn it into a shopping list?"),
                                                 (.user, "No need, I have everything"), (.bot, "Perfect. Do you want something green in it?")]
            let count = scenario == .botStepsLong ? max(4, UserDefaults.standard.object(forKey: "messages") == nil ? 240 : UserDefaults.standard.integer(forKey: "messages")) : talk.count, now = Self.wall()
            conversations["s_alpha"] = (0..<count).map { i in
                // `-numbered YES`: each says which one it is, some bring a table, and nothing comes after them: they are read.
                let named = UserDefaults.standard.bool(forKey: "numbered") ? "Message \(i). " : "", table = named.isEmpty || i % 12 != 3 ? "" : "\n\n| Place | Price |\n|---|---|\n| Casa Azul | 90 |\n| The Mill | 75 |"
                return ChatMessage(id: "talk-\(i)", role: talk[i % 4].0, text: named + talk[i % 4].1 + table, at: now - Int64(50 + (count - i) * 10) * 1000)
            }
            // The same as a coding session.
            if scenario == .botStepsLong { conversations["c1"] = conversations["s_alpha"]?.map { m in var m = m; if m.role == .bot { m.role = .agent }; return m } }
            self.clock = Self.wall
            replyFileBytes = SampleData.foundBytes
            sessionList += SampleData.botAgents
            for bot in ["luna", "juniper", "tansy"] {
                conversations["s_" + bot] = (SampleData.found(for: bot) + SampleData.conversation(for: bot)).sorted { $0.at < $1.at }
            }
        case .toolActivity:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            conversations["s_alpha"] = [ChatMessage(id: "tool-web", role: .user, text: "Check when the library opens on Saturday.", at: SampleData.ago(40))]
            conversations["c1"] = [ChatMessage(id: "tool-read", role: .user, text: "Find the settings view and check its tests.", at: SampleData.ago(40))]
            statusLines["s_alpha"] = "Using the browser"
            statusLines["c1"] = "Reading a file"
        case .codeNested:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            sessionList += SampleData.nestedSessions
        case .midTurn:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            statusLines["s_alpha"] = "Alpha is working"
            statusLines["c1"] = "Working"
            if let i = botList.firstIndex(where: { $0.id == "alpha" }) { botList[i].state = .thinking }
        case .unpaired: paired = nil
        case .unreachable:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName, lastSeen: SampleData.now - 2 * 3600 * 1000)
            connection = .unreachable(since: SampleData.now - 2 * 3600 * 1000)
        case .empty:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName, lastSeen: SampleData.now - 30_000)
            botList = []; summaryList = []; sessionList = []; cardList = []
        case .loading, .settingsWait, .settingsOff: paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
        case .cardStates:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            // The first card ran out of time; the third one is answered on another device.
            if let i = cardList.firstIndex(where: { $0.id == "card_0a1b2c3d" }) { cardList[i].expiresAt = SampleData.now - 60_000 }
            answeredElsewhereIDs = ["card_55aa66bb"]
        case .botLimit:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            botsMadeToday = Self.botsPerDay
        case .sendFails:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            // A waiting card has the message box's place: here there is something to send.
            cardList = []
        case .providerConsent:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = [SampleData.providerConsentCard]
        case .looseCard:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = [SampleData.looseCard]
        case .noInternet:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = [SampleData.noInternetCard]
        case .modelRefused:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = [SampleData.modelRefusedCard]
        case .pictureCard:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = [SampleData.pictureCard]
        case .startAgentOld:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = [SampleData.startAgentOldCard]
        case .startAgent:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = [SampleData.startAgentCard]
        case .startAgentModel:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = [SampleData.startAgentModelCard]
        case .connectThere:
            let i = settingsEnvironments.firstIndex { $0.computer == "Laptop" }!
            settingsEnvironments[i].online = true
            settingsEnvironments[i].entries += FakeHostSettings.setUpFields(token: false, at: settingsEnvironments[i].asOf ?? 0)
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = [SampleData.setUpThereCard]
        case .claudeOnGoogle:
            settingsEnvironments[0].entries += FakeHostSettings.claudeOnGoogleFields(at: settingsEnvironments[0].asOf ?? 0)
            settingsChoicesByList["models"] = FakeHostSettings.claudeOnGoogleModels + SampleData.settingsModelChoices
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
        case .connectToken, .connectTokenKept:
            settingsEnvironments[0].entries += FakeHostSettings.setUpFields(token: scenario == .connectTokenKept, at: settingsEnvironments[0].asOf ?? 0)
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = [SampleData.setUpTokenCard]
        case .connect, .connectHistory, .connectService, .connectSetUp, .connectSetUpCanva, .connectAll:
            cardList = scenario == .connectAll ? SampleData.connectCards : [SampleData.connectCards[scenario == .connect ? 0 : scenario == .connectHistory ? 1 : scenario == .connectService ? 2 : scenario == .connectSetUp ? 3 : 4]]
        case .appAccess, .appAccessAll:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = scenario == .appAccess ? [SampleData.accessCards[0]] : SampleData.accessCards
        case .unlockScreen, .unlockKept, .unlockWrong:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            var card = SampleData.unlockCard
            if scenario == .unlockWrong { card.fields["reason"] = .text("The password kept on Delta is no longer right. Nothing was typed. Enter it again.") }
            cardList = [card]
            unlockable[SampleData.unlockCard.id] = scenario != .unlockKept ? SampleData.unlockAbout : UnlockAbout(computer: "Delta", field: true, kept: true, ask: SampleData.unlockAbout.ask, key: SampleData.unlockAbout.key)
        case .macosAsks, .macosStays:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = [scenario == .macosAsks ? SampleData.questionCard : SampleData.questionStaysCard]
        case .browserAsks, .browserRefused, .browserPermissions:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = [SampleData.browserCards[scenario == .browserAsks ? 0 : scenario == .browserRefused ? 1 : 2]]
        case .everything:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            sessionList += SampleData.botAgents
            for bot in ["luna", "juniper", "tansy", "wren", "ember", "fig", "pip"] {
                conversations["s_" + bot] = (SampleData.found(for: bot) + SampleData.more(for: bot) + (conversations["s_" + bot] ?? SampleData.conversation(for: bot))).sorted { $0.at < $1.at }
            }
            replyFileBytes = SampleData.foundBytes
            for bot in ["juniper", "tansy", "wren", "ember", "fig", "pip"] {
                for message in SampleData.more(for: bot) { for file in message.files { replyFileBytes["\(message.id)#\(file.n)"] = file.preview.flatMap { Data(base64Encoded: $0) } ?? Data(message.text.utf8) } }
            }
            libraryItems = []
            for bot in botList {
                for message in SampleData.found(for: bot.id) + SampleData.more(for: bot.id) where message.role != .user {
                    for file in message.files {
                        let id = "s." + message.id.replacingOccurrences(of: "#", with: ".") + ".\(file.n)"
                        libraryItems.append(LibraryItem(id: id, name: file.name, kind: SampleData.libraryKind(file), at: message.at, size: file.size, on: SampleData.computerName, of: bot.name, bot: bot.id))
                        libraryBytes[id] = replyFileBytes["\(message.id)#\(file.n)"]
                    }
                }
            }
            libraryItems.sort { $0.at > $1.at }
        case .cardKinds:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            let one = UserDefaults.standard.object(forKey: "kind") == nil ? nil : UserDefaults.standard.integer(forKey: "kind")
            // `-kindColour`: the bot in another of its colours.
            if let colour = UserDefaults.standard.string(forKey: "kindColour"), let i = botList.firstIndex(where: { $0.id == "alpha" }) { botList[i].face?.color = colour }
            cardList = SampleData.cardKinds.enumerated().filter { one == nil || $0.offset == one }.map(\.element)
        case .inventedCard:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = [SampleData.inventedCard]
        case .proposal:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = SampleData.proposalCards
        case .wantedBy:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = SampleData.wantedCards
        case .deviceAway:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = [SampleData.awayCard]
        case .manyPaths:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = [SampleData.manyPathsCard]
        case .longCardChat:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = [SampleData.longListCard]
        case .tallCardChat:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = [SampleData.tallCard]
        case .hugeCardChat:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = [SampleData.hugeListCard]
        case .questionSwitch:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
        case .pluginOK:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = [SampleData.pluginOKCard, SampleData.manyChildrenCard]
        case .browserTab:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
        case .visualReply:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            conversations["s_alpha"] = SampleData.visualConversation(role: .bot)
            conversations["c2"] = SampleData.visualConversation(role: .agent)
        case .cardColours:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            conversations["s_alpha"] = SampleData.cardColoursConversation(role: .bot, extra: ("x2", "Here is what changed:", SampleData.colourText))
            conversations["s_wren"] = SampleData.cardColoursConversation(role: .bot, extra: ("l2", "And the steps:", SampleData.colourLines))
            conversations["s_ember"] = SampleData.cardColoursConversation(role: .bot)
            conversations["c2"] = [
                ChatMessage(id: "l1", role: .user, text: "Chart the steps, in colours you pick.", at: SampleData.ago(900)),
                ChatMessage(id: "l2", role: .agent, text: "Here it is:\n\n\(SampleData.fenced(SampleData.colourPicked))", at: SampleData.ago(400)),
            ]
        case .longSaid:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            conversations["s_alpha"] = (1...30).map { ChatMessage(id: "l\($0)", role: .user, text: "Compare the early train with the late one: what each costs, how long I wait at the change, whether there is a quiet coach, and which leaves me time for lunch at the harbour before the boat goes at two.", at: SampleData.ago(Int64(1000 - $0 * 30))) }
        case .warnings:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            conversations["s_alpha"] = SampleData.warningConversation()
            noticeList = SampleData.warningNotices + [SampleData.keyedNotice]
        case .approvals:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            conversations["s_alpha"] = SampleData.approvalConversation()
        case .delivery:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            conversations["s_alpha"] = SampleData.deliveryConversation(role: .bot)
            conversations["c2"] = SampleData.deliveryConversation(role: .agent)
        case .screenShare:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
        case .computer:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            conversations["s_ember"] = SampleData.usesComputer(role: .bot); conversations["c2"] = SampleData.usesComputer(role: .agent)
            statusLines["s_ember"] = "Ember is using the computer"; statusLines["c2"] = "Using the computer"
            if let i = botList.firstIndex(where: { $0.id == "ember" }) { botList[i].state = .thinking }
            if let i = sessionList.firstIndex(where: { $0.id == "c2" }) { sessionList[i].needsYou = nil }
        case .notices:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            noticeList = SampleData.notices
        case .tabBar:
            // The cards stay: c2's approval card is what the bar's "needs you" mark refers to.
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            sessionList = SampleData.tabBarSessions
        case .composerControls:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            if let i = sessionList.firstIndex(where: { $0.id == "c2" }) { sessionList[i].model = "astra-6-3"; sessionList[i].needsYou = nil }
            efforts["c2"] = "high"
        case .newModels:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            if let i = sessionList.firstIndex(where: { $0.id == "c2" }) { sessionList[i].model = "anthropic/claude-opus-5-6"; sessionList[i].needsYou = nil }
            efforts["c2"] = "medium"
        case .projects:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            sessionList = SampleData.projectSessions
            cardList = cardList.filter { $0.session == "c2" }
            conversations["c5"] = [
                ChatMessage(id: "store-1", role: .user, text: "Check pairing and move the settings page to the new form.", at: SampleData.ago(940)),
                ChatMessage(id: "store-2", role: .agent, text: "The pairing fix is running through 50 checks. Settings is ready for your approval to remove the old form folder. The review is complete.", at: SampleData.ago(120))
            ]
            conversations["c3"] = [ChatMessage(id: "review", role: .agent, text: "Reviewed the new settings form.", at: SampleData.ago(180))]
        case .sideChats:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            sessionList = SampleData.sessions.map { var r = $0; r.needsYou = nil; return r } + SampleData.sideChats
            for chat in SampleData.sideChats { conversations[chat.id] = SampleData.sideChatMessages(for: chat.id) }
        case .heldCard, .cardAway, .answerThere:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            sessionList = SampleData.heldSessions(there: scenario != .heldCard)
            cardList = scenario == .answerThere ? [] : [SampleData.heldCard(away: scenario == .cardAway)]
            conversations["c1"] = SampleData.newReplies
            if scenario == .heldCard {
                Task { [weak self] in
                    for n in 1...12 {
                        try? await Task.sleep(for: .seconds(3))
                        await self?.hear("c1", ChatMessage(id: "c1#\(100 + n)", role: .agent, text: "Section \(n) is done, and its tests pass. It saves by itself now, so the old button has nothing left to do there.", at: SampleData.now))
                    }
                }
            }
        case .nested:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            sessionList = SampleData.nested
        case .chats:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            sessionList = SampleData.chats + SampleData.sessions.map { var r = $0; r.needsYou = nil; return r }
            conversations["chat1"] = SampleData.chatMessages
        case .chatVersions:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            sessionList = SampleData.chatVersions + SampleData.sessions.map { var r = $0; r.needsYou = nil; return r }
            conversations["chat1"] = SampleData.chatMore
            conversations["chat1b"] = SampleData.chatAnew
        case .branches:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            sessionList = SampleData.sessions.map { var r = $0; r.needsYou = nil; r.waiting = nil; return r }
            for id in ["c2", "c3", "c5", "c6"] {
                conversations[id] = SampleData.sessionMessages(for: "c2").enumerated().flatMap { i, m -> [ChatMessage] in
                    var m = m; m.id = "\(id)#\(i * 3 + 1)"
                    // Its turn begins behind the person's message, as an environment says it.
                    return m.role == .user ? [m, .quiet(.began, id: "\(id)#\(i * 3 + 2)", at: m.at)] : [m]
                }
            }
            conversations["c4"] = []
        case .codePlan:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            sessionList = SampleData.sessions.map { var r = $0; if r.id == "c1" { r.level = "plan:ask-risky" }; return r }
            conversations["c1"] = SampleData.codePlan
        case .closingCard, .closingCardJa:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            sessionList = SampleData.sessions.map { $0.id == "c1" ? SampleData.withClosing($0, japanese: scenario == .closingCardJa) : $0 }
            conversations["c1"] = SampleData.closingTurn(japanese: scenario == .closingCardJa)
        case .codeQuestionsOver:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            conversations["c1"] = SampleData.codeQuestionsOver
        case .newReplies, .newRepliesDone:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            sessionList = SampleData.sessions.map { row in
                var r = row
                r.needsYou = nil
                if r.id == "c1" { r.title = "Settings as forms"; r.seen = SampleData.newRepliesSeen; r.status = scenario == .newReplies ? .prompting : .idle }
                return r
            }
            conversations["c1"] = SampleData.newReplies
            if scenario == .newReplies { statusLines["c1"] = "Working" }
        case .messageBox:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            sessionList = SampleData.sessions.map { var r = $0; r.needsYou = nil; return r }
            statusLines["c1"] = "Running the tests"
            waiting["c1"] = SampleData.boxWaiting
        case .longNames:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            botList = SampleData.longNameBots + SampleData.bots
            summaryList = SampleData.longNameSummaries + SampleData.summaries
            sessionList = SampleData.longNameSessions + SampleData.sessions
            for b in SampleData.longNameBots { conversations[b.mainSession] = SampleData.conversation(for: b.id) }
            for s in SampleData.longNameSessions { conversations[s.id] = SampleData.sessionMessages(for: s.id) }
        case .tabBarMany:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            sessionList = SampleData.tabBarSessions + SampleData.manySessions(60)
            for r in sessionList where conversations[r.id] == nil { conversations[r.id] = SampleData.sessionMessages(for: r.id) }
        case .thinking:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            conversations["c1"] = SampleData.thinkingConversation()
            statusLines["c1"] = "Working"
        case .quietLines:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            cardList = []
            conversations["c1"] = SampleData.quietLines
            statusLines["c1"] = "Working"
            if let i = sessionList.firstIndex(where: { $0.id == "c1" }) { sessionList[i].title = "Check the orchard packing lists"; sessionList[i].needsYou = nil }
        case .multiHost, .threeHosts, .joinedHosts:
            paired = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
            noticeList = SampleData.notices
        }
        if paired != nil, scenario != .unreachable, scenario != .empty { paired?.lastSeen = SampleData.now - 20_000 }
        if let p = paired {
            activeHostID = p.id
            hostOrder = [p.id]
            hostRecords[p.id] = snapshotActive(id: p.id, paired: p)
            if scenario == .multiHost || scenario == .threeHosts || scenario == .joinedHosts {
                let ws = Self.makeSecondHostRecord(lastSeen: SampleData.now - 120_000)
                hostOrder.append(ws.id)
                hostRecords[ws.id] = ws
            }
            if scenario == .threeHosts {
                var lap = Self.makeCustomHostRecord(id: "laptop", name: "Laptop", at: SampleData.now, connection: .unreachable(since: SampleData.now - 3_600_000))
                lap.paired.lastSeen = SampleData.now - 3_600_000
                hostOrder.append(lap.id)
                hostRecords[lap.id] = lap
            }
        }
    }

    private static func makeSecondHostRecord(id: String = SampleData.secondHostID, lastSeen: Int64? = nil, connection: ConnectionState = .connected) -> HostRecord {
        var convs: [String: [ChatMessage]] = [:]
        for b in SampleData.secondHostBots { convs[b.mainSession] = SampleData.secondHostConversation(for: b.id) }
        for s in SampleData.secondHostSessions { convs[s.id] = [ChatMessage(id: "\(s.id)-1", role: .agent, text: "Ready on \(SampleData.secondHostName).", at: SampleData.ago(1800))] }
        return HostRecord(
            id: id,
            paired: PairedComputer(id: id, name: SampleData.secondHostName, deviceName: SampleData.phoneName, lastSeen: lastSeen),
            bots: SampleData.secondHostBots,
            summaries: SampleData.secondHostSummaries,
            conversations: convs,
            sessions: SampleData.secondHostSessions,
            cards: SampleData.secondHostCards,
            notices: SampleData.secondHostNotices,
            settingsEnvironments: SampleData.secondHostSettingsEnvironments,
            settingsChoicesByList: ["models": SampleData.settingsModelChoices],
            olderSettings: false,
            connection: connection,
            statusLines: [:],
            delivered: [:],
            answeredElsewhereIDs: [],
            efforts: [:],
            models: [:],
            recent: RecentStart(roots: ["home/\(SampleData.secondHostName)/search", "home/\(SampleData.secondHostName)/vault"])
        )
    }

    private static func makeCustomHostRecord(id: String, name: String, at nowMs: Int64, connection: ConnectionState = .connected) -> HostRecord {
        let slug = name.lowercased().filter { $0.isLetter || $0.isNumber }
        let botID = "bot_\(slug.isEmpty ? id : slug)"
        let sessionID = "s_\(botID)"
        let codingID = "c_\(slug.isEmpty ? id : slug)_1"
        let bot = Bot(id: botID, name: "\(name) Bot", model: "openai/gpt-5", state: .idle, computer: name, mainSession: sessionID)
        let summary = BotSummary(id: botID, last: .init(text: "Hello from \(name).", from: .bot, at: nowMs), unread: false)
        let coding = SessionRow(id: codingID, computer: name, title: "Work on \(name)", status: .idle, startedAt: nowMs - 60_000, updatedAt: nowMs - 10_000,
                                backend: "claude-code", model: "claude-sonnet", root: "home/\(name)/app")
        let env = SettingsComputerList(
            computer: name,
            device: "dev-\(id)",
            isSelf: true,
            online: true,
            asOf: nowMs,
            entries: [
                SettingsEntry(id: "devices.main", section: "account", title: "Main environment",
                              apps: ["moss", "moss-code"], kind: "state", value: .text(name),
                              belongs: .person, change: .no, asOf: nowMs),
                SettingsEntry(id: "ui.appearance", section: "appearance", title: "Light or dark",
                              apps: ["moss", "moss-code"], kind: "choice",
                              choices: [
                                SettingChoice(value: .text("light"), title: "Light"),
                                SettingChoice(value: .text("dark"), title: "Dark"),
                                SettingChoice(value: .text("system"), title: "System"),
                              ],
                              value: .text("system"), belongs: .computer, change: .yes, asOf: nowMs),
            ]
        )
        return HostRecord(
            id: id,
            paired: PairedComputer(id: id, name: name, deviceName: SampleData.phoneName),
            bots: [bot],
            summaries: [summary],
            conversations: [
                sessionID: [ChatMessage(id: "\(botID)-1", role: .bot, text: "Hello from \(name).", at: nowMs)],
                codingID: [ChatMessage(id: "\(codingID)-1", role: .agent, text: "Ready on \(name).", at: nowMs)],
            ],
            sessions: [coding],
            cards: [],
            notices: [EngineNotice(id: "n-\(id)", text: "Notice from \(name).", first: nowMs, at: nowMs)],
            settingsEnvironments: [env],
            settingsChoicesByList: ["models": SampleData.settingsModelChoices],
            olderSettings: false,
            connection: connection,
            statusLines: [:],
            delivered: [:],
            answeredElsewhereIDs: [],
            efforts: [:],
            models: [:],
            recent: RecentStart(roots: ["home/\(name)/app"])
        )
    }

    private func snapshotActive(id: String, paired: PairedComputer) -> HostRecord {
        HostRecord(
            id: id,
            paired: paired,
            bots: botList,
            summaries: summaryList,
            conversations: conversations,
            sessions: sessionList,
            cards: cardList,
            notices: noticeList,
            settingsEnvironments: settingsEnvironments,
            settingsChoicesByList: settingsChoicesByList,
            olderSettings: olderSettings,
            connection: connection,
            statusLines: statusLines,
            delivered: delivered,
            answeredElsewhereIDs: answeredElsewhereIDs,
            efforts: efforts,
            models: models,
            recent: recent
        )
    }

    private func saveActiveToRecord() {
        guard let activeHostID, let paired else { return }
        hostRecords[activeHostID] = snapshotActive(id: activeHostID, paired: paired)
    }

    private func loadRecord(_ id: String) {
        guard let rec = hostRecords[id] else { return }
        activeHostID = id
        paired = rec.paired
        botList = rec.bots
        summaryList = rec.summaries
        conversations = rec.conversations
        sessionList = rec.sessions
        cardList = rec.cards
        noticeList = rec.notices
        settingsEnvironments = rec.settingsEnvironments
        settingsChoicesByList = rec.settingsChoicesByList
        olderSettings = rec.olderSettings
        connection = rec.connection
        statusLines = rec.statusLines
        delivered = rec.delivered
        answeredElsewhereIDs = rec.answeredElsewhereIDs
        efforts = rec.efforts
        models = rec.models
        recent = rec.recent
    }

    private func clearActiveFields() {
        privatePrompts = []
        activeHostID = nil
        paired = nil
        botList = []
        summaryList = []
        conversations = [:]
        sessionList = []
        cardList = []
        noticeList = []
        settingsEnvironments = []
        olderSettings = false
        connection = .connected
        statusLines = [:]
        delivered = [:]
        answeredElsewhereIDs = []
        efforts = [:]
        models = [:]
    }

    public func joinSharedEnvironments() async {
        guard sharedPhone, paired == nil else { return }
        sharedPhone = false
        let host = PairedComputer(name: SampleData.computerName, deviceName: SampleData.phoneName)
        paired = host
        activeHostID = host.id
        hostOrder = [host.id]
        hostRecords[host.id] = snapshotActive(id: host.id, paired: host)
    }

    public var pairedComputer: PairedComputer? { paired }

    private func maybeFail() async throws {
        if let refusal = editRefusal { editRefusal = nil; throw refusal }
        if scenario == .loading { try await Task.sleep(for: .seconds(3600)) }
        if case .unreachable = connection { throw Failure("unreachable") }
        if let f = failNext { failNext = nil; throw f }
    }

    /// Tests: a conversation's records as the computer shows them now, told to no one: the next page read gives these.
    public func setConversation(_ session: String, _ messages: [ChatMessage]) { conversations[session] = messages }
    /// Tests: a live record as the engine sends it, changing nothing stored.
    public func hear(_ session: String, _ m: ChatMessage) { emit(.message(subject: session, m)) }
    /// Tests: events went past before they were read (the core's `Lagged`).
    public func missEvents() { emit(.eventsMissed) }

    private var muted = false
    /// While muted the fake changes its data without telling the stream: the gap a reconnect has to close by listing again.
    public func setMuted(_ m: Bool) { muted = m }
    private func emit(_ e: EngineEvent) {
        if muted, case .connection = e {} else if muted { return }
        var e = e
        if case .message(let subject, let m) = e { e = .message(subject: subject, named(m, in: subject)) }
        for c in continuations.values { c.yield(e) }
    }
    public nonisolated var keepsReplies: Bool { true }
    /// In a bot's conversation every message has an id the environment knows it by: here its own.
    private func named(_ m: ChatMessage, in session: String) -> ChatMessage {
        guard m.message == nil, [.user, .bot].contains(m.role), botList.contains(where: { $0.mainSession == session }) else { return m }
        var m = m
        m.message = m.id
        return m
    }

    // MARK: Pairing

    /// How many times a pairing was dialled (a code reached the engine): tests read it.
    public private(set) var pairingDials = 0
    public func beginPairing(code: String) async throws -> PairingProposal {
        pairingDials += 1
        if scenario == .loading { try await Task.sleep(for: .seconds(3600)) }
        if let f = failNext { failNext = nil; throw f }
        guard code.hasPrefix(acceptedCodePrefix) else { throw PairingError.unreadableCode }
        // A code whose time has run out, as the engine refuses one.
        if code == "moss-pair:expired" { throw PairingError.expired }
        let name: String
        if code.hasPrefix("moss-pair:host:") {
            let raw = String(code.dropFirst("moss-pair:host:".count)).trimmingCharacters(in: .whitespacesAndNewlines)
            name = raw.isEmpty ? SampleData.computerName : raw
        } else if hostOrder.isEmpty {
            name = SampleData.computerName
        } else {
            let existingNames = Set(hostRecords.values.map(\.paired.name))
            if !existingNames.contains(SampleData.secondHostName) {
                name = SampleData.secondHostName
            } else {
                name = "Host \(hostOrder.count + 1)"
            }
        }
        return PairingProposal(pairingId: "pair_\(pairingDials)", computer: name, words: ["maple", "orbit", "velvet", "canyon"])
    }
    public func confirmPairing(_ proposal: PairingProposal) async throws -> PairedComputer {
        if scenario == .loading { try await Task.sleep(for: .seconds(3600)) }
        if waitForComputer {
            pairingAnswer = nil
            while pairingAnswer == nil { try await Task.sleep(for: .milliseconds(50)) }
            if pairingAnswer == false { throw PairingError.computerDeclined }
        }
        if let f = failNext { failNext = nil; throw f }
        saveActiveToRecord()
        let isFirst = hostOrder.isEmpty
        let id: String
        if isFirst {
            id = "default"
        } else if proposal.computer == SampleData.secondHostName, hostRecords[SampleData.secondHostID] == nil {
            id = SampleData.secondHostID
        } else {
            id = "host-\(nextHostSeq)"
            nextHostSeq += 1
        }
        let rec: HostRecord
        if isFirst && proposal.computer == SampleData.computerName {
            let p = PairedComputer(id: id, name: proposal.computer, deviceName: SampleData.phoneName)
            var convs: [String: [ChatMessage]] = [:]
            for bot in SampleData.bots { convs[bot.mainSession] = SampleData.conversation(for: bot.id) }
            for s in SampleData.sessions { convs[s.id] = SampleData.sessionMessages(for: s.id) }
            rec = HostRecord(
                id: id, paired: p, bots: SampleData.bots, summaries: SampleData.summaries,
                conversations: convs, sessions: SampleData.sessions, cards: SampleData.cards,
                notices: [], settingsEnvironments: SampleData.withLocalModel(SampleData.settingsEnvironments),
                settingsChoicesByList: ["models": SampleData.settingsModelChoices],
                olderSettings: false, connection: .connected, statusLines: [:], delivered: [:],
                answeredElsewhereIDs: [], efforts: [:], models: [:], recent: SampleData.recentStart
            )
        } else if proposal.computer == SampleData.secondHostName {
            rec = Self.makeSecondHostRecord(id: id)
        } else {
            rec = Self.makeCustomHostRecord(id: id, name: proposal.computer, at: clock())
        }
        hostOrder.append(id)
        hostRecords[id] = rec
        loadRecord(id)
        emit(.hostChanged(paired))
        emit(.connection(connection))
        return rec.paired
    }
    /// What the environment's person says while it is asked (`waitForComputer`): the first answer counts, a cancel here among them.
    private var pairingAnswer: Bool?
    public func answerPairing(_ yes: Bool) { pairingAnswer = pairingAnswer ?? yes }
    public func cancelPairing(_ proposal: PairingProposal) async { pairingAnswer = pairingAnswer ?? false }

    // MARK: Bots

    /// Environments that can't be asked for their routines now.
    public private(set) var routinesAway: [String]?
    public func setRoutinesAway(_ names: [String]?) { routinesAway = names }
    /// The check of a routine's changed trigger doesn't end while this is on.
    private var checksHeld = ProcessInfo.processInfo.arguments.contains("-slowCheck")
    public func holdChecks(_ on: Bool) { checksHeld = on }
    /// Tests: the environment takes its time over every call of its own pages (a slow link).
    private var hostHeld = false
    private var instructionsLost = ProcessInfo.processInfo.arguments.contains("-instructionsLost")
    public func holdHost(_ on: Bool) { hostHeld = on }
    /// The next answer to this method is made at once and comes only when it is let go (nil).
    private var lateAnswer: String?
    private var answerHeld = false
    public func lateAnswer(to method: String?) { lateAnswer = method; if method == nil { answerHeld = false } }
    public func holdsAnswer() -> Bool { answerHeld }
    public func memory(bot: String) async throws -> [BotMemoryFile] {
        try await maybeFail()
        return scenario == .everything ? SampleData.memory(for: bot).map { BotMemoryFile(path: $0.name + ".md", at: $0.at) } : []
    }
    public func memoryText(bot: String, path: String) async throws -> String {
        try await maybeFail()
        return SampleData.memory(for: bot).first { $0.name + ".md" == path }?.text ?? ""
    }
    /// What a bot does on the screen, as a test sets it; the made-up computer's in `everything`.
    private var botScreens: [String: BotScreenNow] = [:]
    public func setBotScreen(_ now: BotScreenNow?, bot: String) { botScreens[bot] = now; emit(.botScreenChanged(bot: bot)) }
    /// Environments that are off, and how long it takes to say so.
    private var offPlaces = Set<String>(), offTakes: Duration = .seconds(5)
    public func setOff(_ places: Set<String>, takes: Duration) { offPlaces = places; offTakes = takes }
    /// The numbers each ask came with, and the bots whose screen was given back.
    public private(set) var botScreenAsks: [UInt64?] = [], givenBack: [String] = []
    /// Delay one already captured reply while another request reads the current holder.
    private var beforeScreenReply: (@Sendable () async -> Void)?
    func holdNextScreenReply(_ hold: @escaping @Sendable () async -> Void) { beforeScreenReply = hold }
    public func botScreen(bot: String, after: UInt64?, on: String?) async throws -> BotScreenNow? {
        try reaches(on)
        // One that is off: the engine dials it for seconds before it says so.
        if let on, offPlaces.contains(on) { try await Task.sleep(for: offTakes); throw Failure("not reachable") }
        botScreenAsks.append(after)
        if case .unreachable = await connectionState() { throw Failure("not reachable") }
        if var now = botScreens[bot] {
            if now.number == after { now.picture = nil }
            if let hold = beforeScreenReply { beforeScreenReply = nil; await hold() }
            return now
        }
        guard scenario == .everything || scenario == .computer && bot == "ember", on == nil, let b = botList.first(where: { $0.id == bot }) else { return nil }
        return await MainActor.run { FakeMac.of(bot: b).now }
    }
    /// The computers in use, as a test sets them; Ember's and c2's in `computer`.
    private var works: [ScreenWork] = [], workPictures: [UInt64: Data] = [:]
    /// How often they were asked for, and the numbers each picture was asked with.
    public private(set) var workLists = 0, workAsks: [UInt64?] = []
    /// An older environment, which doesn't know the calls.
    public private(set) var olderScreens = false
    public func setOlderScreens(_ on: Bool) { olderScreens = on }
    public func setWork(_ work: ScreenWork, jpeg: Data? = nil) {
        if let n = work.picture, let jpeg { workPictures[n] = jpeg }
        works.removeAll { $0.worker == work.worker && $0.computer == work.computer }
        works.insert(work, at: 0)
        emit(.screenWorkChanged(work.worker, computer: work.computer, work))
    }
    public func endWork(_ worker: ScreenWorker, computer: String) {
        works.removeAll { $0.worker == worker && $0.computer == computer }
        emit(.screenWorkChanged(worker, computer: computer, nil))
    }
    public func screenWorks() async throws -> [ScreenWork] {
        workLists += 1
        if olderScreens { throw ScreenNotOffered() }
        guard scenario == .computer else { return works }
        return await [sampleWork(.bot("ember")), sampleWork(.session("c2"))].compactMap { $0?.now }
    }
    public func screenWork(_ worker: ScreenWorker, after: UInt64?, on: String?) async throws -> (now: ScreenWork, picture: ScreenPicture?)? {
        try reaches(on == SampleData.computerName ? nil : on)
        if let on, offPlaces.contains(on) { try await Task.sleep(for: offTakes); throw Failure("not reachable") }
        if olderScreens { throw ScreenNotOffered() }
        workAsks.append(after)
        if scenario == .computer { return await sampleWork(worker) }
        guard let work = works.first(where: { $0.worker == worker && (on == nil || $0.computer == on) }) else { return nil }
        return (work, work.picture.flatMap { n in n == after ? nil : workPictures[n].map { ScreenPicture(number: n, jpeg: $0) } })
    }
    private var began: ContinuousClock.Instant?
    private func sampleWork(_ worker: ScreenWorker) async -> (now: ScreenWork, picture: ScreenPicture?)? {
        guard [.bot("ember"), .session("c2")].contains(worker) else { return nil }
        let name = switch worker { case .bot(let id): botList.first { $0.id == id }?.name ?? id; case .session(let id): sessionList.first { $0.id == id }.map { AgentLook.of($0.backend).name } ?? id }
        let now = await MainActor.run { FakeMac.of(bot: Bot(id: worker.id, name: name, mainSession: worker.id)).now }
        var work = ScreenWork(worker: worker, computer: SampleData.computerName, app: now.app, doing: now.doing, picture: now.number, pointer: now.pointer, taken: now.taken ? .init(mine: true) : nil)
        switch UserDefaults.standard.string(forKey: "use") {
        case "waiting": work.picture = nil; work.pointer = nil; return (work, nil)
        // The picture comes a while after the bot began.
        case "late":
            if began == nil { began = .now }
            if began!.duration(to: .now) < .seconds(11) { work.picture = nil; work.pointer = nil; return (work, nil) }
        case "browser": work.on = .browser
        case "held": work.taken = .init(mine: true); work.pointer = nil
        case "other": work.taken = .init(by: "iPad"); work.pointer = nil
        default: break
        }
        return (work, now.number.flatMap { n in now.picture.map { ScreenPicture(number: n, jpeg: $0) } })
    }
    /// The thinking bubble says what the bot does on the made-up computer.
    private func playComputer() async {
        guard !playing, let bot = botList.first(where: { $0.id == "ember" }) else { return }
        playing = true
        while !continuations.isEmpty, statusLines["s_ember"] != nil {
            emit(.turnStep(subject: "s_ember", text: await MainActor.run { FakeMac.of(bot: bot).doing }))
            for worker in [ScreenWorker.bot("ember"), .session("c2")] { if let work = await sampleWork(worker)?.now { emit(.screenWorkChanged(worker, computer: work.computer, work)) } }
            try? await Task.sleep(for: .seconds(1))
        }
        playing = false
    }
    public func giveBackScreen(_ worker: ScreenWorker, on: String?) async throws {
        givenBack.append(worker.id)
        if scenario == .everything || scenario == .computer { await MainActor.run { FakeMac.own.taken(false) } }
    }
    public func routines(bot: String) async throws -> RoutineListing {
        try await maybeFail()
        if scenario == .everything, bot != "alpha" {
            // Kept with the others once they were asked for, so that what is changed on them stays changed.
            let own = withHost { host in
                if !host.routines.contains(where: { $0.bot == bot }) {
                    host.routines += SampleData.routines(for: bot).map { .init(id: $0.id, name: $0.name, state: $0.state, schedule: $0.schedule ?? "", text: "Do it, then tell me in one line how it went.", lately: $0.lately, bot: bot, thread: $0.thread ?? .fork, zone: $0.zone, why: $0.pausedWhy, starts: $0.schedule == nil ? $0.triggers.first : nil, form: $0.id == "tansy-anna" ? SampleData.annaWrites : nil, address: SampleData.addresses[$0.id]) }
                }
                return host.routines.filter { $0.bot == bot }.map(\.view)
            }
            return RoutineListing(routines: own, away: routinesAway)
        }
        guard bot == "alpha", botList.contains(where: { $0.id == bot }) else { return RoutineListing(routines: [], away: routinesAway) }
        return RoutineListing(routines: withHost { $0.routines.filter { $0.bot == bot }.map(\.view) }, away: routinesAway)
    }

    public func bots() async throws -> [Bot] { try await maybeFail(); return botList }
    public func botSummaries() async throws -> [BotSummary] { try await maybeFail(); return summaryList }
    /// A session's log as an engine keeps it, by its places: a message, or what the person isn't shown (`nil`). A page of it is so many of these.
    private var logs: [String: [ChatMessage?]] = [:]
    /// Where each page of a log was read from (`nil`: the newest).
    public private(set) var logReads: [Int64?] = []
    private var worksOn = false
    /// A turn's calls: of each one what it thought, the call and its result.
    public static func calls(_ n: Int) -> [ChatMessage?] { Array(repeating: nil, count: n * 3) }
    public func setLog(_ session: String, _ rows: [ChatMessage?]) { logs[session] = rows }
    public func appendLog(_ session: String, _ rows: [ChatMessage?]) { logs[session, default: []] += rows }
    public func clearLogReads() { logReads = [] }

    public func conversation(bot: String, before: Int64?, limit: Int, from: Int64?, back: Int64?) async throws -> MessagePage {
        guard let b = botList.first(where: { $0.id == bot }), logs[b.mainSession] != nil else { return try await conversation(bot: bot, before: before, limit: limit) }
        return try await logPage(b.mainSession, before: before, limit: limit, from: from, back: back)
    }
    public func history(session: String, before: Int64?, limit: Int, from: Int64?, back: Int64?) async throws -> MessagePage {
        guard logs[session] != nil else { return try await history(session: session, before: before, limit: limit) }
        return try await logPage(session, before: before, limit: limit, from: from, back: back)
    }
    private func logPage(_ session: String, before: Int64?, limit: Int, from: Int64?, back: Int64?) async throws -> MessagePage {
        let said = { (m: ChatMessage?) in m.map { [.user, .bot, .agent].contains($0.role) && !$0.takenBack } ?? false }
        let read = try await PageReach.read(from: before == nil ? nil : from, back: back, said: said, drawn: { $0 != nil }) { at in
            try await maybeFail()
            logReads.append(at)
            let rows = logs[session] ?? [], end = min(at.map { Int($0) } ?? rows.count, rows.count), start = max(0, end - limit)
            return PageReach.Read(items: (start..<end).map { (UInt64($0), rows[$0]) }, hasMore: start > 0)
        }
        if holdsPage { await withCheckedContinuation { heldPage = $0; pageAwaited?.resume(); pageAwaited = nil } }
        if scenario == .longTurn, !worksOn {
            worksOn = true
            // The turn goes on, and the phone misses some of what it is told: the conversation is read again and again.
            Task { while true { try? await Task.sleep(for: .seconds(3)); await self.longTurnGoesOn(session) } }
        }
        return MessagePage(session: session, messages: read.items.compactMap(\.item), hasMore: read.hasMore, low: read.low, high: read.high)
    }
    private func longTurnGoesOn(_ session: String) {
        appendLog(session, Self.calls(30))
        emit(.eventsMissed)
    }

    public func conversation(bot: String, before: Int64?, limit: Int) async throws -> MessagePage {
        if let b = botList.first(where: { $0.id == bot }), logs[b.mainSession] != nil { return try await logPage(b.mainSession, before: before, limit: limit, from: nil, back: nil) }
        try await maybeFail()
        guard let b = botList.first(where: { $0.id == bot }) else { throw Failure("no such bot") }
        let read = page(b.mainSession, before: before, limit: limit)
        if holdsPage { await withCheckedContinuation { heldPage = $0; pageAwaited?.resume(); pageAwaited = nil } }
        return read
    }
    /// A test holds a bot's page on its way back: `pageIsOnItsWay` returns once it was read, `letPageGo` lets it arrive.
    private var holdsPage = false
    private var heldPage: CheckedContinuation<Void, Never>?
    private var pageAwaited: CheckedContinuation<Void, Never>?
    public func holdPage() { holdsPage = true }
    public func pageIsOnItsWay() async { if heldPage == nil { await withCheckedContinuation { pageAwaited = $0 } } }
    public func letPageGo() { holdsPage = false; heldPage?.resume(); heldPage = nil }
    public func markRead(bot: String) async throws {
        markedRead.append(bot)
        if let i = summaryList.firstIndex(where: { $0.id == bot }) {
            summaryList[i].unread = false
            emit(.botSummaryChanged(summaryList[i]))
        }
    }

    /// How far the person has seen each coding session, as it was told; an older environment keeps nothing of it.
    public private(set) var markedSeen: [(session: String, upTo: Int64)] = []
    public var keepsSeen = true
    public func keepNoSeen() { keepsSeen = false }
    public func markSeen(session: String, upTo: Int64) async throws {
        try await maybeFail()
        markedSeen.append((session, upTo))
        if keepsSeen { seeElsewhere(session: session, upTo: upTo) }
    }
    /// The person saw a session up to here on another device.
    public func seeElsewhere(session: String, upTo: Int64) {
        guard let i = sessionList.firstIndex(where: { $0.id == session }), upTo > sessionList[i].seen ?? -1 else { return }
        sessionList[i].seen = upTo
        emit(.sessionChanged(sessionList[i]))
    }

    /// What this environment keeps of the person's order; `nil`, an older one that keeps none.
    public private(set) var keptOrder: BotOrder? = BotOrder()
    public private(set) var orderCalls: [BotOrder] = []
    public func keepNoOrder() { keptOrder = nil }
    /// The person moved a bot at their desk.
    public func orderElsewhere(_ order: BotOrder) { keptOrder = order; emit(.botOrderChanged(order)) }
    public func botOrder() async throws -> BotOrder? { try await maybeFail(); return keptOrder }
    public func setBotOrder(_ order: BotOrder) async throws -> BotOrder? {
        try await maybeFail()
        guard keptOrder != nil else { return nil }
        orderCalls.append(order)
        orderElsewhere(order)
        return order
    }

    // MARK: Notices

    public func notices() async throws -> [EngineNotice] { try await maybeFail(); return noticeList }
    public func noticesSeen(id: String?) async throws {
        noticeCalls.append(("seen", id))
        for i in noticeList.indices where id == nil || noticeList[i].id == id { noticeList[i].seen = true }
    }
    public func noticesDismiss(id: String?) async throws {
        if ProcessInfo.processInfo.arguments.contains("-dismissRefused") { throw EnvironmentRefused(words: "That notice is still needed.") }
        try await maybeFail()
        noticeCalls.append(("dismiss", id))
        noticeList.removeAll { id == nil || $0.id == id }
    }

    // MARK: Sessions

    public func sessionConnections() async throws -> [SessionConnection] {
        guard scenario == .tabBar else { return [] }
        return [SessionConnection(from: .init(session: "c1"), to: .init(session: "c2")),
                SessionConnection(from: .init(session: "c2"), to: .init(session: "c5"))]
    }

    public func environmentStates() async throws -> [CodeEnvironment] {
        guard let paired else { return [] }
        if scenario == .codeLayout {
            return [CodeEnvironment(name: paired.name, state: "online"), CodeEnvironment(name: "Notebook", state: "online")]
        }
        if scenario == .chatVersions { return [CodeEnvironment(name: "Laptop", state: "online"), CodeEnvironment(name: paired.name, state: "online"), CodeEnvironment(name: "Workstation", state: "offline")] }
        return [CodeEnvironment(name: paired.name, state: connection == .connected ? "online" : "offline")]
    }

    // MARK: Moving a session

    private var moves: [String: MoveStand] = [:]
    public private(set) var moved: [MoveAct] = []
    /// The stand a test puts there itself.
    func setMove(_ stand: MoveStand?, session: String) { moves[session] = stand }
    public func moveStand(session: String) async throws -> MoveStand? {
        try await maybeFail()
        guard var now = moves[session] else { return nil }
        switch now.state {
        case .packing: now = SampleData.moveReady(to: now.computer, chat: sessionList.first { $0.id == session }?.chat == true)
        case .moving:
            now = MoveStand(.done, now.computer)
            if let i = sessionList.firstIndex(where: { $0.id == session }) { sessionList[i].computer = now.computer; emit(.sessionChanged(sessionList[i])) }
        default: break
        }
        defer { moves[session] = now }
        return moves[session]
    }
    public func move(session: String, _ act: MoveAct) async throws -> String? {
        try await maybeFail()
        if let refusal { throw EnvironmentRefused(words: refusal) }
        moved.append(act)
        switch act {
        case .begin(let to, let asks):
            var now = MoveStand(.packing, to)
            now.asking = asks
            moves[session] = now
        case .go:
            var now = MoveStand(.moving, moves[session]?.computer ?? "")
            now.step = "copying"; now.percent = 40
            moves[session] = now
        case .stop: moves[session] = MoveStand(.stopped, moves[session]?.computer ?? "")
        case .copy:
            guard var row = sessionList.first(where: { $0.id == session }) else { throw Failure("no such session") }
            nextSeq += 1
            row.id = "copy\(nextSeq)"; row.computer = paired?.name ?? row.computer
            sessionList.append(row)
            conversations[row.id] = conversations[session]
            emit(.sessionChanged(row))
            return row.id
        }
        return nil
    }

    private static let watchCommand = "npm test -- --watch --filter folder-picker --reporter verbose"
    private var jobs: [SessionWork.Row] = [
        .init(id: "tests", kind: "command", title: FakeEngineClient.watchCommand, state: "running", startedAt: SampleData.ago(60), canStop: true, step: "watch", output: true),
        .init(id: "review", kind: "agent", title: "Check keyboard navigation", state: "running", startedAt: SampleData.ago(44), canStop: true, steps: true),
        .init(id: "types", kind: "command", title: "Check types", state: "done", startedAt: SampleData.ago(120), endedAt: SampleData.ago(88), canStop: false),
    ]
    private var pinnedAnswers = [AnswerPins.Pin]()
    private var sectionOrder = ""
    private var privateChats: [String] = []
    private var schedules: [String: CodeSchedulePage] = [:]
    public func codeSchedules() async throws -> CodeSchedules {
        guard scenario == .work || ProcessInfo.processInfo.arguments.contains("-everyPlace") else { throw SessionPanelUnavailable() }
        return CodeSchedules(routines: schedules.values.map(\.routine))
    }
    public func codeSchedule(_ row: CodeSchedule) async throws -> CodeSchedulePage {
        guard let page = schedules[row.key] else { throw SessionPanelUnavailable() }
        return page
    }
    public func saveSchedule(_ draft: CodeScheduleDraft, editing: CodeSchedulePage?) async throws -> CodeSchedule {
        _ = try draft.request(editing: editing)
        var row = CodeSchedule(id: editing?.routine.id ?? "r_" + UUID().uuidString.lowercased().prefix(8), computer: draft.computer,
                               name: draft.name, schedule: draft.schedule, backend: draft.backend, root: draft.root, state: editing?.routine.state ?? "active")
        row.model = draft.model; row.effort = draft.effort; row.running = editing?.routine.running
        schedules[row.key] = CodeSchedulePage(routine: row, instructions: draft.instructions, runs: editing?.runs ?? [])
        return row
    }
    public func scheduleAction(_ row: CodeSchedule, _ action: ScheduleAction) async throws -> String? {
        if ProcessInfo.processInfo.arguments.contains("-workspaceRefused") { throw EnvironmentRefused(words: "The routine is busy.") }
        let current = try await codeSchedule(row)
        switch action {
        case .pause(let paused): schedules[row.key]?.routine.state = paused ? "paused" : "active"
        case .run:
            guard current.routine.running == nil else { throw SessionPanelUnavailable() }
            schedules[row.key]?.routine.running = "c3"
            schedules[row.key]?.runs = [.init(session: "c3", outcome: "running", startedAt: SampleData.now)]
            return "c3"
        case .open(let session): return session
        case .stop: schedules[row.key]?.routine.running = nil
        case .remove: schedules[row.key] = nil
        }
        return nil
    }
    private var sampleProject = ProjectInfo(id: "c3", name: "Shop", computer: "Studio", root: "home/Studio/shop", backend: "moss-code")
    private var instructionEdits: [String: String] = [:]
    public func codeProjects() async throws -> ProjectList {
        guard scenario == .work else { throw SessionPanelUnavailable() }
        return ProjectList(projects: [sampleProject])
    }
    public func codeProject(_ id: String) async throws -> ProjectPage {
        guard scenario == .work, id == sampleProject.id else { throw SessionPanelUnavailable() }
        let members = sessionList.filter { $0.id == id || $0.codingProject?.id == id }.map {
            ProjectPage.Member(id: $0.id, computer: $0.computer, status: $0.status.rawValue, title: $0.title, archived: $0.archived)
        }
        return ProjectPage(project: sampleProject, sessions: members, suggestions: [.init(title: "Review", text: "Check the latest changes.")])
    }
    public func editProject(_ original: ProjectInfo, to updated: ProjectInfo) async throws {
        if ProcessInfo.processInfo.arguments.contains("-workspaceRefused") { throw EnvironmentRefused(words: "The project is finished.") }
        guard sampleProject.id == original.id else { throw SessionPanelUnavailable() }
        _ = try updated.patch(from: original)
        sampleProject = updated
    }
    public func openMember(_ id: String, session: String) async throws {
        guard try await codeProject(id).sessions.contains(where: { $0.id == session }) else { throw SessionPanelUnavailable() }
    }
    public func moveMember(_ session: String, to project: String?) async throws {
        guard project == nil || project == sampleProject.id, session != sampleProject.id,
              let i = sessionList.firstIndex(where: { $0.id == session }) else { throw SessionPanelUnavailable() }
        sessionList[i].codingProject = project.map { CodingProject(id: $0, name: sampleProject.name) }
        emit(.sessionChanged(sessionList[i]))
    }
    public func tellMembers(_ id: String, words: String, message: String) async throws -> ProjectDelivery {
        if ProcessInfo.processInfo.arguments.contains("-workspaceRefused") { throw EnvironmentRefused(words: "The project is finished.") }
        let members = try await codeProject(id).sessions.filter { $0.archived != true }
        return ProjectDelivery(told: members.count, missed: [])
    }
    public func instructionFolders() async throws -> AgentInstructions {
        AgentInstructions(projects: [.init(project: sampleProject.root, name: sampleProject.name, notes: ["MEMORY.md"])])
    }
    public func instructionText(project: String?, note: String?) async throws -> String {
        instructionEdits[(project ?? "") + "/" + (note ?? "")] ?? ""
    }
    public func saveInstructions(project: String?, note: String?, text: String?) async throws {
        if ProcessInfo.processInfo.arguments.contains("-workspaceRefused") { throw EnvironmentRefused(words: "The folder is read only.") }
        instructionEdits[(project ?? "") + "/" + (note ?? "")] = text
    }
    public func exportMessages(_ id: String) async throws -> [ChatMessage] { conversations[id] ?? [] }
    public func nextMessages(_ id: String) async throws -> [String] {
        guard scenario == .work, id == "c3" else { return [] }
        return ["Review the changes", "Show the test results"]
    }
    public func toolPictures(_ id: String, call: String, after: Int64) async throws -> ToolPictures {
        guard scenario == .work, id == "c3" else { throw SessionPanelUnavailable() }
        return ToolPictures(items: [])
    }
    public func phoneControls() async throws -> PhoneControls {
        if scenario == .sideChats { return PhoneControls(features: ["deleteSideChats"], privateChats: []) }
        guard scenario == .work || ProcessInfo.processInfo.arguments.contains("-everyPlace") else { throw SessionPanelUnavailable() }
        // What only some environments have: where every place is asked for.
        let rare = ProcessInfo.processInfo.arguments.contains("-everyPlace") ? ["simulator", "talk"] : []
        return PhoneControls(features: rare + ["private", "worktree", "archive", "outside", "terminals", "plugins", "toolPreview", "indexApproval", "fileSearch", "libraryCreate", "designFile", "deleteSession", "saveFile", "browserPoint", "browserDevice", "pluginLog", "settingsFile", "account", "otherAgents", "onePicks", "pluginPanels"], privateChats: privateChats)
    }
    private var terminals: [String: FakeTerminal] = [:]
    /// What reached a terminal, a piece for each call.
    func terminalWrites(_ tab: String) -> [String] { terminals[tab]?.writes ?? [] }
    private var readers: [String: AsyncStream<TerminalText>.Continuation] = [:]
    public func openTerminal(_ id: String, on environment: String, cols: Int, rows: Int) async throws -> String {
        guard scenario == .work, id == "c3", environment == "Studio" else { throw SessionPanelUnavailable() }
        try once("This session may not open a terminal.")
        let tab = UUID().uuidString
        terminals[tab] = FakeTerminal()
        return tab
    }
    public func runCommand(_ id: String, command: ReplyCommand) async throws -> String {
        let tab = try await openTerminal(id, on: "Studio", cols: 80, rows: 24)
        _ = terminals[tab]?.write(command.line + "\r")
        return tab
    }
    public func watchTerminal(_ id: String, tab: String) async throws -> (TerminalText, AsyncStream<TerminalText>) {
        guard id == "c3", let kept = terminals[tab] else { throw SessionPanelUnavailable() }
        let (stream, reader) = AsyncStream<TerminalText>.makeStream()
        readers[tab]?.finish()
        readers[tab] = reader
        return (TerminalText(kept.kept), stream)
    }
    public func terminalAction(_ id: String, tab: String, _ action: TerminalAction) async throws {
        guard id == "c3", terminals[tab] != nil else { throw SessionPanelUnavailable() }
        if case .close = action { try once("A program there is still writing.") }
        switch action {
        case .write(let data, _):
            if let part = terminals[tab]?.write(data) { readers[tab]?.yield(TerminalText(part)) }
        case .resize: break
        case .close:
            readers.removeValue(forKey: tab)?.finish()
            terminals[tab] = nil
        }
    }
    private var openedTab: ViewableTab?
    public func servers(_ id: String) async throws -> ServedPages {
        ServedPages(servers: [.init(url: "http://localhost:3000", computer: "Studio", title: "Shop", inside: nil)], notice: nil)
    }
    public func openPage(_ id: String, url: String) async throws -> ViewableTab {
        let tab = ViewableTab(id: "sample-tab", computer: "Studio", owner: .session(id), title: "Shop", url: url)
        openedTab = tab
        return tab
    }
    public func findSessions(_ query: String) async throws -> SessionMatches {
        if readsOnce("find " + query) { throw Failure("unreachable") }
        let hits: [SessionMatches.Hit] = sessionList.compactMap { row in
            guard let m = conversations[row.id]?.last(where: { !$0.text.isEmpty && $0.text.localizedCaseInsensitiveContains(query) }) else { return nil }
            return SessionMatches.Hit(session: row.id, text: m.text, by: m.role == .user ? "person" : "agent", seq: EarlierShown.seq(ofMessage: m.id))
        }
        return SessionMatches(hits: hits, old: [], reading: false, cut: false)
    }
    public func earlierSessions(_ query: String, cursor: String?) async throws -> SessionArchive {
        let archive = SessionArchive.Row(id: "old", title: "Check keyboard navigation", project: "shop", messages: 1)
        return SessionArchive(sessions: query.isEmpty || archive.title?.localizedCaseInsensitiveContains(query) == true ? [archive] : [], cursor: nil)
    }
    public func earlierMessages(_ id: String, cursor: String?) async throws -> ArchivedMessages {
        ArchivedMessages(events: [.init(type: "assistant_message", seq: 1, text: "The arrow keys move the selection.")], cursor: nil)
    }
    public func outsideSessions() async throws -> OutsideSessions {
        OutsideSessions(sessions: [.init(token: "sample", folder: "shop", title: "Check the folder picker", backend: "MOSS Code")], failed: nil)
    }
    public func openOutside(_ token: String) async throws -> String { "c3" }
    public func planUsage(on computer: String?, opened: Bool) async throws -> PlanUsage {
        // Codex last read two hours ago, its 5 hours over since; Claude Code just read; Antigravity never.
        let now = clock(), hour: Int64 = 3_600_000, here = computer ?? "Studio"
        // For pictures of the ring: `-planUsed 100`.
        let said = ProcessInfo.processInfo.arguments, used = said.firstIndex(of: "-planUsed").flatMap { said.dropFirst($0 + 1).first }.flatMap { Double($0) } ?? 46
        return PlanUsage(readings: [.init(source: "codex", computer: here, plan: "pro", window: "weekly", usedPercent: used, resetsAt: now + 72 * hour, readAt: now - 2 * hour),
                                    .init(source: "claude-code", computer: here, plan: "max", window: "five_hour", usedPercent: min(23, used / 2), resetsAt: now + 4 * hour, readAt: now - 120_000)],
                         last: [.init(source: "codex", computer: here, plan: "pro", window: "five_hour", usedPercent: 80, resetsAt: now - hour, readAt: now - 2 * hour)],
                         unread: ["antigravity"])
    }
    public func usageTotals(on computer: String?, from: Int64, to: Int64, group: String, bot: String?) async throws -> UsageTotals {
        // A longer period has more of it.
        let part = from == 0 ? 6 : Double(to - from) / 604_800_000
        func of(_ key: String, _ input: Double, _ output: Double, _ cost: Double?, _ speed: UsageTotals.Speed? = nil, reported: Double? = nil, inPlan: Bool? = nil) -> UsageTotals.Total {
            // Of all time some of it is a provider's own word; of a week all of it is reckoned.
            .init(key: key, inputTokens: Int64(input * part), outputTokens: Int64(output * part), costUsd: cost.map { $0 * part }, speed: speed, reportedUsd: from == 0 ? reported.map { $0 * part } : nil, inPlan: inPlan)
        }
        switch group {
        case "source": return UsageTotals(groups: [of("claude-code", 758_000, 74_000, nil, inPlan: true), of("codex", 535_000, 41_000, nil), of("moss", 2_040_000, 208_000, 5.41), of("opencode", 117_000, 7000, 0.04, reported: 0.04)])
        case "model": return UsageTotals(groups: [of("anthropic/claude-opus", 2_275_000, 232_000, 5.45, .init(tokensPerSecond: 62.3, firstWordMs: 1430, answers: 120), reported: 3.35), of("moss-cloud/haiku", 640_000, 57_000, 0), of("unknown", 535_000, 41_000, nil)])
        case "bot": return UsageTotals(groups: [of("-", 1_375_000, 129_000, 2.35, reported: 2.35), of("alpha", 1_200_000, 120_000, 3.1, reported: 1), of("luna", 90_000, 8000, 0)])
        case "computer": return UsageTotals(groups: [of("Laptop", 275_000, 28_000, 0.4), of("Studio", 2_300_000, 221_000, 5.05)])
        case "day":
            // Each week alike: a day without use, one with nothing priced, one free.
            let week: [(part: Double, cost: Double?)?] = [(0.22, 1.2), (0.1, nil), nil, (0.31, 2.4), (0.05, 0), (0.18, 0.9), (0.14, 0.95)]
            let days = UsageTotals(groups: []).days(from: from, to: to, by: .tokens, most: 42).reversed()
            return UsageTotals(groups: days.enumerated().compactMap { i, day in
                week[i % 7].map { .init(key: day.key, inputTokens: Int64(3_450_000 * $0.part), outputTokens: Int64(330_000 * $0.part), costUsd: $0.cost, reportedUsd: from == 0 && i % 7 == 3 ? $0.cost : nil) }
            })
        case "session": return UsageTotals(groups: [of("-", 40_000, 3000, nil), of("c1", 1_200_000, 120_000, 3.1)])
        case "kind" where bot == "alpha": return UsageTotals(groups: [of("-", 960_000, 100_000, 2.48), of("own", 240_000, 20_000, 0.5), of("service:Voice", 0, 0, 0.12)])
        default: return UsageTotals(groups: [])
        }
    }
    public func usageForSession(on computer: String?, from: Int64, to: Int64, session: String) async throws -> UsageTotals {
        UsageTotals(groups: session == "c1" ? [.init(key: "unpriced:Voice", inputTokens: 0, outputTokens: 0, costUsd: nil)] : [])
    }
    public func usageRows(on computer: String?, from: Int64, to: Int64, cursor: String?) async throws -> CodeUsageRows {
        CodeUsageRows(rows: [.init(id: "row", computer: computer ?? "Studio", source: "MOSS Code", at: to - 60000,
                                   inputTokens: 14000, outputTokens: 1200, model: nil, costUsd: nil)], next: nil)
    }
    public func beginPrivate(computer: String, model: String?, effort: String?) async throws -> String {
        try once("It has as many private chats as it can keep.")
        let id = "private-" + UUID().uuidString
        privateChats.append(id)
        conversations[id] = []
        return id
    }
    public func endPrivate(_ id: String) async throws {
        guard privateChats.contains(id) else { throw SessionPanelUnavailable() }
        try once("Its last answer is still being written.")
        conversations[id] = nil
        privateChats.removeAll { $0 == id }
    }
    public func overviewOrder() async throws -> String { sectionOrder }
    public func saveOverviewOrder(_ order: String) async throws { sectionOrder = order }
    public func context(_ id: String) async throws -> CodeContext {
        CodeContext(used: 0.25, tokens: 32000, window: 128000, measured: true, fill: nil)
    }
    private var workControls = WorkControls(manyAgents: .init(on: false, atOnce: 4, helpers: nil),
        style: .init(now: "default", list: [.init(name: "Brief")]), compactAt: .init(size: nil, auto: .init(limit: 128000, room: 8000),
        sizes: [.init(limit: 128000, room: 8000), .init(limit: 64000, room: 4000)]), changesFolder: true, plans: true)
    public func changeWork(_ id: String, _ change: WorkChange) async throws {
        switch change {
        case .many: break
        case .style: try once("That style is gone.")
        case .compactAt: try once("The model has less room than that.")
        case .folder: try once("That folder belongs to another session.")
        }
        switch change {
        case .many(let on): workControls.manyAgents?.on = on
        case .style(let name): workControls.style?.now = name
        case .compactAt(let size): workControls.compactAt?.size = size
        case .folder(let path):
            guard let index = sessionList.firstIndex(where: { $0.id == id }) else { throw SessionPanelUnavailable() }
            sessionList[index].root = path
            emit(.sessionChanged(sessionList[index]))
        }
    }
    private(set) var outputReads = 0
    private(set) var retries = [String]()
    public func retryFailedTurn(_ id: String) async throws -> Int64 {
        guard scenario == .work else { throw SessionPanelUnavailable() }
        retries.append(id)
        return 13
    }
    public func turnChanges(_ id: String, calls: [String]) async throws -> TurnChanges {
        guard scenario == .work else { throw SessionPanelUnavailable() }
        let diff = try await changes(session: id)
        return TurnChanges(edits: diff.files.map { .init(call: calls.first ?? "", path: $0.path, hunks: $0.hunks) }, dropped: false)
    }
    public func work(_ id: String) async throws -> SessionWork {
        // One of the finished tasks its quiet line tells of has its output still.
        if scenario == .quietLines, id == "c1" {
            return SessionWork(tasks: [.init(id: "crates", kind: "command", title: "Count the empty crates", state: "done", startedAt: SampleData.ago(60), endedAt: SampleData.ago(9), canStop: false, output: true)], running: 0, finished: 1)
        }
        guard scenario == .work else { throw SessionPanelUnavailable() }
        let rows = id == "c3" ? jobs : []
        let count = rows.filter(\.running).count
        return SessionWork(tasks: rows, running: count, finished: rows.count - count)
    }
    public func taskPrint(_ id: String, task: String) async throws -> TaskPrint {
        if scenario == .quietLines, task == "crates" { outputReads += 1; return TaskPrint(command: "count crates", text: "14 empty crates", cut: false) }
        guard id == "c3", task == "tests" else { throw SessionPanelUnavailable() }
        outputReads += 1
        return TaskPrint(command: Self.watchCommand, text: "PASS  FolderPicker.test.ts\n\n✓ Opens the current folder\n✓ Keeps the selected item\n✓ Moves up one level\n\n12 passed · 0 failed\nWatching for changes", cut: false)
    }
    public func taskSteps(_ id: String, task: String) async throws -> TaskSteps {
        TaskSteps(steps: [.init(title: "Read the focus order", state: "done", id: "read"), .init(title: "Test each arrow key", state: "running", id: "check")], more: 0)
    }
    public func labels(_ id: String, of: [String], make: Bool) async throws -> WorkLabels {
        WorkLabels(labels: of.filter { ["call:watch", "task:tests"].contains($0) }.map { .init(of: $0, label: "Watch folder picker tests") }, making: [])
    }
    public func stopTask(_ id: String, task: String?) async throws -> Int {
        try once("It is saving its work.")
        var count = 0
        for i in jobs.indices where jobs[i].canStop && (task == nil || task == jobs[i].id) {
            jobs[i].state = "done"; jobs[i].canStop = false; jobs[i].endedAt = clock(); count += 1
        }
        return count
    }
    public func clearTasks(_ id: String) async throws { jobs.removeAll { !$0.running } }
    public func answerProposal(_ id: String, proposal: String, start: Bool) async throws -> String? { start ? (id == "c1" ? "c3" : "c1") : nil }
    public private(set) var cardsPutAway: [(session: String, card: String)] = []
    public func putAway(_ id: String, card: String) async throws {
        try await maybeFail()
        cardsPutAway.append((id, card))
        if sessionList.contains(where: { $0.id == id && $0.closing?.id == card }) { closingGoes(id) }
    }
    /// The person wrote or put it away.
    private func closingGoes(_ session: String) {
        guard let i = sessionList.firstIndex(where: { $0.id == session && $0.closing != nil }) else { return }
        sessionList[i].closing = nil; sessionList[i].needsYou = nil
        emit(.sessionChanged(sessionList[i]))
    }
    public func outputs(_ id: String) async throws -> SessionOutputs {
        SessionOutputs(items: [.init(id: "Test report.html", name: "Test report.html", kind: "page")], more: 0)
    }
    public func pins(_ id: String) async throws -> AnswerPins {
        guard scenario == .work else { throw SessionPanelUnavailable() }
        return AnswerPins(pins: pinnedAnswers)
    }
    public func pin(_ id: String, seq: Int64, on: Bool) async throws {
        try once("Twenty answers are pinned already.")
        pinnedAnswers.removeAll { $0.seq == seq }
        if on { pinnedAnswers.append(.init(seq: seq, text: conversations[id]?.first(where: { $0.id == "\(id)#\(seq)" })?.text ?? "")) }
    }

    private var currentBranch = "folder-picker"
    private var seenPatch = false
    private var pullMade = false
    public func repositoryChanges(_ id: String) async throws -> RepositoryChanges? {
        guard scenario == .work else { return nil }
        let pulls: [RepositoryChanges.Pull] = pullMade ? [.init(number: 7, title: "Check keyboard navigation", url: "https://example.com/pull/7",
            state: "open", repo: "sample/shop", checks: "running", counts: .init(total: 4, done: 2, failed: 0), added: 1, removed: 1, linked: Self.refusesOnce ? true : nil)] : []
        return RepositoryChanges(label: currentBranch, base: "main", repository: "sample/shop", added: 1, removed: 1, files: 1, uncommitted: 0, prs: pulls, canCreatePr: !pullMade)
    }
    public func branches(_ id: String) async throws -> BranchList {
        guard scenario == .work else { throw SessionPanelUnavailable() }
        return BranchList(current: currentBranch, branches: ["main", "folder-picker", "release"].map { .init(name: $0, elsewhere: nil, remote: nil) })
    }
    public func filePoints(_ id: String) async throws -> FilePoints {
        guard scenario == .work else { throw SessionPanelUnavailable() }
        return FilePoints(git: true, points: [.init(id: "first", at: SampleData.ago(80), text: "Check the folder picker")])
    }
    public func restorePreview(_ id: String, point: String) async throws -> RestorePreview {
        RestorePreview(now: "current", total: 1, after: 0, largeTotal: 0, files: [.init(path: "Sources/Retry.swift", what: "changes", after: nil)], large: [])
    }
    public func repositoryAction(_ id: String, _ action: RepositoryAction) async throws {
        switch action {
        case .seen: try once("The file changed meanwhile.")
        case .branch: break
        case .createPR: try once("The branch has nothing new.")
        case .unlinkPR: try once("It was linked by its author.")
        case .restore: try once("The files changed since you looked.")
        }
        switch action {
        case .seen(_, let mark, let seen):
            guard mark == "revision" else { throw SessionPanelUnavailable() }
            seenPatch = seen
        case .branch(let name, _): currentBranch = name
        case .createPR: pullMade = true
        case .unlinkPR: pullMade = false
        case .restore(_, let now): guard now == "current" else { throw SessionPanelUnavailable() }
        }
    }
    public func compare(_ id: String, base: String?, target: String?) async throws -> SessionChanges {
        var patch = try await changes(session: id)
        patch.base = base ?? "main"; patch.target = target ?? "working tree"
        return patch
    }
    public func unchanged(_ id: String, path: String, base: String?, target: String?, from: Int, to: Int) async throws -> [String] {
        (from...to).map { "// Line \($0)" }
    }
    public func changes(session: String) async throws -> SessionChanges {
        try await maybeFail()
        if scenario == .work {
            let lines = [SessionChanges.Line(old: 3, kind: "del", text: "let delay = 2"), SessionChanges.Line(new: 3, kind: "add", text: "let delay = 4")]
            return SessionChanges(files: [.init(mark: "revision", seen: seenPatch, path: "Sources/Retry.swift", status: "modified", from: nil,
                added: 1, removed: 1, hunks: [.init(header: "@@ -3 +3 @@", lines: lines)], tooLarge: nil, binary: nil)], notice: nil,
                base: "main", target: "working tree", bases: ["main", "release"], targets: ["working tree", "last commit"])
        }
        let lines = [SessionChanges.Line(kind: "del", text: "let delay = 2"), SessionChanges.Line(kind: "add", text: "let delay = 4")]
        return SessionChanges(files: [.init(path: "Sources/Retry.swift", status: "modified", from: nil, added: 1, removed: 1,
                                             hunks: [.init(header: "@@ -1 +1 @@", lines: lines)], tooLarge: nil, binary: nil)], notice: nil)
    }
    public func findFiles(session: String, query: String, mode: String, cursor: String?) async throws -> FolderMatches {
        guard scenario == .work else { throw SessionPanelUnavailable() }
        var hits: [FolderMatches.Hit] = []
        let path = "Sources/Retry.swift"
        if mode != "content", path.localizedCaseInsensitiveContains(query) { hits.append(.init(path: path, folder: false, line: nil, text: nil)) }
        if mode != "name", "let delay = 4".localizedCaseInsensitiveContains(query) { hits.append(.init(path: path, folder: false, line: 1, text: "let delay = 4")) }
        return FolderMatches(hits: hits, next: nil, cut: false)
    }
    public func createFile(name: String, format: String) async throws -> CreatedFile {
        if ProcessInfo.processInfo.arguments.contains("-workspaceRefused") { throw EnvironmentRefused(words: "That name is unavailable.") }
        guard scenario == .work else { throw SessionPanelUnavailable() }
        let file = (name.isEmpty ? "Untitled" : name) + "." + format
        let id = "p.Studio/" + file
        libraryItems.insert(LibraryItem(id: id, name: file, at: SampleData.now, on: "Studio", own: true), at: 0)
        return CreatedFile(id: id, name: file)
    }
    public func files(session: String, path: String, offset: Int) async throws -> SessionFilePage {
        try await maybeFail()
        if path == "Sources/Retry.swift" {
            guard let bytes = sample.data, offset <= bytes.count else { throw SessionPanelUnavailable() }
            return SessionFilePage(entries: nil, data: bytes.dropFirst(offset), size: bytes.count, modified: sample.modified, next: nil)
        }
        let entry = SessionFilePage.Entry(name: path.isEmpty ? "Sources" : "Retry.swift", folder: path.isEmpty)
        return SessionFilePage(entries: [entry], data: nil, size: nil, modified: nil, next: nil)
    }
    /// The sample file as it stands, and what an agent does to it meanwhile (tests, and `-fileChanges` for the pictures).
    private var sample: (data: Data?, modified: Int64) = (Data("let delay = 4".utf8), 1)
    /// The folder's environment lets nothing be saved, and says why.
    private var saveRefusal: String?
    private var savesUnanswered = false
    func answerNoSaves(_ on: Bool) { savesUnanswered = on }
    func refuseSaves(_ words: String?) { saveRefusal = words }
    func changeSample(_ text: String?) { sample = (text.map { Data($0.utf8) }, sample.modified + 1) }
    public func saveFile(session: String, path: String, data: Data, was: FileStamp?) async throws -> FileSaved {
        if ProcessInfo.processInfo.arguments.contains("-saveWhileTyping") { await waitForTyping() }
        try await maybeFail()
        guard path == "Sources/Retry.swift" else { throw SessionPanelUnavailable() }
        if savesUnanswered { return .unanswered }
        if let saveRefusal { throw EnvironmentRefused(words: saveRefusal) }
        if ProcessInfo.processInfo.arguments.contains("-saveWaits") {
            // The folder's environment asks first, in the session.
            let card = Card(id: "card_save0001", kind: "tool", computer: "Laptop", session: session, issuedAt: clock(), expiresAt: Int64.max, hash: String(repeating: "5", count: 64),
                            fields: ["title": .text("Change a file on Laptop?"), "paths": .list(["home/Laptop/shop/" + path])],
                            options: [CardOption(id: "once", kind: .approve, label: "Allow once"), CardOption(id: "refuse", kind: .deny, label: "Refuse")])
            raise(card)
            while cardList.contains(where: { $0.id == card.id }) { try await Task.sleep(for: .milliseconds(100)) }
        }
        if was != nil, sample.modified == 1, ProcessInfo.processInfo.arguments.contains("-fileChanges") { changeSample("let delay = 9") }
        if let was {
            guard let now = sample.data else { return .gone }
            guard was == FileStamp(size: now.count, modified: sample.modified) else { return .changed }
        }
        sample = (data, sample.modified + 1)
        return .saved(FileStamp(size: data.count, modified: sample.modified))
    }
    public func options(session: String) async throws -> SessionOptions {
        if optionsBySession[session] != nil, ProcessInfo.processInfo.arguments.contains("-optionsAway") { throw Failure("offline") }
        try await maybeFail()
        return optionsBySession[session] ?? SessionOptions(awake: false, connectors: [.init(id: "calendar", name: "Calendar", on: true), .init(id: "issues", name: "Issues", on: true, needsSignIn: Self.refusesOnce, canSignIn: Self.refusesOnce),
            .init(id: "walks", name: "Walks", on: true, pages: [.init(id: "walks_overview", name: "Weekly distance")])])
    }
    public func setOption(session: String, _ change: SessionOption) async throws {
        var now = try await options(session: session)
        switch change {
        case .awake(let on): now.awake = on
        case .connector(let id, let on): if let i = now.connectors.firstIndex(where: { $0.id == id }) { now.connectors[i].on = on }
        }
        optionsBySession[session] = now
    }
    public private(set) var deletedCodingSessions: [String] = []
    public func deleteCodingSession(_ id: String, confirmed: Bool) async throws -> [String] {
        try await maybeFail()
        guard confirmed, scenario == .work || scenario == .sideChats, !privateChats.contains(id),
              sessionList.contains(where: { $0.id == id && ($0.canDeleteFromCode || $0.sideOf != nil) }) else { throw SessionEditUnavailable() }
        deletedCodingSessions.append(id)
        sessionList.removeAll { $0.id == id }
        conversations[id] = nil
        emit(.sessionRemoved(id: id))
        return []
    }
    public func organize(session: String, edit: SessionEdit) async throws {
        if ProcessInfo.processInfo.arguments.contains("-refuseOrganization") { throw EnvironmentRefused(words: "That session is busy.") }
        try await maybeFail()
        guard let i = sessionList.firstIndex(where: { $0.id == session }) else { throw SessionEditUnavailable() }
        switch edit {
        case .title(let title): sessionList[i].title = title
        case .label(let name): sessionList[i].label = name
        case .unread: sessionList[i].unread = true
        case .transcript(let style): sessionList[i].transcript = style
        case .pinned(let pinned): sessionList[i].pinned = pinned
        case .archived(let archived): sessionList[i].archived = archived
        case .under(let session):
            sessionList[i].placed = true
            sessionList[i].under = session
            if session != nil { sessionList[i].pinned = false }
        }
        emit(.sessionChanged(sessionList[i]))
    }
    public func sessions() async throws -> [SessionRow] { try await maybeFail(); return sessionList }
    public func memberActivity(session: String) async throws -> String? {
        conversations[session]?.reversed().compactMap { $0.memberActivityLine }.first
    }

    public func history(session: String, before: Int64?, limit: Int) async throws -> MessagePage {
        try await maybeFail()
        historyCalls.append(session)
        // Reading a conversation's newest page follows it live, as the real client does.
        if before == nil, followedSeq[session] == nil { followedSeq[session] = seqs[session] ?? 0; followOrder.append(session) }
        return page(session, before: before, limit: limit)
    }

    private func page(_ session: String, before: Int64?, limit: Int) -> MessagePage {
        var all = (conversations[session] ?? []).map { named($0, in: session) }
        if let before { all = all.filter { $0.at < before } }
        // `-paged YES`: the long sample conversation comes a page at a time, as an engine gives it.
        if scenario == .botStepsLong, !UserDefaults.standard.bool(forKey: "paged") { return MessagePage(session: session, messages: all, hasMore: false) }
        let hasMore = all.count > limit
        return MessagePage(session: session, messages: Array(all.suffix(limit)), hasMore: hasMore)
    }

    // MARK: Sending

    /// A test holds the next message on its way: `sendIsOnItsWay` returns once it left the app, `letSendGo` lets it arrive.
    private var holdsSend = false
    private var held: CheckedContinuation<Void, Never>?
    private var awaited: CheckedContinuation<Void, Never>?
    public func holdSend() { holdsSend = true }
    private var loseAnswer = false
    func loseNextSendAnswer() { loseAnswer = true }
    public func sendIsOnItsWay() async { if held == nil { await withCheckedContinuation { awaited = $0 } } }
    public func letSendGo() { holdsSend = false; held?.resume(); held = nil }

    public func send(session: String, text: String, clientMessageId: String, images: [String], files: [String]) async throws {
        try await send(session: session, text: text, clientMessageId: clientMessageId, images: images, files: files, replyTo: nil, on: nil)
    }
    /// (The sample's messages are named by their own `id`.)
    private func at(_ message: String, in session: String) -> Int? { conversations[session]?.firstIndex { $0.message == message || $0.id == message } }
    private func root(_ i: Int, in all: [ChatMessage]) -> String { all[i].thread ?? all[i].id }
    public private(set) var reacted: [(message: String, piece: String, emoji: String?, words: String)] = []
    public func react(session: String, message: String, piece: String, emoji: String?, words: String) async throws {
        try await maybeFail()
        guard let i = at(message, in: session) else { throw Failure("no such message") }
        reacted.append((message, piece, emoji, words))
        conversations[session]![i].reactions[piece] = emoji
        emit(.reacted(subject: session, id: conversations[session]![i].id, mine: true, piece: piece, emoji: emoji))
    }
    public func thread(session: String, message: String) async throws -> MessagePage {
        try await maybeFail()
        guard let i = at(message, in: session), let all = conversations[session] else { throw Failure("no such message") }
        let first = root(i, in: all)
        return MessagePage(session: session, messages: all.indices.filter { root($0, in: all) == first }.map { named(all[$0], in: session) }, hasMore: false)
    }
    public func send(session: String, text: String, clientMessageId: String, images: [String], files: [String], replyTo: String?, on: HeldBubble?) async throws {
        if holdsSend { await withCheckedContinuation { held = $0; awaited?.resume(); awaited = nil } }
        try await maybeFail()
        if scenario == .sendFails { throw Failure("send failed") }
        // A resend with the same client id is not a second message.
        if sent.contains(where: { $0.clientMessageId == clientMessageId }) { return }
        sent.append((session, text, clientMessageId)); sentPictures.append(images)
        filesThisMessage[session] = nil
        var m = ChatMessage(id: clientMessageId, role: .user, text: text, at: clock())
        if let to = replyTo, let i = at(to, in: session), let all = conversations[session] {
            m.answers(ReplyLink(id: all[i].id, thread: root(i, in: all), said: .init(mine: all[i].role == .user, text: all[i].text), on: on))
        }
        conversations[session, default: []].append(m)
        if loseAnswer { loseAnswer = false; throw Failure("No answer") }
        emit(.message(subject: session, m))
        closingGoes(session)
        let isBot = botList.contains { $0.mainSession == session }
        let line = isBot ? "\(botList.first { $0.mainSession == session }?.name ?? "Bot") is thinking" : "Working"
        statusLines[session] = line
        emit(.statusLine(subject: session, line: line))
    }

    // MARK: The message box

    private var waiting: [String: [MessageBox.Waiting]] = [:]
    private var nextSeq: Int64 = 1000
    /// What `messageBox` says beside the messages that wait; `nil`: an older MOSS, which has none of it.
    private var boxSays: MessageBox? = MessageBox(joins: true, compacts: true, sideChats: true, commands: SampleData.boxCommands)
    public func setBox(_ b: MessageBox?) { boxSays = b }
    public private(set) var acts: [BoxAct] = []
    /// The folders each session was given.
    private var addedFolders: [String: [String]] = [:]

    public func messageBox(session: String) async throws -> MessageBox {
        if addedFolders[session] != nil, ProcessInfo.processInfo.arguments.contains("-folderListAway") { throw Failure("offline") }
        guard var box = boxSays, let row = sessionList.first(where: { $0.id == session }) else { throw MessageBoxNotOffered() }
        box.sideChats = box.sideChats && row.sideOf == nil && (scenario != .branches || SampleData.backends.first { $0.id == row.backend }?.sideChats == true)
        box.waiting = waiting[session] ?? []
        if scenario == .work { box.work = workControls; box.used = 0.25 }
        if row.kind == "coding", row.sideOf == nil { box.folders = addedFolders[session] ?? [] }
        return box
    }
    public func sendWaiting(session: String, text: String, clientMessageId: String, images: [String], files: [String]) async throws {
        guard boxSays != nil, statusLines[session] != nil else { return try await send(session: session, text: text, clientMessageId: clientMessageId, images: images, files: files) }
        try await maybeFail()
        if sent.contains(where: { $0.clientMessageId == clientMessageId }) { return }
        sent.append((session, text, clientMessageId))
        nextSeq += 1
        waiting[session, default: []].append(.init(seq: nextSeq, text: text, images: images.count, files: files.count))
        let m = ChatMessage(id: "\(session)#\(nextSeq)", role: .user, text: text, at: clock(), delivery: .queued)
        conversations[session, default: []].append(m)
        emit(.message(subject: session, m))
    }
    @discardableResult
    public func act(session: String, _ act: BoxAct) async throws -> String? {
        try await maybeFail()
        guard boxSays != nil else { throw MessageBoxNotOffered() }
        acts.append(act)
        func leaves(_ seq: Int64, _ mark: Delivery) throws -> MessageBox.Waiting {
            guard let i = waiting[session]?.firstIndex(where: { $0.seq == seq }), let m = waiting[session]?.remove(at: i) else { throw MessageNotWaiting() }
            let id = "\(session)#\(seq)"
            if mark == .takenBack { conversations[session]?.removeAll { $0.id == id } }
            else if let at = conversations[session]?.firstIndex(where: { $0.id == id }) { conversations[session]?[at].delivery = mark }
            emit(.delivered(subject: session, id: id, mark: mark))
            return m
        }
        switch act {
        case .takeBack(let seq): return try leaves(seq, .takenBack).text
        case .sendNow(let seq): _ = try leaves(seq, .taken); return nil
        case .compact: return nil
        case .folder(let path, let on):
            if let refusal { throw EnvironmentRefused(words: refusal) }
            addedFolders[session, default: []].removeAll { $0 == path }
            if on { addedFolders[session, default: []].append(path) }
            return nil
        case .sideChat:
            if let refusal { throw EnvironmentRefused(words: refusal) }
            nextSeq += 1
            let id = "side\(nextSeq)", row = sessionList.first { $0.id == session }
            let chat = SessionRow(id: id, computer: row?.computer ?? SampleData.computerName, status: .idle, startedAt: clock(), updatedAt: clock(),
                                  backend: row?.backend, model: row?.model, root: row?.root, level: "read-only", sideOf: session)
            sessionList.append(chat)
            conversations[id] = []
            emit(.sessionChanged(chat))
            return id
        case .branch(let seq, let place):
            if let refusal { throw EnvironmentRefused(words: refusal) }
            guard var row = sessionList.first(where: { $0.id == session }) else { throw Failure("no such session") }
            nextSeq += 1
            let from = conversations[session] ?? []
            guard from.contains(where: { $0.role == .agent }) else { throw EnvironmentRefused(words: "There is no answer to go on from yet.") }
            // Up to the end of that answer: what the person said next is not in it.
            let end = seq.flatMap { seq in from.first { $0.role == .user && (EarlierShown.seq(ofMessage: $0.id) ?? -1) > seq } }.flatMap { EarlierShown.seq(ofMessage: $0.id) }
            row.id = "branch\(nextSeq)"; row.title = row.title.map { $0 + " (branch)" }; row.branchOf = session; row.placed = nil; row.under = nil
            row.status = .idle; row.startedAt = clock(); row.updatedAt = clock(); row.needsYou = nil; row.pinned = nil
            if place == .worktree { row.branch = "moss/\(row.id)"; row.changes = 0 }
            conversations[row.id] = from.compactMap { m in
                var m = m
                guard let at = EarlierShown.seq(ofMessage: m.id) else { m.id = "\(row.id)-\(m.id)"; return m }
                if let end, at >= end { return nil }
                m.id = "\(row.id)#\(at)"
                return m
            }
            sessionList.append(row)
            emit(.sessionChanged(row))
            return row.id
        case .anew(let seq):
            guard var row = sessionList.first(where: { $0.id == session }), row.chat, statusLines[session] == nil else { throw Failure("only in a chat at rest") }
            nextSeq += 1
            let from = conversations[session] ?? []
            row.version = ChatVersion(root: row.chatRoot, from: session, at: seq); row.branchOf = session
            row.id = "version\(nextSeq)"; row.title = nil; row.startedAt = clock(); row.updatedAt = clock()
            conversations[row.id] = from.compactMap { m in
                guard let at = EarlierShown.seq(ofMessage: m.id), at < seq else { return nil }
                var m = m
                m.id = "\(row.id)#\(at)"
                return m
            }
            sessionList.append(row)
            emit(.sessionChanged(row))
            return row.id
        }
    }
    private var threadAnswers: [String: Int] = [:]
    /// Two answers in the thread, then one beside it, which closes it.
    func answerInThread(session: String, to id: String) async {
        let said = ["Yes, that stays as it is.", "I wrote it on the ticket too.", "By the way, it looks like rain on Friday. Take a jacket."]
        let n = threadAnswers[session, default: 0]
        threadAnswers[session] = n + 1
        try? await Task.sleep(for: .seconds(3.5))
        // A newer message of the person's is the one that is answered.
        guard threadAnswers[session] == n + 1 else { return }
        statusLines[session] = nil
        emit(.statusLine(subject: session, line: nil))
        var m = ChatMessage(id: UUID().uuidString, role: .bot, text: said[n % 3], at: clock())
        if n % 3 != 2, let i = at(id, in: session), let all = conversations[session] { m.answers(ReplyLink(id: id, thread: root(i, in: all), said: .init(mine: true, text: all[i].text))) }
        conversations[session, default: []].append(m)
        emit(.message(subject: session, m))
    }

    // MARK: Composer

    public private(set) var efforts: [String: String] = [:]
    public private(set) var models: [String: String] = [:]
    public private(set) var staged: [String] = []
    public private(set) var commandsRun: [String] = []
    public private(set) var questionsAnswered: [(session: String, answers: [String: String])] = []
    private var answeredQuestions: Set<String> = []

    /// An agent that takes words alone.
    private var takesFiles = true
    func setTakesFiles(_ on: Bool) { takesFiles = on }
    public func composerOffers(session: String, kind: ConversationKind) async throws -> ComposerOffers {
        try await maybeFail()
        if !takesFiles { return ComposerOffers() }
        switch kind {
        case .bot:
            // A bot gets no model or effort row: the engine's offers for a bot carry neither.
            return ComposerOffers(pictures: true, commands: [PluginCommand(id: "summary.daily", title: "Daily summary")],
                                  files: true, fileLimit: Self.fileLimit, maxFiles: StagingLimits.maxFilesPerMessage)
        case .codingSession:
            let row = sessionList.first { $0.id == session }
            let backend = row?.backend ?? "claude-code"
            let options = SampleData.options(for: backend)
            let grouped = scenario == .composerControls && session == "c2"
            let choices = scenario == .newModels ? SampleData.currentModels : options.models.map { item in
                let usual = item.id == "astra-6-3"
                return ModelChoice(id: item.id, name: grouped && usual ? "Series " + item.name : item.name,
                                   efforts: item.efforts, variantOf: item.variantOf,
                                   shortName: grouped && usual ? item.name : nil, usual: grouped ? usual : nil)
            }
            let modes = (grouped || (scenario == .codeLayout && session == "c1")) ? ["Work", "Plan"].map {
                ComposerMode(option: "mode", id: $0, name: $0, selected: $0 == (selectedModes[session] ?? "Work"))
            } : []
            let current = models[session] ?? row?.model ?? choices.first?.id
            let levels = choices.first { $0.id == current }?.efforts ?? choices.first?.efforts ?? []
            return ComposerOffers(pictures: true, commands: [PluginCommand(id: "tests.run", title: "Run the tests"), PluginCommand(id: "review.diff", title: "Review the diff")],
                                  efforts: levels, effort: efforts[session] ?? levels.first, models: choices, model: current, files: true, fileLimit: Self.fileLimit, maxFiles: StagingLimits.maxFilesPerMessage, fileKeptDays: 14, modes: modes)
        }
    }
    private var selectedModes: [String: String] = [:]
    public func setMode(session: String, option: String, mode: String) async throws {
        try await maybeFail()
        selectedModes[session] = mode
    }
    public func setModel(session: String, model: String?, effort: String?) async throws {
        try await maybeFail()
        if let model { models[session] = model }
        if let effort { efforts[session] = effort }
    }
    /// The size of every chunk this fake received, in order: a picture or a file crosses the link in `StagingLimits.chunkSize` pieces.
    public private(set) var chunksReceived: [Int] = []
    private var filesThisMessage: [String: Int] = [:]
    public func stageImage(session: String, data: Data) async throws -> String {
        try await maybeFail()
        chunksReceived += StagingLimits.chunks(of: data).map(\.count)
        let path = "staged/\(session)/image-\(staged.count + 1).png"
        staged.append(path); return path
    }
    public static let fileLimit = StagingLimits.maxFileBytes
    public private(set) var stagedFiles: [String] = []
    private var holdsUpload = false
    private var heldUpload: CheckedContinuation<Void, Never>?
    private var uploadAwaited: CheckedContinuation<Void, Never>?
    public func holdUpload() { holdsUpload = true }
    public func uploadIsOnItsWay() async { if heldUpload == nil { await withCheckedContinuation { uploadAwaited = $0 } } }
    public func letUploadGo() { holdsUpload = false; heldUpload?.resume(); heldUpload = nil }
    public func stageFile(session: String, name: String, data: Data) async throws -> StagedFile {
        if holdsUpload { await withCheckedContinuation { heldUpload = $0; uploadAwaited?.resume(); uploadAwaited = nil } }
        try await maybeFail()
        if Int64(data.count) > Self.fileLimit { throw FileTooLarge(limit: Self.fileLimit) }
        if filesThisMessage[session, default: 0] >= StagingLimits.maxFilesPerMessage { throw TooManyFiles(limit: StagingLimits.maxFilesPerMessage) }
        filesThisMessage[session, default: 0] += 1
        chunksReceived += StagingLimits.chunks(of: data).map(\.count)
        let path = "staged/\(session)/\(name)"
        stagedFiles.append(path)
        return StagedFile(path: path, name: name, size: Int64(data.count))
    }
    /// What the library says of the sample's files, by their ids; a test changes it.
    public var keptStates: [String: KeptFile] = Dictionary(uniqueKeysWithValues: SampleData.keptFiles.map { ($0.id, $0) })
    public func setKept(_ file: KeptFile) { keptStates[file.id] = file }
    public private(set) var keptAsked: [[String]] = []
    public func keptFiles(_ ids: [String]) async throws -> [KeptFile] {
        keptAsked.append(ids)
        return ids.map { keptStates[$0] ?? KeptFile(id: $0, state: $0.hasPrefix("o.photo.") ? .ready : .none) }
    }
    /// The small pictures of sent ones, by their id, as the message carries it.
    public var smallPictures: [String: Data] = SampleData.smallPictures
    private var smallFails = false
    public func setSmall(_ id: String, _ picture: Data?, fails: Bool = false) { smallPictures[id] = picture; smallFails = fails }
    /// Bytes a test stages for `replyFile`, keyed `"session#seq#n"`.
    public var replyFileBytes: [String: Data] = [:]
    public private(set) var replyFileRequests: [(session: String, seq: Int64, n: Int)] = []
    public private(set) var attachedRequests: [(session: String, seq: Int64, file: String)] = []
    /// What a file of the library's list is; a test stages it. `pieceSize`: how much one answer brings.
    public var libraryBytes: [String: Data] = [:]
    public var pieceSize = 512 * 1024
    public func setPieces(_ size: Int) { pieceSize = size }
    public func setLibraryBytes(_ id: String, _ data: Data) { libraryBytes[id] = data }
    /// Tests: every file says it is so large.
    private var said: Int64?
    public func setSizes(_ size: Int64?) { said = size }
    public private(set) var pieces: [(at: FileAt, offset: Int64)] = []
    public private(set) var previewsAsked: [String] = []
    public func libraryPreview(_ id: String) async throws -> Data? {
        try await maybeFail()
        previewsAsked.append(id)
        if id == "lake", ProcessInfo.processInfo.arguments.contains("-phoneMedia") { return SampleData.lakePreview }
        if smallFails { throw Failure("off") }
        return libraryBytes[id] ?? SampleData.photo(id) ?? (id.hasPrefix("k.") ? smallPictures[String(id.dropFirst(2))] : nil)
    }
    public func filePiece(_ at: FileAt, offset: Int64) async throws -> FilePiece {
        try await maybeFail()
        pieces.append((at, offset))
        let data: Data
        switch at {
        case .reply(let session, let seq, let n):
            if offset == 0 { replyFileRequests.append((session, seq, n)) }
            if session == "s_tansy", (seq == 8 && n == 0) || (seq == 42 && n == 1) { data = try await sampleFilm() } else { data = replyFileBytes["\(session)#\(seq)#\(n)"] ?? Data("file \(n)".utf8) }
        case .attached(let session, let seq, let file):
            if offset == 0 { attachedRequests.append((session, seq, file)) }
            if keptStates[file]?.state == .deleted { throw EnvironmentRefused(words: "The file was deleted from the library.") }
            data = SampleData.photo(file) ?? Data("attached".utf8)
        case .library(let id):
            // (What a film's sample holds is its still.)
            if libraryItems.first(where: { $0.id == id })?.name.hasSuffix(".mp4") == true { data = try await sampleFilm() }
            else if let had = libraryBytes[id] ?? SampleData.photo(id) { data = had }
            else { data = Data("library \(id)".utf8) }
        }
        let from = min(Int(offset), data.count), to = min(from + pieceSize, data.count)
        return FilePiece(size: said ?? Int64(data.count), bytes: data.subdata(in: from..<to), next: to < data.count ? Int64(to) : nil)
    }
    /// The sample's film, made once: its pieces belong together.
    private var filmed: Data?
    private func sampleFilm() async throws -> Data {
        if let filmed { return filmed }
        let made = try await SampleData.film()
        if let filmed { return filmed }
        filmed = made
        return made
    }
    public var libraryItems = SampleData.libraryShown
    public private(set) var removed: [[String]] = []
    /// The next so many answers come before the list was made: nothing in them, and it is still looked for.
    private var libraryLooks = 0
    public func setLibraryLooks(_ n: Int) { libraryLooks = n }
    public func setLibrary(_ items: [LibraryItem]) { libraryItems = items }
    /// Tests: the next page further back waits on its way.
    private var beforeLibraryPage: (@Sendable () async -> Void)?
    func holdNextLibraryPage(_ hold: @escaping @Sendable () async -> Void) { beforeLibraryPage = hold }
    public func library(_ ask: LibraryAsk, cursor: String?) async throws -> LibraryPage {
        try await maybeFail()
        if cursor != nil, let hold = beforeLibraryPage { beforeLibraryPage = nil; await hold() }
        if libraryLooks > 0 { libraryLooks -= 1; return LibraryPage(items: [], next: nil, asking: true) }
        let words = ask.words.lowercased().split(separator: " ")
        func by(_ i: LibraryItem) -> LibraryAsk.By { i.attached || i.own ? .person : i.session == nil && i.bot != nil ? .bots : .sessions }
        var all = libraryItems.filter { i in
            if let session = ask.session, i.session != session { return false }
            if let on = ask.computer, i.on != on { return false }
            if let origin = ask.origin, (origin == "own") != i.own { return false }
            return words.allSatisfy { i.name.lowercased().contains($0) } && (ask.kinds.isEmpty || ask.kinds.contains(i.kind)) && (ask.by == nil || ask.by == by(i)) && (ask.bot == nil || ask.bot == i.bot)
        }
        switch ask.sort { case .newest: break; case .oldest: all.sort { $0.at < $1.at }; case .name: all.sort { $0.name.localizedStandardCompare($1.name) == .orderedAscending } }
        let from = cursor.flatMap(Int.init) ?? 0, to = min(from + 60, all.count)
        return LibraryPage(items: Array(all[min(from, to)..<to]), next: to < all.count ? String(to) : nil)
    }
    public func librarySpace() async throws -> LibrarySpace { try await maybeFail(); return LibrarySpace(on: "Studio", bytes: 1_240_000_000, waiting: scenario == .readme ? 0 : 2) }
    public func removeFromLibrary(_ files: [String]) async throws {
        try await maybeFail()
        removed.append(files)
        libraryItems.removeAll { !$0.kept.isEmpty && Set($0.kept).isSubset(of: files) }
        for f in files { keptStates[f] = KeptFile(id: f, state: .deleted) }
    }
    public private(set) var botsCreated: [(name: String, model: String?)] = []
    public func newBotOptions() async throws -> NewBotOptions {
        try await maybeFail()
        let models = SampleData.options(for: "moss-code").models.map(\.choice)
        return NewBotOptions(models: models, defaultModel: models.first?.id)
    }
    /// How many bots this phone has made today; the engine allows 5 a day per device and says so in its own words.
    public private(set) var botsMadeToday = 0
    public static let botsPerDay = 5
    public func createBot(name: String, model: String?, instructions: String?) async throws -> Bot {
        // A slow link (`-slowCreate`): the bot is still being made.
        while ProcessInfo.processInfo.arguments.contains("-slowCreate") { try await Task.sleep(for: .milliseconds(200)) }
        try await maybeFail()
        if botsMadeToday >= Self.botsPerDay {
            throw BotCreateRefused(message: "This phone has made \(Self.botsPerDay) bots today, the most a phone may make in a day. Try again tomorrow, or make it on \(SampleData.computerName).")
        }
        botsMadeToday += 1
        let id = "bot_" + String(name.lowercased().filter { $0.isLetter || $0.isNumber }.prefix(12)) + "\(botsCreated.count)"
        let bot = Bot(id: id, name: name, model: model, state: .idle, computer: SampleData.computerName, mainSession: "s_" + id)
        botsCreated.append((name, model))
        if let instructions { withHost { $0.instructions[id] = instructions } }
        botList.append(bot)
        let hello = ChatMessage(id: "\(id)-1", role: .bot, text: "Hello, I am \(name). What would you like to do?", at: clock())
        conversations[bot.mainSession] = [hello]
        let summary = BotSummary(id: id, last: .init(text: hello.text, from: .bot, at: hello.at), unread: false)
        summaryList.append(summary)
        emit(.botChanged(bot)); emit(.botSummaryChanged(summary))
        return bot
    }
    public func runCommand(session: String, command: String) async throws { try await maybeFail(); commandsRun.append(command) }

    // MARK: Watching a tab

    /// What a watch of the tab brings (set by a test; the default is a JPEG stream of three pictures).
    private var tabScript: [TabPiece]?
    public func setTabScript(_ pieces: [TabPiece]?) { tabScript = pieces }
    /// The next watches are over a slow relay (stills only).
    private var relayedWatches = false
    public func setRelayed(_ on: Bool) { relayedWatches = on }
    /// The next watches refuse a take-over.
    private var takeRefused = false
    public func setTakeRefused(_ on: Bool) { takeRefused = on }
    /// The next watches answer a take-over only once `releaseTake()` is called on them.
    private var takeGated = false
    public func setTakeGated(_ on: Bool) { takeGated = on }
    /// The watches started, in order: tests read what each was acknowledged with.
    public private(set) var watches: [FakeTabWatch] = []
    /// A computer that offers no watching (an older engine): the next `watchableTabs` throws.
    public private(set) var offersWatching = true
    public func setOffersWatching(_ on: Bool) { offersWatching = on }

    /// The tabs a test lists; nil: the sample's.
    private var tabs: [ViewableTab]?
    public func setTabs(_ all: [ViewableTab]) { tabs = all }
    /// How many times the tabs were listed.
    public private(set) var watchableCalls = 0
    /// The environments the calls about pages and screens named, in order; "" is the one this phone is connected to. One in `olderPlaces` can't be shown from here.
    public private(set) var placesAsked: [String] = []
    public var olderPlaces: Set<String> = []
    public func setOlderPlaces(_ names: Set<String>) { olderPlaces = names }
    private func reaches(_ on: String?) throws {
        placesAsked.append(on ?? "")
        if let on, olderPlaces.contains(on) { throw ScreenRefused(words: "\(on) can't be shown from here. If it is one of your environments, update MOSS on it.") }
    }
    public func watchableTabs(on: String?) async throws -> [ViewableTab] {
        watchableCalls += 1
        try reaches(on)
        // Not through `maybeFail`: a screen asks this on its own and must not spend a failure meant for another call.
        guard offersWatching else { throw Failure("no such door") }
        if case .unreachable = connection { throw Failure("unreachable") }
        if let on, offPlaces.contains(on) { try await Task.sleep(for: offTakes); throw Failure("not reachable") }
        if let tabs { return tabs }
        if scenario == .work, let openedTab { return [openedTab] }
        return scenario == .browserTab ? [SampleData.alphaTab] : []
    }
    /// The tab's newest picture, by its number; none at first where `setTabPicture(nil)`.
    private var tabStill: TabPicture? = TabPicture(number: 1, jpeg: SampleData.tabJPEG(shade: 0.95, label: "Quarterly report"))
    private var stills: UInt64 = 1
    /// The agent takes a picture of its tab; nil: there is none of the page it is on.
    public func setTabPicture(_ jpeg: Data?) { stills += 1; tabStill = jpeg.map { TabPicture(number: stills, jpeg: $0) } }
    /// An older engine: no single pictures of a tab.
    private var offersPictures = true
    public func setOffersPictures(_ on: Bool) { offersPictures = on }
    /// The next calls about the tab find it closed, or the environment out of reach.
    private var tabProblem: (any Error)?
    public func setTabProblem(_ error: (any Error)?) { tabProblem = error }
    /// What each call for a picture said it had, in order.
    public private(set) var pictureAsks: [UInt64?] = []
    public func tabPicture(id: String, after: UInt64?, on: String?) async throws -> TabPicture? {
        try reaches(on)
        pictureAsks.append(after)
        if let tabProblem { throw tabProblem }
        guard offersPictures else { throw TabPicturesNotOffered() }
        guard (scenario == .browserTab && id == SampleData.alphaTab.id) || (scenario == .work && id == openedTab?.id) else { throw Failure("no such tab") }
        guard let tabStill else { throw TabPageLoading() }
        return tabStill.number == after ? nil : tabStill
    }
    public func watchTab(id: String, on: String?) async throws -> TabWatching {
        try reaches(on)
        try await maybeFail()
        guard (scenario == .browserTab && id == SampleData.alphaTab.id) || (scenario == .work && id == openedTab?.id) else { throw Failure("no such tab") }
        let w = FakeTabWatch(pieces: tabScript ?? SampleData.tabPieces, relayed: relayedWatches)
        w.refusesTake = takeRefused
        if takeGated { w.gateTake() }
        watches.append(w)
        return w
    }
    /// What was pointed at, and what each page was asked to be shown as, in order.
    public private(set) var pointedAt: [PageChoice] = []
    public private(set) var shownAs: [PageDevice?] = []
    /// The page isn't there to be read or resized.
    private var pageAway = false
    public func setPageAway(_ away: Bool) { pageAway = away }
    /// The page went on since it was read.
    private var pageChanged = false
    public func setPageChanged(_ on: Bool) { pageChanged = on }
    public func pointAt(tab: String, on: String?) async throws -> PageReading {
        if pageAway { throw Failure("away") }
        return PageReading(title: "Quarterly report", url: "https://example.com/reports/q3", size: CGSize(width: 640, height: 400), parts: [
            PagePart(at: CGRect(x: 16, y: 24, width: 420, height: 72), kind: "heading", name: "Quarterly report"),
            PagePart(at: CGRect(x: 16, y: 120, width: 600, height: 200), kind: "section", name: ""),
            PagePart(at: CGRect(x: 40, y: 240, width: 160, height: 48), kind: "button", name: "Download"),
        ], picture: SampleData.pageJPEG(CGSize(width: 640, height: 400)))
    }
    public func pointed(tab: String, at choice: PageChoice, on: String?) async throws -> PartWords {
        if pageAway { throw Failure("away") }
        if pageChanged { throw PageChanged() }
        pointedAt.append(choice)
        return PartWords(words: "Download\nas a table", place: "main > section")
    }
    public func showPage(tab: String, stream: String, as device: PageDevice?, on: String?) async throws {
        guard !pageAway, let w = watches.last, w.stream == stream else { throw Failure("away") }
        shownAs.append(device)
        // The page lays out anew: the stream says its size, and a picture comes.
        w.bring(.config(codec: .jpeg, width: device?.width ?? 640, height: device?.height ?? 400, codecString: "jpeg"))
        w.bring(.frame(key: true, timestamp: 9_000 + Int64(shownAs.count), data: SampleData.pageJPEG(CGSize(width: device?.width ?? 640, height: device?.height ?? 400))))
    }
    // MARK: Watching the computer's screen

    /// What a watch of a display brings (set by a test; the default is two still pictures).
    private var screenScript: [TabPiece]?
    public func setScreenScript(_ pieces: [TabPiece]?) { screenScript = pieces }
    /// The next screen watches are over a slow relay (stills only).
    private var screenRelayed = false
    public func setScreenRelayed(_ on: Bool) { screenRelayed = on }
    /// The next screen watches can be watched but not controlled (no control stream).
    private var screenControl = true
    public func setScreenControl(_ on: Bool) { screenControl = on }
    /// A computer whose engine doesn't offer its screen: `computerDisplays` and `watchScreen` throw `ScreenNotOffered`.
    private var offersScreen = true
    public func setOffersScreen(_ on: Bool) { offersScreen = on }
    /// The displays the computer lists, in its order; nil: the sample's.
    private var screenDisplays: [ComputerDisplay]?
    public func setScreenDisplays(_ all: [ComputerDisplay]) { screenDisplays = all }
    /// The computer refuses the next watches in these words (empty: with none).
    private var screenRefusal: String?
    public func setScreenRefusal(_ words: String?) { screenRefusal = words }
    /// The screen watches started, in order: tests read what each was sent and acknowledged.
    public private(set) var screenWatches: [FakeScreenWatch] = []

    public func computerDisplays(on: String?) async throws -> ComputerDisplays {
        try reaches(on)
        guard offersScreen else { throw ScreenNotOffered() }
        try await maybeFail()
        if scenario == .everything || scenario == .computer { return await MainActor.run { ComputerDisplays(displays: [FakeMac.own.display]) } }
        guard scenario == .screenShare else { return ComputerDisplays(displays: [], reason: "screen control is not on this environment yet") }
        return ComputerDisplays(displays: screenDisplays ?? FakeScreenSamples.shared, away: FakeScreenSamples.away)
    }
    /// What the phone named with each watch.
    public private(set) var screenCodecs: [[ScreenCodec]] = []
    public func watchScreen(display: UInt32, codecs: [ScreenCodec], on: String?) async throws -> ScreenWatching {
        screenCodecs.append(codecs)
        try reaches(on)
        guard offersScreen else { throw ScreenNotOffered() }
        try await maybeFail()
        if let words = screenRefusal ?? (FakeScreenSamples.kind == "refused" ? FakeScreenSamples.refusal : nil) { throw ScreenRefused(words: words) }
        if scenario == .everything || scenario == .computer, let w = await MainActor.run(body: { FakeMac.with(id: display).map(FakeMacWatch.init) }) { return w }
        guard scenario == .screenShare, (screenDisplays ?? FakeScreenSamples.shared).contains(where: { $0.id == display }) else { throw Failure("no such display") }
        let w = FakeScreenWatch(pieces: screenScript ?? FakeScreenSamples.pieces(of: display), cursor: FakeScreenSamples.cursorEvents(relayed: screenRelayed), relayed: screenRelayed, canControl: screenControl,
                                // In the app, not in a test: what is copied there is a sample, so that copying can be seen.
                                copies: ProcessInfo.processInfo.arguments.contains("-screen") ? "The numbers from the sheet" : nil)
        screenWatches.append(w)
        return w
    }

    /// The switch scenario's second question has taken the first one's place.
    private var switched = false
    private var switchArmed = false
    public func pendingQuestion(session: String) async throws -> AskQuestion? {
        // The project sample uses c5 for its lead. The tall standalone question belongs to the ordinary c5 sample.
        if scenario == .projects && session == "c5" { return nil }
        if scenario == .branches { return nil }
        try await maybeFail()
        if scenario == .codeNested, session == "c1" { return answeredQuestions.contains(SampleData.nestedQuestion.callId) ? nil : SampleData.nestedQuestion }
        if scenario == .codePlan, session == "c1" { return answeredQuestions.contains(SampleData.plan.callId) ? nil : SampleData.plan }
        if scenario == .questionSwitch, session == SampleData.bots[0].mainSession {
            if !switchArmed {
                switchArmed = true
                // Long enough for a loaded runner to launch, show it and tap an option first (a test waits for the switch).
                Task { try? await Task.sleep(for: .seconds(45)); await self.switchQuestion(session) }
            }
            let q = switched ? SampleData.switchedQuestion : SampleData.fourOptionQuestion
            return answeredQuestions.contains(q.callId) ? nil : q
        }
        guard let q = SampleData.questions[asksNow && Self.spokenIn.contains(session) ? "c4" : session], !answeredQuestions.contains(q.callId) else { return nil }
        return q
    }
    private static func asked(_ q: AskQuestion, _ state: AskedQuestion.State, at: Int64) -> ChatMessage {
        ChatMessage(id: q.callId, role: .question, text: q.text, at: at, question: AskedQuestion(callId: q.callId, parts: q.questions.map { .init(header: $0.header, text: $0.text, options: $0.options.map(\.label)) }, state: state))
    }
    public func answerQuestion(session: String, question: AskQuestion, answers: [String: String]) async throws {
        try await maybeFail()
        answeredQuestions.insert(question.callId)
        questionsAnswered.append((session, answers))
        // A bot's goes on in its conversation: the question as it was asked, the person's answer, and what the bot says to it.
        guard let bot = botList.first(where: { $0.mainSession == session }) else { return }
        let given = QuestionAnswer.shown(asked: question.questions.map(\.text), given: answers.map { .init(question: $0.key, answer: $0.value) }, skipped: false)
        var said = ChatMessage(id: question.callId + "-answer", role: .user, text: QuestionAnswer.words(given), at: clock(), answersQuestion: question.callId)
        said.answers = given; said.answersQuestionText = question.text
        // Asked before in the conversation: that row is settled. Else it comes now, as it was asked.
        if let there = conversations[session]?.firstIndex(where: { $0.question?.callId == question.callId }) {
            conversations[session]![there].question?.state = .answered
            emit(.questionResolved(subject: session, callId: question.callId, state: .answered, given: given))
        } else { let asked = Self.asked(question, .answered, at: clock()); conversations[session, default: []].append(asked); emit(.message(subject: session, asked)) }
        conversations[session, default: []].append(said); emit(.message(subject: session, said))
        emit(.questionChanged(subject: session))
        statusLines[session] = "\(bot.name) is thinking"
        emit(.statusLine(subject: session, line: statusLines[session]!))
        Task {
            // (`-thinks 15`: so long that a test can look at the bubble.)
            let thinks = UserDefaults.standard.double(forKey: "thinks")
            try? await Task.sleep(for: .seconds(thinks > 0 ? thinks : 2.5))
            let reply = ChatMessage(id: question.callId + "-reply", role: .bot, text: "Got it, I'll take care of it now.", at: clock())
            conversations[session, default: []].append(reply)
            // (As the engine does: the answer, and then that the turn is over.)
            statusLines[session] = nil
            emit(.message(subject: session, reply))
            emit(.statusLine(subject: session, line: nil))
        }
    }
    /// The second question takes the first one's place, and the stream says so.
    public func switchQuestion(_ session: String) {
        switched = true
        emit(.questionChanged(subject: session))
    }
    public private(set) var questionsSkipped: [String] = []
    public func skipQuestion(session: String, question: AskQuestion) async throws {
        try await maybeFail()
        answeredQuestions.insert(question.callId)
        questionsSkipped.append(question.callId)
    }
    /// The question is closed on another device (answered or skipped there): it leaves, and the event says so.
    public func closeQuestionElsewhere(session: String, callId: String) {
        answeredQuestions.insert(callId)
        emit(.questionChanged(subject: session))
    }

    public func stop(session: String) async throws {
        try await maybeFail()
        try once("The turn is being handed to another environment.")
        stopped.append(session)
        statusLines[session] = nil
        let m = ChatMessage.interrupted(id: "stop-\(stopped.count)", at: clock())
        conversations[session, default: []].append(m)
        emit(.message(subject: session, m))
        emit(.statusLine(subject: session, line: nil))
    }

    /// The status line a subject shows now, as the first `events()` snapshot would tell it.
    public func statusLine(for session: String) -> String? { statusLines[session] }

    /// Ends the running turn of a session with a reply.
    public func finishTurn(session: String, reply: String = "Understood. I will take care of it.") {
        statusLines[session] = nil
        let isBot = botList.contains { $0.mainSession == session }
        let m = ChatMessage(id: "reply-\(conversations[session]?.count ?? 0)", role: isBot ? .bot : .agent, text: reply, at: clock())
        conversations[session, default: []].append(m)
        emit(.message(subject: session, m))
        emit(.statusLine(subject: session, line: nil))
    }

    // MARK: Cards

    /// The cards this client handed out, by id: the engine answers only from the card the app drew, never from an id alone.
    private var delivered: [String: Card] = [:]
    public func cards() async throws -> [Card] {
        try await maybeFail()
        for c in cardList { delivered[c.id] = c }
        return cardList
    }
    /// The checkboxes each answer carried, by card id.
    public private(set) var answeredChildren: [String: [String]] = [:]
    public func answer(card: Card, option: CardOption, children: [String]) async throws {
        try await maybeFail()
        guard delivered[card.id] == card, card.options.contains(option) else { throw Failure("that is not a card this client delivered") }
        // Only the card's own checkboxes, as the engine checks.
        guard children.allSatisfy({ id in (card.children ?? []).contains { $0.id == id } }) else { throw Failure("a checkbox the card doesn't have") }
        answeredChildren[card.id] = children
        if answeredElsewhereIDs.contains(card.id) { cardList.removeAll { $0.id == card.id }; throw CardAnswerError.answeredElsewhere }
        if card.expiresAt <= clock() { throw CardAnswerError.expired }
        guard cardList.contains(where: { $0.id == card.id }) else { throw CardAnswerError.answeredElsewhere }
        answered.append((card.id, option.id))
        cardList.removeAll { $0.id == card.id }
        if let asked = hostCards.removeValue(forKey: card.id), option.kind == .approve { withHost { $0.approved(asked.method, asked.params) } }
        emit(.cardResolved(id: card.id))
        if scenario == .projects, let id = card.session, let i = sessionList.firstIndex(where: { $0.id == id }) {
            sessionList[i].needsYou = nil
            sessionList[i].updatedAt = clock()
            emit(.sessionChanged(sessionList[i]))
        }
    }

    /// Raises a card as if the computer had just asked.
    public func raise(_ card: Card) {
        cardList.append(card)
        delivered[card.id] = card
        emit(.cardRequested(card))
    }

    public func shows(_ card: Card, in app: PhoneApp) async -> Bool {
        // One that is neither a bot's nor a session's: both apps show it, as the real client does.
        guard otherAppInstalled, hostCards[card.id] == nil, card.bot != nil || card.session != nil else { return true }
        return (card.bot != nil) == (app == .moss)
    }
    /// Whether the other phone app is on this phone; when it is not, each app shows every pending card.
    public func setOtherAppInstalled(_ installed: Bool) { otherAppInstalled = installed }

    // MARK: Starting a session

    /// What was asked of which environment, and the words another one refuses a start in.
    public private(set) var asked: [String?] = []
    private var refusal: String?
    func refuseStarts(_ words: String?) { refusal = words }
    /// Starts happen on an environment that can't be reached: what is said, and nothing in the list yet.
    private var away: String?
    func startAway(_ words: String?) { away = words }
    public func backends(on computer: String?) async throws -> [AgentBackend] {
        try await maybeFail()
        asked.append(computer)
        // For tests (`-slowStart`): an environment that takes its time.
        if ProcessInfo.processInfo.arguments.contains("-slowStart") { try await Task.sleep(for: .seconds(3)) }
        return SampleData.backends.map { AgentBackend(id: $0.id, name: $0.name, canOrchestrate: true, branches: $0.branches, sideChats: $0.sideChats) }
    }
    public func startOptions(backend: String, on computer: String?) async throws -> BackendOptions {
        try await maybeFail()
        return SampleData.options(for: backend)
    }
    public func recentStart() async throws -> RecentStart { try await maybeFail(); return recent }
    private var recent = SampleData.recentStart
    public private(set) var started: [StartRequest] = []
    public func startDirectory(on computer: String, root: String?) async throws -> StartDirectory {
        guard scenario == .work else { throw SessionPanelUnavailable() }
        let home = "home/\(computer)"
        if let root, root != home {
            return StartDirectory(root: root, name: "shop", parent: home, folders: [], more: false,
                                  git: .init(repository: "shop", branch: "main", branches: [.init(name: "main"), .init(name: "release")]))
        }
        return StartDirectory(root: home, name: computer, folders: [.init(root: home + "/shop", name: "shop", repository: true, branch: "main")], more: false)
    }
    public func repositories(on computer: String, refresh: Bool) async throws -> StartRepositories {
        guard scenario == .work else { throw SessionPanelUnavailable() }
        return StartRepositories(signedIn: true, repositories: [.init(repo: "sample/shop"), .init(repo: "sample/tools", root: "home/\(computer)/tools")], more: false)
    }
    private var clones: [String: String] = [:]
    public func clone(on computer: String, repo: String) async throws -> String {
        try once("GitHub knows no such repository.")
        let id = UUID().uuidString
        clones[id] = repo
        return id
    }
    public func cloneStatus(on computer: String, id: String) async throws -> RepositoryClone {
        guard let repo = clones[id] else { return RepositoryClone(state: "stopped") }
        // (Then it is at it until it is stopped.)
        if Self.refusesOnce { return RepositoryClone(state: "running", step: "downloading", percent: 45) }
        let name = String(repo.split(separator: "/").last ?? "")
        return RepositoryClone(state: "done", folder: .init(root: "home/\(computer)/MOSS/\(name)", name: name, repository: true))
    }
    public func stopClone(on computer: String, id: String) async throws { try once("It is writing its last files."); clones[id] = nil }
    public func startSession(_ request: StartRequest) async throws -> String {
        try await maybeFail()
        if let refusal { throw EnvironmentRefused(words: refusal) }
        let root = request.chat ? "home/chats/c\(101 + started.count)-7f3a" : request.root.trimmingCharacters(in: .whitespaces)
        if request.chat ? !request.root.isEmpty || request.backend != AgentLook.mossCode : root.isEmpty || root.contains("..") || root.hasPrefix("home/.moss") || root == ".moss" { throw StartError.folderRefused }
        started.append(request)
        let id = "c\(100 + started.count)"
        if let away { throw StartedElsewhere(session: id, words: away) }
        let row = SessionRow(id: id, computer: request.computer, title: request.chat ? nil : request.projectName ?? "New session",
                             status: request.projectName == nil ? .starting : .ready, startedAt: clock(), updatedAt: clock(),
                             backend: request.backend, model: request.model, root: root,
                             codingProject: request.projectName.map { CodingProject(id: id, name: $0) }, chat: request.chat)
        sessionList.append(row)
        conversations[id] = []
        // A chat's start is not kept, as on an environment.
        if request.chat { emit(.sessionChanged(row)); return id }
        recent.last = .init(backend: request.backend, model: request.model, effort: request.effort)
        recent.byBackend.removeAll { $0.backend == request.backend }
        recent.byBackend.insert(recent.last!, at: 0)
        recent.roots.removeAll { $0 == root }
        recent.roots.insert(root, at: 0)
        emit(.sessionChanged(row))
        return id
    }

    public func finishProject(session: String) async throws {
        try await maybeFail()
        guard sessionList.contains(where: { $0.id == session && $0.isProjectLead }) else { throw SessionEditUnavailable() }
        for i in sessionList.indices where sessionList[i].codingProject?.id == session {
            sessionList[i].codingProject = nil
            if sessionList[i].id == session { sessionList[i].status = .stopped }
            emit(.sessionChanged(sessionList[i]))
        }
    }

    // MARK: Tab bar: icons, live sessions, the link dropping and coming back

    /// `setSessionIcon` calls, in order.
    public private(set) var iconCalls: [(session: String, icon: String?)] = []
    /// The sessions whose newest page was read (`history`), in order: a conversation read once is not read again.
    public private(set) var historyCalls: [String] = []
    /// Each time the link came back: the sessions followed again, each from the last event the phone had seen in it.
    public private(set) var attachPasses: [[(session: String, since: Int)]] = []
    public private(set) var networkChangedCount = 0
    /// What the link says of its tries (`linkReach`), when a test sets it.
    private var reach: LinkReach?
    public func setReach(_ r: LinkReach?) { reach = r }
    public func linkReach() async -> LinkReach {
        if let reach { return reach }
        return await connectionState() == .connected ? .up : .cantReach
    }
    /// The environment that answers when the one in use doesn't (`goToOneThatAnswers`), when a test sets it: asked for once.
    private var answering: PairedComputer?
    public func setAnswering(_ c: PairedComputer?) { answering = c }
    public func goToOneThatAnswers() async -> PairedComputer? {
        switch await linkReach() { case .up, .trying: return nil; default: break }
        defer { answering = nil }
        return answering
    }
    private var seqs: [String: Int] = [:]
    private var followedSeq: [String: Int] = [:]
    private var followOrder: [String] = []
    private var linkDown = false
    private var missed: [(session: String, seq: Int, event: EngineEvent)] = []

    /// What the bar asked to keep live (the last list), and the sessions it let go of.
    public private(set) var kept: [String] = []
    public private(set) var stoppedFollowing: [String] = []
    public func keepFollowing(_ sessions: [String]) async { kept = sessions }
    public func stopFollowing(session: String) async {
        guard !kept.contains(session) else { return }
        stoppedFollowing.append(session)
        followOrder.removeAll { $0 == session }
        followedSeq[session] = nil
    }

    /// The calls to `setSessionLevel`, in order; and whether this fake plays an older engine that refuses it from a phone.
    public private(set) var levelCalls: [(session: String, level: String, confirmed: Bool)] = []
    public private(set) var olderEngine = false
    public struct FakeRefusal: Error {}
    public func setOlderEngine(_ on: Bool) { olderEngine = on }
    public func setSessionLevel(session: String, level: String, confirmed: Bool) async throws -> LevelChange {
        try await maybeFail()
        if olderEngine { throw LevelNotOffered() }
        if level.hasSuffix("automatic") && !confirmed { throw FakeRefusal() }   // the engine refuses fully automatic without the phone's confirmation
        levelCalls.append((session, level, confirmed))
        guard let i = sessionList.firstIndex(where: { $0.id == session }) else { return LevelChange() }
        // Lowering applies at once; raising, while a turn runs, at the turn's end (the engine's `applies`).
        let order = PermissionLevel.allCases.map(\.level)
        let raised = (order.firstIndex(of: level) ?? 0) > (order.firstIndex(of: sessionList[i].level ?? "") ?? 0)
        sessionList[i].level = level == PermissionLevel.plan.level ? "plan:\(sessionList[i].level ?? "ask-risky")" : level
        emit(.sessionChanged(sessionList[i]))
        return LevelChange(appliesWhenTurnEnds: raised && statusLines[session] != nil)
    }

    public func setSessionIcon(session: String, icon: String?) async throws {
        try await maybeFail()
        iconCalls.append((session, icon))
        guard let i = sessionList.firstIndex(where: { $0.id == session }) else { return }
        sessionList[i].icon = icon
        emit(.sessionChanged(sessionList[i]))
    }
    /// Another device gave the session an icon: only the event comes.
    public func setIconElsewhere(session: String, icon: String?) {
        guard let i = sessionList.firstIndex(where: { $0.id == session }) else { return }
        sessionList[i].icon = icon
        emit(.sessionChanged(sessionList[i]))
    }
    /// Replaces the sessions (a test's many sessions on several computers); each gets an empty conversation.
    public func setSessions(_ rows: [SessionRow]) {
        sessionList = rows
        for r in rows where conversations[r.id] == nil { conversations[r.id] = [] }
    }
    /// A session changed on the computer (it started running, finished): the list and the event.
    public func changeSession(_ row: SessionRow) {
        if let i = sessionList.firstIndex(where: { $0.id == row.id }) { sessionList[i] = row } else { sessionList.append(row); conversations[row.id] = conversations[row.id] ?? [] }
        emit(.sessionChanged(row))
    }
    /// A message happens in a session (the agent's reply, say). While the link is down it is kept until the phone is back.
    public func inject(session: String, text: String, id: String) {
        let m = ChatMessage(id: id, role: .agent, text: text, at: clock())
        conversations[session, default: []].append(m)
        seqs[session, default: 0] += 1
        let seq = seqs[session] ?? 0
        if linkDown { missed.append((session, seq, .message(subject: session, m))); return }
        emit(.message(subject: session, m))
        if followedSeq[session] != nil { followedSeq[session] = seq }
    }
    /// Tests: how the link stands, with nothing told.
    public func setLink(_ state: ConnectionState) { connection = state }
    /// The link goes (the app was put away): events still happen on the computer but are not heard.
    public func dropLink() {
        linkDown = true
        connection = .unreachable(since: clock())
        emit(.connection(connection))
    }
    /// The phone is back and dials again: every followed session is followed again from the last event the phone had
    /// seen in it, in one pass, and what was missed is replayed in order.
    public func networkChanged() async {
        networkChangedCount += 1
        if !holdsDial { comeBack() }
    }
    /// The phone's dial is heard but the computer answers only when the test says so (`comeBack`): the link stays down meanwhile.
    public private(set) var holdsDial = false
    public func setHoldsDial(_ v: Bool) { holdsDial = v }
    /// The computer answers the phone's dial: the link is back.
    public func comeBack() {
        guard linkDown else { return }
        linkDown = false
        connection = .connected
        var pass: [(session: String, since: Int)] = []
        for s in followOrder {
            let since = followedSeq[s] ?? 0
            pass.append((s, since))
            for m in missed where m.session == s && m.seq > since { emit(m.event) }
            followedSeq[s] = seqs[s] ?? since
        }
        attachPasses.append(pass)
        missed = []
        emit(.connection(.connected))
    }

    // MARK: Settings list

    public func setOlderSettings(_ older: Bool) { olderSettings = older }
    public func setSettingsEnvironments(_ list: [SettingsComputerList]) { settingsEnvironments = list }
    public func setSettingsChoices(_ list: String, _ choices: [SettingChoice], more: Bool = false) {
        settingsChoicesByList[list] = choices
        if more { openLists.insert(list) } else { openLists.remove(list) }
    }
    public func setNextSettingsRefusal(_ words: String?) { nextSettingsRefusal = words }
    /// `-linkAway`: the link goes once the card is there, and is back a moment after something was typed.
    private var linkGoes = ProcessInfo.processInfo.arguments.contains("-linkAway")
    public func secretPending() async throws -> [PrivatePrompt] {
        guard connection == .connected else { throw PrivateEntryUnavailable() }
        if linkGoes {
            linkGoes = false
            Task {
                try? await Task.sleep(for: .seconds(1))
                setConnection(.unreachable(since: clock()))
                await waitForEntry()
                try? await Task.sleep(for: .seconds(3))
                setConnection(.connected)
            }
        }
        return privatePrompts
    }
    public func setPrivatePrompts(_ prompts: [PrivatePrompt]) {
        privatePrompts = prompts
        emit(.secretPromptsChanged)
    }
    public func secretSubmit(_ prompt: PrivatePrompt, value: String) async throws -> Bool {
        guard privatePrompts.contains(prompt), !value.isEmpty, value.utf16.count <= 8192,
              let session = botList.first(where: { $0.id == prompt.bot })?.mainSession else { return false }
        let row = ChatMessage.receipt(id: prompt.id, name: prompt.name, at: SampleData.ago(0))
        conversations[session, default: []].append(row)
        emit(.message(subject: session, row))
        setPrivatePrompts(privatePrompts.filter { $0.id != prompt.id })
        return true
    }
    public func secretRefuse(_ prompt: PrivatePrompt) async throws -> Bool {
        setPrivatePrompts(privatePrompts.filter { $0.id != prompt.id })
        return true
    }

    /// Tests and pictures: what an unlock card needs, the password it takes, and what was sent for it (never the password).
    private var unlockable: [String: UnlockAbout] = [:]
    private var unlockPassword = ""
    public private(set) var unlockEntries: [String] = []
    public func setUnlock(_ card: String, _ about: UnlockAbout?, password: String = "") { unlockable[card] = about; unlockPassword = password }
    public func unlockAbout(card: String) async throws -> UnlockAbout? { unlockable[card] }
    public func unlockEnter(card: String, about: UnlockAbout, password: String) async throws -> String? {
        guard unlockable[card] == about else { throw PrivateEntryUnavailable() }
        unlockEntries.append(card)
        return password == unlockPassword ? nil : "That isn't \(about.computer)'s password. Nothing was typed."
    }

    private var knowsOthers = true
    /// Tests: an older MOSS, that answers with its own plugins whoever is asked for.
    public func setKnowsOthers(_ knows: Bool) { knowsOthers = knows }
    /// Tests: whether another environment can be reached.
    public func setOnline(_ computer: String, _ online: Bool) { if let i = settingsEnvironments.firstIndex(where: { $0.computer == computer }) { settingsEnvironments[i].online = online } }
    /// Tests: an older MOSS that doesn't know what else can start a routine.
    public func setKnowsStarts(_ knows: Bool) { withHost { $0.knowsStarts = knows } }
    /// Tests: a service a routine can wait for is connected, wherever that was done.
    public func connectService(_ plugin: String) { withHost { $0.connected.insert(plugin) } }
    /// Tests: an older MOSS that keeps these pages to its own window.
    public func setHostPagesOffered(_ offered: Bool) { hostPagesOffered = offered }
    /// Tests: an older MOSS that shows a bot's instructions to a phone and takes no change of them.
    public func keepInstructions() { withHost { $0.keepsInstructions = true } }
    @discardableResult
    private func withHost<T>(_ there: String? = nil, _ work: (inout FakeHostSettings) throws -> T) rethrows -> T {
        let key = (activeHostID ?? "") + (there.map { "|" + $0 } ?? "")
        var state = hostStates[key] ?? .sample(there ?? paired?.name ?? SampleData.computerName, now: clock())
        if hostStates[key] == nil, scenario == .connectToken || scenario == .connectTokenKept || (scenario == .connectThere && there != nil) {
            var github = FakeHostSettings.github
            if scenario == .connectTokenKept { github.missing = nil }
            state.plugins = state.plugins.map { $0.id == "moss/slack" ? FakeHostSettings.slack : $0 } + [github, FakeHostSettings.meta, .init(id: "moss/mac-calendar", name: "Apple Calendar", enabled: false, state: "off", macAsks: true)]
        }
        if hostStates[key] == nil, scenario == .claudeOnGoogle { state.plugins.append(FakeHostSettings.claudeOnGoogle) }
        defer { hostStates[key] = state }
        return try work(&state)
    }
    public func host<A: Sendable>(_ request: HostRequest<A>) async throws -> A {
        if lateAnswer == request.method {
            lateAnswer = nil
            let answer = try await host(request)
            answerHeld = true
            while answerHeld { try await Task.sleep(for: .milliseconds(20)) }
            return answer
        }
        if !refusedRead, ProcessInfo.processInfo.arguments.contains("-listRefused"),
           request.method == "tool.permissions" || (request.method == "plugin.auth.list" && request.params.contains("mistral")) {
            refusedRead = true
            throw SettingsRefused(words: "That list is busy.")
        }
        if request.method == "account.status" && busy("account", "-readsRefused") || request.method == "reads.list" && busy("pages", "-pagesRefused") { throw SettingsRefused(words: "That list is busy.") }
        if ["secret.saved", "notify.mutes", "plugin.grant.list"].contains(request.method), readsOnce(request.method) { throw SettingsRefused(words: "That list is busy.") }
        if request.method == "settings.saveFile", ProcessInfo.processInfo.arguments.contains("-saveWhileTyping") { await waitForTyping() }
        while hostHeld { try await Task.sleep(for: .milliseconds(20)) }
        try await maybeFail()
        if let words = Self.hostRefusals[request.method] {
            do { try once(words) } catch let e as EnvironmentRefused { throw SettingsRefused(words: e.words) }
        }
        if request.method == "command.list" {
            let list = #"{"commands":[{"name":"tests.run"},{"name":"review.diff","args":{"type":"object","properties":{"range":{"type":"string"}},"required":["range"]}}]}"#
            return try request.answer(list, visible: { $0 })
        }
        if request.method == "command.run" {
            let params = try JSONSerialization.jsonObject(with: Data(request.params.utf8)) as? [String: Any]
            guard let name = params?["name"] as? String else { throw SessionPanelUnavailable() }
            hostCalls.append((request.method, request.params))
            commandsRun.append(name)
            return try request.answer(name == "review.diff" ? #"{"result":{"text":"Reviewed"}}"# : #"{"result":null}"#, visible: { $0 })
        }
        if ["bot.figure", "bot.figureRead"].contains(request.method) {
            hostCalls.append((request.method, request.params))
            // An environment from before characters knows neither call.
            guard let character else { throw HostSettingsNotOffered() }
            guard let bot = PageRules.json(request.params)?["bot"] as? String, characterOf == bot else { return try request.answer("{}", visible: { $0 }) }
            return try request.answer(character.answer(request.method, request.params) ?? "{}", visible: { $0 })
        }
        if olderSettings || !hostPagesOffered { throw HostSettingsNotOffered() }
        // `-instructionsLost`: the first read of a bot's instructions doesn't get through.
        if request.method == "bot.instructions.get", instructionsLost { instructionsLost = false; throw Failure("lost") }
        hostCalls.append((request.method, request.params))
        if ["bot.remove", "bot.archived", "bot.restore"].contains(request.method) {
            let params = try JSONSerialization.jsonObject(with: Data(request.params.utf8)) as? [String: Any]
            let id = params?["id"] as? String ?? ""
            let reply: [String: Any]
            switch request.method {
            case "bot.remove":
                guard let index = botList.firstIndex(where: { $0.id == id }) else { throw NotSaved() }
                archivedBots[id] = (botList.remove(at: index), summaryList.first { $0.id == id })
                summaryList.removeAll { $0.id == id }
                emit(.botRemoved(id: id))
                reply = ["ok": true]
            case "bot.restore":
                guard let (bot, summary) = archivedBots.removeValue(forKey: id) else { throw NotSaved() }
                botList.append(bot)
                emit(.botChanged(bot))
                if let summary { summaryList.append(summary); emit(.botSummaryChanged(summary)) }
                reply = ["bot": ["id": id, "name": bot.name]]
            default:
                reply = ["bots": archivedBots.values.map { ["id": $0.0.id, "name": $0.0.name] }]
            }
            return try request.answer(String(decoding: JSONSerialization.data(withJSONObject: reply), as: UTF8.self), visible: { $0 })
        }
        if ["routine.edit", "routine.create"].contains(request.method), request.params.contains(#""trigger""#) { while checksHeld { try await Task.sleep(for: .milliseconds(20)) } }
        // A plugin's panel: a tab of the environment's own, with the sample page's pictures.
        if request.method == "session.pluginPanels" {
            return try request.answer(#"{"panels":[{"id":"mcp-board#board","title":"Task board","plugin":"mcp-board"},{"id":"mcp-notes#notes","title":"Notes","plugin":"mcp-notes"}]}"#, visible: { $0 })
        }
        if request.method == "session.openPluginPanel" {
            let asked = (try? JSONSerialization.jsonObject(with: Data(request.params.utf8))) as? [String: Any]
            let title = asked?["panel"] as? String == "mcp-notes#notes" ? "Notes" : "Task board"
            openedTab = ViewableTab(id: "sample-panel-" + title, computer: "Studio", owner: .other, title: title, url: "")
            return try request.answer(#"{"tab":{"id":"sample-panel-\#(title)","computer":"Studio","title":"\#(title)","viewport":{"width":\#(asked?["width"] ?? 390),"height":\#(asked?["height"] ?? 600)},"heldByUser":false}}"#, visible: { $0 })
        }
        // These calls may name another environment, which answers them itself.
        let named = ["plugin.list", "plugin.setEnabled", "plugin.auth.list", "account.status", "account.signIn", "account.signOut", "settings.file", "settings.saveFile"].contains(request.method)
            ? ((try? JSONSerialization.jsonObject(with: Data(request.params.utf8))) as? [String: Any])?["computer"] as? String : nil
        let there = knowsOthers && named != paired?.name ? named : nil
        if let there, settingsEnvironments.first(where: { $0.computer == there })?.online != true { throw SettingsRefused(words: "\(there) can't be reached now. Try again when it is back.") }
        let answer: FakeHostSettings.Answer
        do { answer = try withHost(there) { try $0.answer(request.method, request.params, says: knowsOthers ? named : nil) } }
        catch let e as FakeHostSettings.Refused { throw SettingsRefused(words: e.words) }
        switch answer {
        case .json(let json): return try request.answer(json, visible: { $0 })
        case .card(let fields):
            let id = "card_sett\(hostCalls.count)"
            hostCards[id] = (request.method, request.params)
            raise(Card(id: id, kind: "change", computer: paired?.name ?? SampleData.computerName, origin: "user", issuedAt: clock(), expiresAt: clock() + 600_000,
                       hash: String(repeating: "a", count: 64), fields: fields,
                       options: [CardOption(id: "approve", kind: .approve, label: "Allow"), CardOption(id: "deny", kind: .deny, label: "Deny")]))
            return try request.answer(#"{"applied":false,"card":"\#(id)"}"#, visible: { $0 })
        }
    }
    public func saveSecret(name: String, purpose: String, value: String) async throws {
        while hostHeld { try await Task.sleep(for: .milliseconds(20)) }
        guard hostPagesOffered, SavedSecret.named(name), !value.isEmpty else { throw NotSaved() }
        typedValuesTaken += 1
        withHost { $0.secrets.removeAll { $0.name == name }; $0.secrets.append((name, purpose, nil)) }
    }
    /// Tests: an older MOSS, that takes no key for a setting.
    public func setTakesKeys(_ takes: Bool) { takesKeys = takes }
    public func saveSettingKey(computer: String, id: String, value: String?) async throws -> SettingsEntry {
        guard takesKeys else { throw KeyNeedsUpdate() }
        do { try await maybeFail() } catch { throw NotSaved() }
        guard let ci = settingsEnvironments.firstIndex(where: { $0.computer == computer && $0.online }), let ei = settingsEnvironments[ci].entries.firstIndex(where: { $0.id == id }),
              settingsEnvironments[ci].entries[ei].kind == "secret", settingsEnvironments[ci].entries[ei].change == .yes else { throw NotSaved() }
        if value != nil { typedValuesTaken += 1 }
        settingsEnvironments[ci].entries[ei].set = value != nil
        settingsEnvironments[ci].entries[ei].asOf = clock()
        if id == "plugin:moss/github.token" { withHost(computer == paired?.name ? nil : computer) { s in if let i = s.plugins.firstIndex(where: { $0.id == "moss/github" }) { s.plugins[i].missing = value == nil ? "Token" : nil } } }
        emit(.settingsChanged(computer: computer, ids: [id]))
        return settingsEnvironments[ci].entries[ei]
    }
    public func saveProviderKey(plugin: String, index: Int, key: String) async throws -> Bool {
        guard hostPagesOffered, !key.isEmpty else { throw NotSaved() }
        typedValuesTaken += 1
        withHost { s in if let i = s.plugins.firstIndex(where: { $0.id == plugin }), s.plugins[i].keys.indices.contains(index) { s.plugins[i].keys[index].stored = true } }
        return true
    }

    public func providerBrowser(plugin: String, index: Int) async throws -> URL? {
        guard hostPagesOffered, index == 1 else { throw NotSaved() }
        withHost { s in if let i = s.plugins.firstIndex(where: { $0.id == plugin && $0.savedKey }) { s.plugins[i].keys[0].stored = true } }
        return nil
    }

    public func emitSettingsChanged(computer: String, ids: [String]) { emit(.settingsChanged(computer: computer, ids: ids)) }

    /// How often a page of settings read the list as one that is open.
    public private(set) var settingsLooks = 0
    public func settingsLook() async throws -> [SettingsComputerList] {
        settingsLooks += 1
        return try await settingsList(computer: nil)
    }
    public func settingsList(computer: String?) async throws -> [SettingsComputerList] {
        if scenario == .settingsWait { try await Task.sleep(for: .seconds(3600)) }
        if scenario == .settingsOff { throw Failure("off") }
        if refuseSettingsList { refuseSettingsList = false; throw SettingsRefused(words: "Settings are busy.") }
        try await maybeFail()
        if olderSettings { throw SettingsNotOffered() }
        if let computer { return settingsEnvironments.filter { $0.computer == computer } }
        return settingsEnvironments
    }

    public func settingsChoices(computer: String, list: String) async throws -> SettingChoices {
        try await maybeFail()
        if olderSettings { throw SettingsNotOffered() }
        settingsChoicesCalls.append((computer, list))
        if let refusal = nextSettingsRefusal { nextSettingsRefusal = nil; throw SettingsRefused(words: refusal) }
        guard let env = settingsEnvironments.first(where: { $0.computer == computer }) else {
            throw SettingsRefused(words: "\(computer) wasn't found")
        }
        guard env.online else { throw SettingsRefused(words: "\(computer) is offline") }
        return SettingChoices(settingsChoicesByList[list] ?? [], more: openLists.contains(list))
    }

    public func settingsSet(computer: String, id: String, value: SettingValue, confirmed: Bool) async throws -> SettingsEntry {
        if id == ShardDesign.setting, ProcessInfo.processInfo.arguments.contains("-shardRefused") { throw SettingsRefused(words: "That design is unavailable.") }
        if let act = beforeSetting { beforeSetting = nil; await act() }
        try await maybeFail()
        if olderSettings { throw SettingsNotOffered() }
        if let refusal = nextSettingsRefusal { nextSettingsRefusal = nil; throw SettingsRefused(words: refusal) }
        guard let ci = settingsEnvironments.firstIndex(where: { $0.computer == computer }) else {
            throw SettingsRefused(words: "\(computer) wasn't found")
        }
        guard settingsEnvironments[ci].online else {
            throw SettingsRefused(words: "\(computer) is offline")
        }
        guard let ei = settingsEnvironments[ci].entries.firstIndex(where: { $0.id == id }) else {
            throw SettingsRefused(words: "There is no setting \(id) on \(computer)")
        }
        var entry = settingsEnvironments[ci].entries[ei]
        switch entry.change {
        case .no:
            throw SettingsRefused(words: "\(entry.title) can't be changed from Settings")
        case .here:
            throw SettingsRefused(words: entry.hereLine ?? "Do this on \(computer)")
        case .confirm:
            let needsConfirm = entry.choices?.first(where: { $0.value == value })?.confirm == true && entry.value != value
            if needsConfirm && !confirmed {
                throw SettingsRefused(words: "\(entry.title): Fully automatic needs your confirmation on this device first")
            }
        case .yes:
            break
        }
        if case .bot(let botID) = entry.belongs, case .text(let text) = value,
           let i = botList.firstIndex(where: { $0.id == botID }) {
            let key = String(id.dropFirst("bot:\(botID).".count))
            if BotLook.traits.contains(key) {
                guard entry.choices?.contains(where: { $0.value == value }) == true else { throw SettingsRefused(words: "Unknown choice") }
                botList[i].face = BotLook.updated(botList[i].face, key: key, value: text)
            } else if key == "name" {
                botList[i].name = text
            }
            emit(.botChanged(botList[i]))
        }
        // A key goes its own way (`saveSettingKey`), as the entry card's answer does.
        guard entry.kind != "secret" else { throw SettingsRefused(words: "\(entry.title) is a key") }
        settingsSetCalls.append((computer, id, value, confirmed))
        let nowMs = clock()
        entry.asOf = nowMs
        entry.value = value
        settingsEnvironments[ci].entries[ei] = entry
        settingsEnvironments[ci].asOf = nowMs
        emit(.settingsChanged(computer: computer, ids: [id]))
        return entry
    }

    // MARK: Link and Hosts

    public func connectionState() async -> ConnectionState { scenario == .settingsOff ? .unreachable(since: clock() - 7_200_000) : connection }
    public func setBotsMadeToday(_ n: Int) { botsMadeToday = n }
    public func setConnection(_ c: ConnectionState) {
        connection = c
        saveActiveToRecord()
        emit(.connection(c))
    }
    /// Sets one host's reachability without disturbing the other hosts. Emits `.connection` only if that host is active.
    public func setHostConnection(id: String, _ state: ConnectionState) {
        if id == activeHostID {
            connection = state
            if case .unreachable(let since) = state { paired?.lastSeen = since }
            saveActiveToRecord()
            emit(.connection(state))
        } else if var rec = hostRecords[id] {
            rec.connection = state
            if case .unreachable(let since) = state { rec.paired.lastSeen = since }
            hostRecords[id] = rec
        }
    }
    /// Adds a second unreachable host for tests without switching away from the active host.
    public func addUnreachableHost(id: String, name: String, since: Int64? = nil) {
        saveActiveToRecord()
        let downSince = since ?? (clock() - 3_600_000)
        var rec = Self.makeCustomHostRecord(id: id, name: name, at: clock(), connection: .unreachable(since: downSince))
        rec.paired.lastSeen = downSince
        if !hostOrder.contains(id) { hostOrder.append(id) }
        hostRecords[id] = rec
    }

    public func hosts() async -> [PairedHost] {
        saveActiveToRecord()
        return hostOrder.compactMap { id in
            guard let rec = hostRecords[id] else { return nil }
            let reachable: Bool = { if case .unreachable = rec.connection { return false } else { return true } }()
            return PairedHost(id: rec.id, name: rec.paired.name, deviceName: rec.paired.deviceName, lastSeen: rec.paired.lastSeen, isActive: rec.id == activeHostID, reachable: reachable, joined: scenario == .joinedHosts)
        }
    }

    /// What this phone kept of the other environments can't be used.
    public func setEntryTrouble(_ trouble: EntryTrouble?) { entryTrouble = trouble }
    private var entryTrouble: EntryTrouble?
    public func selectHost(id: String) async throws -> PairedComputer {
        if ProcessInfo.processInfo.arguments.contains("-choiceRefused") { throw Failure("unreachable") }
        guard hostRecords[id] != nil else { throw PairingError.unreachable }
        if let entryTrouble { throw EntryNotOpened(trouble: entryTrouble) }
        if activeHostID == id, let paired { return paired }
        saveActiveToRecord()
        loadRecord(id)
        emit(.hostChanged(paired))
        emit(.connection(connection))
        return paired!
    }

    public func removeHost(id: String) async -> PairedComputer? {
        guard hostRecords[id] != nil else { return paired }
        saveActiveToRecord()
        hostOrder.removeAll { $0 == id }
        hostRecords[id] = nil
        if activeHostID == id {
            if let next = hostOrder.first {
                loadRecord(next)
                emit(.hostChanged(paired))
                emit(.connection(connection))
                return paired
            } else {
                clearActiveFields()
                emit(.hostChanged(nil))
                return nil
            }
        }
        return paired
    }

    public private(set) var unpairCount = 0
    public func unpair() async {
        unpairCount += 1
        if scenario == .joinedHosts {
            for id in hostOrder.sorted(by: { a, b in a != activeHostID && b == activeHostID }) { _ = await removeHost(id: id) }
        } else if let activeHostID {
            _ = await removeHost(id: activeHostID)
        } else {
            clearActiveFields()
        }
    }

    // MARK: Events

    public func events() async -> AsyncStream<EngineEvent> {
        let id = UUID()
        let (stream, continuation) = AsyncStream<EngineEvent>.makeStream()
        continuation.onTermination = { [weak self] _ in
            Task { await self?.drop(id) }
        }
        add(id, continuation)
        return stream
    }
    private func add(_ id: UUID, _ c: AsyncStream<EngineEvent>.Continuation) {
        continuations[id] = c
        // What is true right now, so a subscriber that joins mid-turn still shows it.
        for (subject, line) in statusLines {
            c.yield(.statusLine(subject: subject, line: line))
            // (It stands as long as anyone looks.)
            if scenario == .quietLines { c.yield(.retrying(subject: subject, TurnRetry(attempt: 3, most: 10, wait: 600_000))) }
            if scenario == .toolActivity {
                let name = subject == "s_alpha" ? "mcp__moss__Browser" : "Read"
                c.yield(.toolActivity(subject: subject, callId: "current", icon: MossIcon.tool(named: name)))
            }
        }
        if [.botSteps, .botStepsLong, .botStepStands].contains(scenario), !UserDefaults.standard.bool(forKey: "numbered") { Task { await playSteps() } }
        if ProcessInfo.processInfo.arguments.contains("-comesWhileSpeaking"), !playing { playing = true; Task { await comesWhileSpeaking() } }
        if scenario == .computer { Task { await playComputer() } }
        if scenario == .seenLater, !playing, !ProcessInfo.processInfo.arguments.contains("-stillMotion") { playing = true; Task { try? await Task.sleep(for: .seconds(15)); wentOut("seen5", in: "s_alpha") } }
        if case .unreachable = connection { c.yield(.connection(connection)) }
        for id in answeredElsewhereIDs { c.yield(.cardResolved(id: id)) }
    }
    private func drop(_ id: UUID) { continuations[id] = nil }
    /// Tests: the request that holds a message went out.
    public func wentOut(_ id: String, in session: String) {
        if let i = conversations[session]?.firstIndex(where: { $0.id == id }) { conversations[session]?[i].delivery = .taken }
        emit(.delivered(subject: session, id: id, mark: .taken))
    }

    private static let wall: @Sendable () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1000) }
    private var playing = false
    private var asksNow = false
    private static let spokenIn = ["c2", "c3"]
    /// Once the microphone is on (a scripted ear): an answer begins and ends, a bot's card and a session's question come, and one more message.
    private func comesWhileSpeaking() async {
        while !ScriptedEar.began { try? await Task.sleep(for: .milliseconds(100)) }
        let sessions = ["s_alpha"] + Self.spokenIn
        for s in sessions { statusLines[s] = "Thinking"; emit(.statusLine(subject: s, line: "Thinking")) }
        try? await Task.sleep(for: .seconds(2))
        for s in sessions { finishTurn(session: s, reply: "This answer is done.") }
        try? await Task.sleep(for: .seconds(1))
        asksNow = true
        raise(SampleData.cards[0])
        for s in Self.spokenIn { emit(.questionChanged(subject: s)) }
        try? await Task.sleep(for: .seconds(2))
        for s in sessions { finishTurn(session: s, reply: "One more message.") }
    }
    private var coded = 0
    private func playSteps() async {
        if playing { return }
        playing = true
        let session = "s_alpha"
        while !continuations.isEmpty {
            if await FrameTimes.shared.hasAll { break }
            try? await Task.sleep(for: .seconds(1.5))
            var mine = ChatMessage(id: UUID().uuidString, role: .user, text: "Yes, a spring onion", at: clock())
            mine.sent = true
            conversations[session, default: []].append(mine)
            emit(.message(subject: session, mine))
            statusLines[session] = "Alpha is thinking"
            try? await Task.sleep(for: .seconds(0.5))
            emit(.statusLine(subject: session, line: "Alpha is thinking"))
            // The page the owner chose the motion on: a step, its next words, a message, a pause, a step, two messages in a row.
            func wait(_ s: Double) async { try? await Task.sleep(for: .seconds(s)) }
            func say(_ words: String, first: Bool = false) { emit(.replyBubble(subject: session, text: words + "\n\n", first: first)) }
            let said = ["Good choice. Cut it small so it warms through quickly.", "The whole thing takes nine minutes.", "Anything you don't like in there?"]
            if scenario == .botStepStands {
                // A phrase that stands, a new one, and an answer whose four bubbles are written in a tenth of a second.
                emit(.turnStep(subject: session, text: "Thinking")); await wait(1.5)
                emit(.turnStep(subject: session, text: "Searching for what goes with fried rice")); await wait(7)
                emit(.turnStep(subject: session, text: "Reading what came back")); await wait(3.8)
                let four = ["Good choice.", "Cut it small so it warms through quickly.", "The whole thing takes nine minutes.", "Anything you don't like in there?"]
                for (i, words) in four.dropLast().enumerated() { say(words, first: i == 0); await wait(0.03) }
                finishTurn(session: session, reply: four.joined(separator: "\n\n"))
                await wait(3.5)
                continue
            }
            if UserDefaults.standard.bool(forKey: "coded") {
                // `-coded YES`: code and a table come in, below words that lead to them and then straight out of the thinking bubble.
                let code = "```ts\nconst rows = await prices(\"Lisbon\");\nreturn rows.slice(0, 3);\n```", table = "| Pan | Minutes |\n|---|---|\n| Iron | 9 |\n| Steel | 11 |"
                let parts = coded % 2 == 0 ? ["This gets the prices:", code, "And how long each pan takes:", table, "Iron wins."] : [code, table, "Same as before."]
                coded += 1
                emit(.turnStep(subject: session, text: "Thinking")); await wait(1.2)
                emit(.turnStep(subject: session, text: "Writing the call")); await wait(1.8)
                for (i, part) in parts.dropLast().enumerated() { say(part, first: i == 0); await wait(0.05) }
                finishTurn(session: session, reply: parts.joined(separator: "\n\n"))
                await wait(5)
                continue
            }
            emit(.turnStep(subject: session, text: "Thinking")); await wait(0.9)
            emit(.turnStep(subject: session, text: "Looking at what goes with it")); await wait(1.5)
            say(said[0], first: true); emit(.turnStep(subject: session, text: "Checking the cooking time")); await wait(2.9)
            say(said[1]); await wait(0.42)
            finishTurn(session: session, reply: said.joined(separator: "\n\n"))
        }
        playing = false
    }
    /// What a bot is doing right now; `nil` once it answered.
    public func step(session: String, _ text: String?) { emit(.turnStep(subject: session, text: text)) }
}

/// A scripted watch: it brings its pieces in order, then waits (the tab goes on being shown) until stopped.
public final class FakeTabWatch: TabWatching, @unchecked Sendable {
    private let lock = NSLock()
    private var iterator: AsyncStream<TabPiece>.Iterator
    private let continuation: AsyncStream<TabPiece>.Continuation
    private var _acked: [Int64] = []
    private var _stopped = false
    private var _keyframeRequests = 0
    private var _held = false
    private var _inputs: [TabInput] = []
    private var _takes = 0
    private var _giveBacks = 0
    /// The next `take` is refused.
    public var refusesTake = false
    /// Whether this scripted watch is over a slow relay.
    public let relayed: Bool
    public let stream = "st_" + UUID().uuidString
    /// Something more the watch brings.
    func bring(_ piece: TabPiece) { continuation.yield(piece) }

    public init(pieces: [TabPiece], relayed: Bool = false) {
        self.relayed = relayed
        let (stream, c) = AsyncStream<TabPiece>.makeStream()
        iterator = stream.makeAsyncIterator()
        continuation = c
        for p in pieces { c.yield(p) }
    }
    /// What was acknowledged, in order.
    public var acked: [Int64] { lock.withLock { _acked } }
    public var stopped: Bool { lock.withLock { _stopped } }
    /// How many times a keyframe was asked for.
    public var keyframeRequests: Int { lock.withLock { _keyframeRequests } }
    public func requestKeyframe() { lock.withLock { _keyframeRequests += 1 } }

    private var takeGate: AsyncStream<Void>.Continuation?
    private var takeWaiting: AsyncStream<Void>?
    /// The next `take` waits until `releaseTake()` (the computer is slow to answer).
    public func gateTake() {
        let (s, c) = AsyncStream<Void>.makeStream()
        lock.withLock { takeWaiting = s; takeGate = c }
    }
    public func releaseTake() { let c = lock.withLock { takeGate }; c?.yield(); c?.finish() }

    public struct TakeRefused: Error, Equatable { public init() {} }
    public struct NotHeld: Error, Equatable { public init() {} }
    public var held: Bool { lock.withLock { _held } }
    public var takes: Int { lock.withLock { _takes } }
    public var giveBacks: Int { lock.withLock { _giveBacks } }
    /// The input sent while held, in order.
    public var inputs: [TabInput] { lock.withLock { _inputs } }
    public func take() async throws {
        if let waiting = lock.withLock({ takeWaiting }) { lock.withLock { takeWaiting = nil }; for await _ in waiting { break } }
        if refusesTake { throw TakeRefused() }
        lock.withLock { _held = true; _takes += 1 }
    }
    public func giveBack() async throws { lock.withLock { if _held { _giveBacks += 1 }; _held = false } }
    public func sendInput(_ event: TabInput) throws {
        try lock.withLock { guard _held else { throw NotHeld() }; _inputs.append(event) }
    }

    public func nextPiece() async -> TabPiece? { await iterator.next() }
    /// The computer says the page isn't taking the input.
    public func failInput(_ message: String, code: String = "input_failed") { continuation.yield(.inputFailed(message: message, code: code)) }
    /// The computer ends the watch (the tab closed, ...): the next piece is the end.
    public func end(_ reason: TabEndReason) { continuation.yield(.ended(reason: reason, message: nil)) }
    public func ack(timestamp: Int64) { lock.withLock { _acked.append(timestamp) } }
    public func stop() {
        lock.withLock { _stopped = true }
        continuation.finish()
    }
}
#endif
