import SwiftUI
import UIKit

/// Observe the first touch or key press, including in sheets. Fail immediately so
/// this observer never competes with the controls underneath it.
private final class ClockInput: UIGestureRecognizer {
    var used: (() -> Void)?
    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) { state = .failed; used?() }
    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent) { state = .failed; used?() }
}

private struct WindowInput: UIViewRepresentable {
    let client: any EngineClient
    final class Anchor: UIView {
        let input = ClockInput(target: nil, action: nil)
        override func didMoveToWindow() {
            super.didMoveToWindow()
            input.view?.removeGestureRecognizer(input)
            window?.addGestureRecognizer(input)
        }
    }
    func makeUIView(context: Context) -> Anchor {
        let view = Anchor()
        view.isUserInteractionEnabled = false
        return view
    }
    func updateUIView(_ view: Anchor, context: Context) {
        view.input.used = { [client] in Task { await client.userInput() } }
    }
    static func dismantleUIView(_ view: Anchor, coordinator: ()) {
        view.input.view?.removeGestureRecognizer(view.input)
    }
}

/// What the process was asked to show, for pictures and tests of the apps (`-screen`, `-scenario`). Real runs pass none.
/// The launch arguments are read in a Debug build only: a Release build ignores every one of them, so there is no debugging door in it.
public struct AppLaunch {
    public enum Screen: String { case home, canvas, environments, conversation, cards, pairScan, pairWords, sessions, session, settings, newSession, notices, barIcons, barEdit }
    public var screen: Screen = .home
    #if DEBUG
    public var scenario: FakeEngineClient.Scenario = .idle
    public init(screen: Screen = .home, scenario: FakeEngineClient.Scenario = .idle) { self.screen = screen; self.scenario = scenario }
    var sharedPhone = false
    var unpaired: Bool { scenario == .unpaired }
    var answersNotifications: Bool { pressed != nil }
    /// Pictures: the side chat to show over its session.
    var sideChat: String?
    /// A notification was pressed: the environment and the bot or the session it is of (`-pressedNotification workstation|cedar`).
    var pressed: [String]?
    #else
    // A Release build has no fake and no scenario: it runs on the engine it was given.
    public init(screen: Screen = .home) { self.screen = screen }
    var unpaired: Bool { false }
    var answersNotifications: Bool { false }
    #endif

    public static func fromProcess(_ args: [String] = ProcessInfo.processInfo.arguments) -> AppLaunch {
        #if DEBUG
        var l = AppLaunch()
        if let i = args.firstIndex(of: "-screen"), i + 1 < args.count, let s = Screen(rawValue: args[i + 1]) { l.screen = s }
        if let i = args.firstIndex(of: "-scenario"), i + 1 < args.count {
            switch args[i + 1] {
            case "paleRail": l.scenario = .paleRail
            case "seenSpacing": l.scenario = .seenSpacing
            case "asking": l.scenario = .asking
            case "seenLater": l.scenario = .seenLater
            case "headerFade": l.scenario = .headerFade
            case "bottomEdge": l.scenario = .bottomEdge
            case "replyFiles": l.scenario = .replyFiles
            case "everything": l.scenario = .everything
            case "codeLayout": l.scenario = .codeLayout
            case "work": l.scenario = .work
            case "privateEntry": l.scenario = .privateEntry
            case "quiet": l.scenario = .quiet
            case "midTurn": l.scenario = .midTurn
            case "toolActivity": l.scenario = .toolActivity
            case "codeNested": l.scenario = .codeNested
            case "botSteps": l.scenario = .botSteps
            case "botStepsLong": l.scenario = .botStepsLong
            case "longTurn": l.scenario = .longTurn
            case "botStepStands": l.scenario = .botStepStands
            case "unpaired": l.scenario = .unpaired
            case "sharedPhone": l.scenario = .unpaired; l.sharedPhone = true
            case "unreachable": l.scenario = .unreachable
            case "empty": l.scenario = .empty
            case "loading": l.scenario = .loading
            case "cardStates": l.scenario = .cardStates
            case "sendFails": l.scenario = .sendFails
            case "startAgentOld": l.scenario = .startAgentOld
            case "startAgent": l.scenario = .startAgent
            case "startAgentModel": l.scenario = .startAgentModel
            case "inventedCard": l.scenario = .inventedCard
            case "wantedBy": l.scenario = .wantedBy
            case "proposal": l.scenario = .proposal
            case "connect": l.scenario = .connect
            case "connectHistory": l.scenario = .connectHistory
            case "connectService": l.scenario = .connectService
            case "connectSetUp": l.scenario = .connectSetUp
            case "connectSetUpCanva": l.scenario = .connectSetUpCanva
            case "connectToken": l.scenario = .connectToken
            case "connectTokenKept": l.scenario = .connectTokenKept
            case "connectThere": l.scenario = .connectThere
            case "claudeOnGoogle": l.scenario = .claudeOnGoogle
            case "settingsWait": l.scenario = .settingsWait
            case "settingsOff": l.scenario = .settingsOff
            case "connectAll": l.scenario = .connectAll
            case "appAccess": l.scenario = .appAccess
            case "appAccessAll": l.scenario = .appAccessAll
            case "unlockScreen": l.scenario = .unlockScreen
            case "macosAsks": l.scenario = .macosAsks
            case "macosStays": l.scenario = .macosStays
            case "unlockKept": l.scenario = .unlockKept
            case "unlockWrong": l.scenario = .unlockWrong
            case "browserAsks": l.scenario = .browserAsks
            case "browserRefused": l.scenario = .browserRefused
            case "browserPermissions": l.scenario = .browserPermissions
            case "manyPaths": l.scenario = .manyPaths
            case "longCardChat": l.scenario = .longCardChat
            case "tallCardChat": l.scenario = .tallCardChat
            case "hugeCardChat": l.scenario = .hugeCardChat
            case "providerConsent": l.scenario = .providerConsent
            case "looseCard": l.scenario = .looseCard
            case "noInternet": l.scenario = .noInternet
            case "modelRefused": l.scenario = .modelRefused
            case "pictureCard": l.scenario = .pictureCard
            case "botLimit": l.scenario = .botLimit
            case "questionSwitch": l.scenario = .questionSwitch
            case "pluginOK": l.scenario = .pluginOK
            case "cardKinds": l.scenario = .cardKinds
            case "browserTab": l.scenario = .browserTab
            case "visualReply": l.scenario = .visualReply
            case "cardColours": l.scenario = .cardColours
            case "approvals": l.scenario = .approvals
            case "longSaid": l.scenario = .longSaid
            case "warnings": l.scenario = .warnings
            case "computer": l.scenario = .computer
            case "delivery": l.scenario = .delivery
            case "screenShare": l.scenario = .screenShare
            case "notices": l.scenario = .notices
            case "tabBar": l.scenario = .tabBar
            case "projects": l.scenario = .projects
            case "deviceAway": l.scenario = .deviceAway
            case "sideChats", "sideChatOpen": l.scenario = .sideChats; l.sideChat = args[i + 1] == "sideChatOpen" ? "side2" : nil
            case "nested": l.scenario = .nested
            case "chats": l.scenario = .chats
            case "chatVersions": l.scenario = .chatVersions
            case "branches": l.scenario = .branches
            case "heldCard": l.scenario = .heldCard
            case "cardAway": l.scenario = .cardAway
            case "answerThere": l.scenario = .answerThere
            case "newReplies": l.scenario = .newReplies
            case "newRepliesDone": l.scenario = .newRepliesDone
            case "codeQuestionsOver": l.scenario = .codeQuestionsOver
            case "codePlan": l.scenario = .codePlan
            case "closingCard": l.scenario = .closingCard
            case "closingCardJa": l.scenario = .closingCardJa
            case "messageBox": l.scenario = .messageBox
            case "longNames": l.scenario = .longNames
            case "composerControls": l.scenario = .composerControls
            case "newModels": l.scenario = .newModels
            case "tabBarMany": l.scenario = .tabBarMany
            case "thinking": l.scenario = .thinking
            case "quietLines": l.scenario = .quietLines
            case "multiHost": l.scenario = .multiHost
            case "threeHosts": l.scenario = .threeHosts
            case "keptFiles": l.scenario = .keptFiles
            case "fileStates": l.scenario = .fileStates
            case "readme": l.scenario = .readme
            case "readmeCard": l.scenario = .readmeCard
            case "joinedHosts": l.scenario = .joinedHosts
            default: break
            }
        }
        if let i = args.firstIndex(of: "-pressedNotification"), i + 1 < args.count { l.pressed = args[i + 1].split(separator: "|").map(String.init) }
        l.startNew = args.contains("-startNew")
        l.confirmUnpair = args.contains("-confirmUnpair")
        l.scrollTop = args.contains("-scrollTop")
        l.sidebar = args.contains("-sidebar") || args.contains("-rail")
        l.cycleTabs = args.contains("-cycleTabs")
        l.cycleDrawer = args.contains("-cycleDrawer")
        l.searchOpen = args.contains("-searchOpen")
        l.reconnecting = args.contains("-reconnecting")
        l.moreOptions = args.contains("-moreOptions")
        if let i = args.firstIndex(of: "-open"), i + 1 < args.count { l.openID = args[i + 1] }
        if let i = args.firstIndex(of: "-settingsTab"), i + 1 < args.count { l.settingsTab = args[i + 1] }
        if let i = args.firstIndex(of: "-panels"), i + 1 < args.count { l.panels = args[i + 1].split(separator: ",").map(String.init) }
        if let i = args.firstIndex(of: "-environmentScreen"), i + 1 < args.count { l.environmentScreen = args[i + 1] }
        if let i = args.firstIndex(of: "-draft"), i + 1 < args.count { l.composer.draft = args[i + 1] }
        l.pairLink = args.contains("-pairLink") || args.contains("-pairLinkOther")
        l.pairLinkOther = args.contains("-pairLinkOther")
        l.newBot = args.contains("-newBot") || args.contains("-newBotTry")
        l.newBotTry = args.contains("-newBotTry")
        l.composer.file = args.contains("-file"); l.composer.pictures = args.contains("-pictures")
        l.handedFile = args.contains("-handedFile")
        if let i = args.firstIndex(of: "-controls"), i + 1 < args.count { l.composer.controls = args[i + 1] }
        if let i = args.firstIndex(of: "-dictation"), i + 1 < args.count { l.composer.dictation = args[i + 1] }
        l.composer.focus = args.contains("-focus"); l.composer.picker = args.contains("-picker")
        if let i = args.firstIndex(of: "-scrollTo"), i + 1 < args.count { l.scrollTo = args[i + 1] }
        if let i = args.firstIndex(of: "-scrollBy"), i + 1 < args.count, let by = Double(args[i + 1]) { l.scrollBy = CGFloat(by) }
        l.dark = args.contains("-dark")
        if l.screen == .pairScan || l.screen == .pairWords { l.scenario = .unpaired }
        // Any of these asks for a picture or a test: the app then runs on the fake (and the real client never sees one).
        l.explicit = args.contains { ["-screen", "-scenario", "-newBot", "-newBotTry", "-startNew", "-confirmUnpair", "-scrollTop", "-open", "-draft", "-file", "-focus", "-picker", "-scrollTo", "-scrollBy", "-dark", "-pairLink", "-pairLinkOther", "-controls", "-dictation", "-thinkingOpen", "-sidebar", "-rail", "-cycleTabs", "-cycleDrawer", "-searchOpen", "-settingsTab", "-environmentScreen"].contains($0) }
        return l
        #else
        return AppLaunch()
        #endif
    }
    /// Opens the new-session sheet, fills nothing, and starts with the preselected choices (for the picture of the result).
    public var startNew = false
    public var confirmUnpair = false
    /// For pictures: with `-screen pairWords`, open the app the way a pairing link does (the same call the system's open makes: the
    /// words, as after a scan), or, for `-pairLinkOther`, with the other app's link (told to open there).
    public var pairLink = false
    public var pairLinkOther = false
    /// Opens conversations at their first message (for the picture of the top).
    public var scrollTop = false
    /// With `-screen settings`: the tab Settings opens at ("phone" or a section's id; pictures and tests).
    public var settingsTab: String?
    /// The session's panels that are open, in their order; "plugin" is the first a plugin adds, "panels" their list.
    var panels: [String] = []
    /// Open with the side panel out (MOSS Code: the sessions; MOSS: the host rail) (`-sidebar` or `-rail`; pictures and tests).
    public var sidebar = false
    /// MOSS Code, for the recording of the tab bar's glass: selects each session tab in turn, a moment apart.
    public var cycleTabs = false
    /// For the recording of the side panel: opens and closes it in turn.
    public var cycleDrawer = false
    /// For pictures: the first screen opens with its search field active.
    public var searchOpen = false
    /// The fake's link drops once the screen is drawn and the computer doesn't answer yet: the "Reconnecting…" line stays (for
    /// its picture).
    public var reconnecting = false
    /// A card about an app starts with its other answers shown.
    public var moreOptions = false
    /// A message id to show at the bottom edge, under the composer (for pictures).
    public var scrollTo: String?
    /// For pictures and tests: then the content moves up by this many points (negative: down).
    public var scrollBy: CGFloat?
    /// For tests: draws the app in the dark look whatever the system's (a simulator driven by a UI test cannot be switched).
    public var dark = false
    /// For pictures: an environment's screen asked for by name ("?": none named); `-open` with `-screen environments` picks the environment.
    public var environmentScreen: String?
    /// For pictures: which bot or session to open, and what the composer starts with.
    public var openID: String?
    /// For pictures: open the new-bot sheet with a name typed.
    public var newBot = false
    /// Types a name and presses Create, for the picture of a refusal.
    public var newBotTry = false
    public var composer = ComposerPreset()
    /// For pictures and tests: a file comes in as from another app.
    public var handedFile = false
    /// A picture or a test asked for a screen or a scenario: the app runs on the fake, whatever engine it was given.
    public var explicit = false
    #if DEBUG
    var sendsOnOpen: String? { scenario == .sendFails ? "Can you also look at the invoice?" : nil }
    /// The bar the person already made (for the picture of a long bar).
    var barQuery: String { screen == .barEdit && scenario != .longNames ? "test" : "" }
    var chatLast: Bool { scenario == .chats }
    var barSeed: [String]? { screen == .barIcons ? ["c1", "c2", "c3", "c4"] : scenario == .tabBarMany ? ["c1", "c2", "c3", "c4", "c5", "m1", "m2"] : (scenario == .longNames ? SampleData.longNameBar : nil) }
    #else
    var sendsOnOpen: String? { nil }
    var barQuery: String { "" }
    var barSeed: [String]? { nil }
    var chatLast: Bool { false }
    #endif
}

/// The fake and its sample data, for pictures and UI tests: compiled into a Debug build only. A Release build has neither,
/// so it can't be switched to canned data and carries no sample conversation.
enum Fake {
    #if DEBUG
    static func client(_ l: AppLaunch) -> any EngineClient { FakeEngineClient(scenario: l.scenario, sharedPhone: l.sharedPhone, waitForComputer: l.screen == .pairWords, previewGlow: l.settingsTab == "bot-glow", everyLook: true, replyPage: l.settingsTab) }
    static var pinned: [String] { SampleData.pinned }
    static var now: Int64 { SampleData.now }
    static var computerName: String { SampleData.computerName }
    static var phoneName: String { SampleData.phoneName }
    static var bots: [Bot] { SampleData.bots + SampleData.longNameBots }
    static var sessions: [SessionRow] { SampleData.sessions + SampleData.chats + SampleData.chatVersions.suffix(1) + SampleData.longNameSessions + SampleData.manySessions(60) }
    #else
    static func client(_ l: AppLaunch) -> any EngineClient { NoEngineClient() }
    static var pinned: [String] { [] }
    static var now: Int64 { 0 }
    static var computerName: String { "" }
    static var phoneName: String { "" }
    static var bots: [Bot] { [] }
    static var sessions: [SessionRow] { [] }
    #endif
}

/// The MOSS app: the bots, and what needs the person. The apps hold only this view; the rest is shared.
public struct MossRoot: View {
    @State private var client: any EngineClient
    @State private var bots: BotsListModel
    @State private var notices: NoticesModel
    @State private var showNotices: Bool
    @State private var cards: CardsModel
    @State private var pairing: PairingModel
    @State private var settings: SettingsModel
    @State private var paired: PairedComputer?
    @State private var showSettings: Bool
    @State private var selectedID: String?
    @State private var searchTarget: String?
    @State private var showSearch = false
    @Environment(\.horizontalSizeClass) private var widthClass
    @State private var botTab: BotTab = .chat
    @State private var shortcut: BotPlace?
    /// The drawer and commands belong to this window, even when two iPad windows have a thread open.
    @State private var threadOwner: ConversationModel?
    @State private var drawerWidth: CGFloat = 0
    private static let dockWidth: CGFloat = 600
    /// The strip at the page's other side in a wide window, and what it shows.
    @State private var sideOpen = false
    @Environment(\.dynamicTypeSize) private var letters
    @State private var sideEntry: BotSideStrip.Entry?
    /// The computer in use whose card opened the strip's screen.
    @State private var sideWork: ScreenWork?
    @State private var sideFile: BotSideStrip.File?
    @State private var sideFull = false
    @State private var settingsBot: Bot?
    /// The bot whose look and name are being changed.
    @State private var lookBot: Bot?
    @State private var recent: [String: String] = [:]
    @State private var showCards = false
    /// The card of no conversation that the notifications open at.
    @State private var looseCard: String?
    @State private var showNewBot = false
    /// An environment's screen, opened from Files; it stays while the phone switches hosts.
    @State private var environmentScreen: EnvironmentScreenModel?
    @State private var newBot: NewBotModel
    @State private var drafts = HostDraftStore()
    @State private var checked: Bool
    /// The face rail behind the open transcript.
    @State private var railOpen: Bool
    /// The link as the person sees it when the app is put away and comes back: the time the system grants, a dial at once on
    /// return, and the last state kept with a quiet line meanwhile.
    @State private var placesBar: BotPlacesBar
    /// Where Settings opens, from the right sidebar.
    @State private var settingsAt: String?
    @State private var link: LinkKeeper
    @Environment(\.scenePhase) private var scenePhase
    private let launch: AppLaunch
    /// On the real engine (lane IW): what the person runs. Otherwise the fake, for pictures and UI tests.
    private let real: Bool
    /// The demo (`DemoPhone`): a person uses it as the real app, and nothing of it is kept on the phone or told to the system.
    private let demo: Bool
    private var keeps: Bool { real && !demo }
    /// The page before the first message (`WhereMessagesGo`).
    @State private var asksFirst: Bool

    /// `engine`: the real client; the fake runs when none is given, or when the launch asks for a screen or a scenario.
    public init(launch: AppLaunch = .fromProcess(), engine: (any EngineClient)? = nil) { self.init(launch: launch, engine: engine, demo: false) }
    init(launch given: AppLaunch, engine: (any EngineClient)?, demo: Bool) {
        // Release: always the engine given (the real client); Debug: the fake when none is given or a picture asks.
        #if DEBUG
        let real = engine != nil && !given.explicit
        #else
        let real = true
        #endif
        self.real = real
        self.demo = demo
        let keeps = real && !demo
        _asksFirst = State(initialValue: WhereMessagesGo.asks(keeps))
        _placesBar = State(initialValue: BotPlacesBar(store: demo ? nil : .standard))
        // Launch arguments drive the fake only: on the real client none of them applies (no bot made, no session started,
        // no file staged, no draft typed by anything but the person).
        let launch = real ? AppLaunch() : given
        self.launch = launch
        _checked = State(initialValue: !real && !(launch.unpaired && launch.screen == .home))
        let c: any EngineClient = real ? (engine ?? NoEngineClient()) : Fake.client(launch)
        _client = State(initialValue: c)
        _link = State(initialValue: LinkKeeper(client: c, grace: BackgroundGrace(), window: launch.reconnecting ? .seconds(3600) : LinkKeeper.window))
        _bots = State(initialValue: BotsListModel(client: c, store: keeps ? DefaultsPinStore() : MemoryPinStore(Fake.pinned)))
        _railOpen = State(initialValue: launch.sidebar)
        _notices = State(initialValue: NoticesModel(client: c))
        _showNotices = State(initialValue: launch.screen == .notices)
        let nb = NewBotModel(client: c)
        #if DEBUG
        if launch.newBot, let words = UserDefaults.standard.string(forKey: "newBotTask") { nb.name = "Cook"; nb.task = words }
        if launch.newBotTry { nb.name = "Hazel"; Task { await nb.load(); _ = await nb.create() } }
        #endif
        _newBot = State(initialValue: nb)
        _showNewBot = State(initialValue: launch.newBot)
        _cards = State(initialValue: real ? CardsModel(client: c, app: .moss) : CardsModel(client: c, app: .moss, now: { Fake.now }))
        _pairing = State(initialValue: PairingModel(client: c, app: .moss))
        let st = SettingsModel(client: c, app: .moss, version: SettingsModel.bundleVersion()); st.confirmingUnpair = launch.confirmUnpair
        _settings = State(initialValue: st)
        _paired = State(initialValue: real || launch.unpaired ? nil : PairedComputer(name: Fake.computerName, deviceName: Fake.phoneName))
        _showCards = State(initialValue: launch.screen == .cards)
        _showSettings = State(initialValue: launch.screen == .settings)
        _selectedID = State(initialValue: launch.screen == .conversation ? (launch.openID ?? "alpha") : launch.openID)
        _showSearch = State(initialValue: launch.searchOpen)
        #if DEBUG
        if !real, launch.screen == .conversation, let id = launch.openID, let bot = Fake.bots.first(where: { $0.id == id }) {
            if launch.settingsTab == "bot" || launch.settingsTab == "bot-glow" { _settingsBot = State(initialValue: bot) }
            if launch.settingsTab == "more" { _botTab = State(initialValue: .more) }
            if let place = launch.settingsTab.flatMap(BotPlace.init), place != .routines { _botTab = State(initialValue: .place(place)) }
            if launch.settingsTab == "files" { _botTab = State(initialValue: .files) }
            if let at = launch.settingsTab, at == "routines" || at.hasPrefix("routine-new") || at.hasPrefix("routine-edit") { _botTab = State(initialValue: .routines) }
        }
        #endif
    }

    private func switchToHost(_ next: PairedComputer?, removedHostID: String? = nil) {
        if let removedHostID { drafts.clear(host: removedHostID) }
        if next?.id == paired?.id && (next != nil) == (paired != nil) { return }
        bots.stop()
        cards.stopListening()
        notices.stopListening()
        link.stop()
        selectedID = nil
        searchTarget = nil
        railOpen = false
        showSearch = false
        botTab = .chat
        settingsBot = nil; lookBot = nil
        showCards = false
        showNotices = false
        showNewBot = false
        if let next {
            let newBots = BotsListModel(client: client, store: keeps ? DefaultsPinStore(hostID: next.id) : MemoryPinStore(next.id == "default" ? Fake.pinned : []))
            let newNotices = NoticesModel(client: client)
            let newCards = real ? CardsModel(client: client, app: .moss) : CardsModel(client: client, app: .moss, now: { Fake.now })
            let newBotModel = NewBotModel(client: client)
            let newLink = LinkKeeper(client: client, grace: BackgroundGrace(), window: launch.reconnecting ? .seconds(3600) : LinkKeeper.window)
            bots = newBots
            notices = newNotices
            cards = newCards
            newBot = newBotModel
            link = newLink
            paired = next
            newLink.start()
            newCards.start()
            newNotices.start()
        } else {
            showSettings = false
            paired = nil
            pairing.retry()
        }
    }

    /// A look or a name the engine took shows at once wherever the bot is drawn.
    private func lookSaved(_ bot: Bot, on host: PairedComputer, key: String, value: String) {
        guard paired?.id == host.id, var current = bots.rows.first(where: { $0.id == bot.id })?.bot else { return }
        if key == "name" { current.name = value } else { current.face = BotLook.updated(current.face, key: key, value: value) }
        bots.apply(.botChanged(current))
    }

    private func select(_ bot: Bot, on host: PairedComputer, target: String? = nil, closeRail: Bool = true) {
        select(bot.id, on: host, target: target, closeRail: closeRail)
    }
    private func select(_ id: String, on host: PairedComputer, target: String? = nil, closeRail: Bool = true) {
        if selectedID != id { sideFile = nil }
        selectedID = id
        if target != nil { botTab = .chat }
        searchTarget = target
        if closeRail { railOpen = false }
        recent[host.id] = id
        if keeps { UserDefaults.standard.set(id, forKey: DefaultsPinStore.lastBotKey(host.id)) }
    }

    // MARK: From outside the app

    private func ready(for door: PhoneDoor?) -> Bool {
        guard checked, paired != nil, let door else { return false }
        switch door {
        case .bot, .session, .newSession: return true
        // They go to the bot chosen last.
        case .newMessage, .file: return selectedID != nil
        }
    }
    private var outside: OutsideDoors.Listed? {
        guard let paired else { return checked ? .unpaired : nil }
        guard bots.loaded, !bots.loadFailed else { return nil }
        return .items((bots.pinned + bots.others).map { DoorItem(host: paired.id, subject: $0.id, name: $0.bot.name, place: paired.shown, at: $0.lastAt) })
    }
    private func open(_ door: PhoneDoor) async -> Bool {
        let doors = PhoneDoors.shared
        switch door {
        case .bot(let id, let host):
            guard var on = paired else { return false }
            if let host, host != on.id {
                let other: PairedComputer
                do { other = try await client.selectHost(id: host) } catch { doors.note = await HostSwitch.words(for: error, to: host, client, app: .moss); return true }
                switchToHost(other)
                on = other
            } else if bots.loaded, !bots.loadFailed, !bots.rows.contains(where: { $0.id == id }) {
                doors.note = phoneText("That bot isn't there any more.")
                return true
            }
            clearTheWay()
            select(id, on: on)
        case .newMessage:
            clearTheWay()
            doors.writeIn = selectedID
        case .file(let file):
            guard let selectedID else { return false }
            clearTheWay()
            doors.land(file, in: selectedID)
        case .session, .newSession: break
        }
        return true
    }
    /// The conversation is what the person sees now: nothing stands over it.
    private func clearTheWay() {
        showSettings = false; showCards = false; showNotices = false; showSearch = false; showNewBot = false
        settingsBot = nil; lookBot = nil; environmentScreen = nil
        railOpen = false
        botTab = .chat
    }
    private var cardsCovered: Bool {
        railOpen || botTab != .chat || settingsBot != nil || lookBot != nil || showSearch || showSettings || showCards || showNewBot || showNotices
            || environmentScreen != nil || PhoneDoors.shared.moving != nil
    }

    private var sheetUp: Bool {
        settingsBot != nil || lookBot != nil || showSearch || showSettings || showCards || showNewBot || showNotices || environmentScreen != nil
    }

    private func step(_ by: Int, on host: PairedComputer) {
        let rows = bots.pinned + bots.others
        guard let at = rows.firstIndex(where: { $0.id == selectedID }), rows.indices.contains(at + by) else { return }
        select(rows[at + by].bot, on: host)
    }

    /// What an attached keyboard's keys do here: over a sheet, only closing it.
    private func keys(_ host: PairedComputer) -> PhoneKeys {
        var keys = PhoneKeys()
        keys.bots = (bots.pinned + bots.others).map { .init(id: $0.id, name: $0.bot.name) }
        if sheetUp {
            keys.close = {
                settingsBot = nil; lookBot = nil; environmentScreen = nil
                showSearch = false; showSettings = false; showCards = false; showNewBot = false; showNotices = false
            }
            return keys
        }
        if let threadOwner, threadOwner.openThread != nil {
            keys.close = { threadOwner.closeThread() }
            return keys
        }
        keys.open = { id in if let row = bots.rows.first(where: { $0.id == id }) { select(row.bot, on: host) } }
        keys.step = { step($0, on: host) }
        keys.new = { railOpen = false; showNewBot = true }
        keys.search = { railOpen = false; showSearch = true }
        keys.settings = { railOpen = false; showSettings = true }
        if bots.rows.contains(where: { $0.id == selectedID }) {
            keys.place = { place in
                railOpen = false; sideOpen = false; sideFull = false
                shortcut = place
            }
        }
        if sideOpen { keys.close = { if sideFull && !mustFill { sideFull = false } else { sideOpen = false; sideFull = false } } } else if railOpen { keys.close = { railOpen = false } }
        return keys
    }

    private var searchFloats: Bool { UIDevice.current.userInterfaceIdiom == .pad && widthClass == .regular }
    private func search(on host: PairedComputer) -> some View {
        BotSearch(rows: bots.pinned + bots.others, client: client, floats: searchFloats) { bot, target in
            select(bot, on: host, target: target)
            showSearch = false
        }
    }

    private var mustFill: Bool { sideEntry != nil && BotSideStrip.needsWholeWindow(drawerWidth) }

    private func sideStrip(_ host: PairedComputer) -> DockedSide? {
        guard let bot = bots.rows.first(where: { $0.id == selectedID })?.bot else { return nil }
        let full = Binding(get: { mustFill || sideFull }, set: { value in
            if mustFill && !value { sideOpen = false }
            sideFull = value
        })
        return DockedSide(open: sideOpen, width: BotSideStrip.width(sideEntry, letters: letters), full: full.wrappedValue && sideEntry != nil,
                          view: AnyView(BotSideStrip(bot: bot, client: client, cards: cards, hostID: host.id, drafts: drafts, entry: $sideEntry, file: $sideFile, work: $sideWork, full: full, mustFill: mustFill, settings: settings, onPlugin: { settingsAt = "plugins|" + $0; showSettings = true }, onSettings: { settingsBot = bot })))
    }

    private func botPage(_ host: PairedComputer) -> some View {
        SideDrawer(open: $railOpen, width: HostRail.width, side: sideStrip(host), docksFrom: Self.dockWidth, ground: Theme.drawer) {
            HostRail(model: bots, cards: cards, current: selectedID,
                     onPick: { select($0, on: host) },
                     onBotLook: { railOpen = false; lookBot = $0 },
                     onBotSettings: { railOpen = false; settingsBot = $0 },
                     onNew: { railOpen = false; showNewBot = true },
                     onSettings: { railOpen = false; showSettings = true },
                     onSearch: { railOpen = false; showSearch = true })
        } content: {
            Group {
                if let bot = bots.rows.first(where: { $0.id == selectedID })?.bot {
                    BotTabs(tab: $botTab, shortcut: $shortcut, threadOwner: $threadOwner, bot: bot, client: client, cards: cards, link: link, autoSend: launch.sendsOnOpen, hostID: host.id, draftStore: drafts, settings: settings, bar: placesBar)
                        .id("\(host.id)::\(bot.id)")
                        .environment(\.conversationScrollTo, searchTarget ?? launch.scrollTo)
                        .environment(\.botControls, BotControls(bot: bot, activity: bots.activity[bot.id],
                            routines: { botTab = .routines }, settings: { settingsBot = bot }, look: { lookBot = bot }, open: { railOpen = true },
                            bell: { showCards = true },
                            notices: { showCards = true }, count: cards.waitingCount + notices.unseen, hasNotices: !notices.notices.isEmpty, side: { sideOpen.toggle() }, search: { showSearch = true }, appSettings: { showSettings = true },
                            showFile: { file, message in sideFile = .sent(file, message); sideEntry = .files; sideOpen = true },
                            showScreen: { sideWork = $0; sideEntry = .screen; sideOpen = true }))
                } else if !bots.loaded || !bots.rows.isEmpty {
                    DaybreakConnecting(loading: phoneText("Opening your bots"), retry: { await bots.load() })
                } else {
                    NavigationStack {
                        Group {
                            if bots.loadFailed {
                                DaybreakConnecting(failed: true, retry: { await bots.load() })
                            } else {
                                ContentUnavailableView {
                                    Label(phoneText("No bots yet"), moss: .smile)
                                } actions: {
                                    Button("New bot") { showNewBot = true }.buttonStyle(.bordered)
                                }
                            }
                        }
                        .navigationBarTitleDisplayMode(.inline)
                        .toolbar {
                            ToolbarItem(placement: .topBarLeading) {
                                SidebarButton(rail: true) { railOpen = true }
                            }
                        }
                    }
                }
            }.id(host.id)
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width in
            drawerWidth = width
            if width < Self.dockWidth { sideOpen = false; sideFull = false }
        }
        // Opened again, it is the bot's screen, wherever it works then.
        .onChange(of: sideOpen) { if !sideOpen { sideWork = nil } }
    }

    public var body: some View {
        Group {
            if paired != nil, asksFirst {
                WhereMessagesGoPage(app: .moss) { asksFirst = false }
            } else if let paired {
                botPage(paired)
                #if DEBUG
                .overlay(alignment: .bottom) {
                    if !real && FaceProbe.shared.enabled { FaceProbeLabel() }
                    if !real, let page = launch.settingsTab, page.hasPrefix("reply-") {
                        ReplyGallery(page: page)
                    }
                }
                #endif
                .task(id: paired.id) { bots.start() }
                .onChange(of: bots.rows.map(\.id), initial: true) { _, ids in
                    guard !ids.isEmpty, !ids.contains(selectedID ?? "") else { return }
                    let last = keeps ? UserDefaults.standard.string(forKey: DefaultsPinStore.lastBotKey(paired.id)) : recent[paired.id]
                    if let row = bots.rows.first(where: { $0.id == last }) ?? (bots.pinned + bots.others).first {
                        select(row.bot, on: paired, closeRail: false)
                    }
                }
                .task {
                    guard launch.cycleDrawer else { return }
                    while !Task.isCancelled {
                        do { try await Task.sleep(for: .seconds(2)) } catch { return }
                        if railOpen, let next = (bots.pinned + bots.others).first(where: { $0.id != selectedID }) {
                            select(next.bot, on: paired)
                        } else { railOpen.toggle() }
                    }
                }
                .fullScreenCover(item: $settingsBot) { bot in
                    BotPreferences(bot: bot, client: client, simulated: !real) { lookSaved(bot, on: paired, key: $0, value: $1) }
                }
                .sheet(item: $lookBot) { bot in
                    BotPreferences(bot: bot, look: true, client: client, simulated: !real) { lookSaved(bot, on: paired, key: $0, value: $1) }
                }
                // Over a wide page the search is a layer of its own (FoundGround); elsewhere the system's sheet.
                .fullScreenCover(isPresented: Binding(get: { showSearch && searchFloats }, set: { showSearch = $0 })) { search(on: paired) }
                .transaction(value: showSearch) { if searchFloats { $0.disablesAnimations = true } }
                .sheet(isPresented: Binding(get: { showSearch && !searchFloats }, set: { showSearch = $0 })) { search(on: paired) }
                .focusedSceneValue(\.phoneKeys, keys(paired))
                .environment(\.threadPresented, threadOwner?.openThread != nil)
                .environment(\.stepBot, threadOwner?.openThread == nil ? { step($0, on: paired) } : nil)
                .environment(\.escapeCloses, sideOpen || railOpen)
                // A sheet over the stack covers its cards (the Needs You sheet's own cards are not under it).
                .environment(\.cardsCovered, cardsCovered)
                .fullScreenCover(item: $environmentScreen) { EnvironmentScreenSheet(model: $0, appName: "MOSS", app: .moss, simulatedCamera: !real) }
                .task {
                    guard let asked = launch.environmentScreen, environmentScreen == nil else { return }
                    environmentScreen = EnvironmentScreenModel(name: asked == "?" ? nil : asked, client: client) { switchToHost($0) }
                }
                .environment(\.openEnvironmentScreen, { name in
                    environmentScreen = EnvironmentScreenModel(name: name, client: client) { switchToHost($0) }
                })
                .sheet(isPresented: $showNotices) { NoticesSheet(model: notices, onDone: { showNotices = false }) }
                .modifier(LibraryLeads(client: client, hostID: paired.id, drafts: drafts, cards: cards) { id in
                    guard let row = bots.rows.first(where: { $0.id == id }) else { return }
                    select(row.bot, on: paired)
                    botTab = .chat; sideFull = false
                })
                .modifier(OpensSetUp(cards: cards, client: client, app: .moss, others: $showCards, asked: launch.settingsTab) { settingsAt = $0; showSettings = true })
                .fullScreenCover(isPresented: $showSettings) {
                    SettingsScreen(
                        model: settings,
                        appName: "MOSS",
                        simulatedCamera: !real,
                        cards: cards,
                        onHostChanged: { next, removed in switchToHost(next, removedHostID: removed) },
                        onUnpaired: { switchToHost(nil) },
                        onDone: { showSettings = false }
                    )
                    // The launch option names a page of Settings only where it opens Settings.
                    .environment(\.settingsOpensAt, settingsAt ?? (launch.screen == .settings ? launch.settingsTab : nil))
                    .onDisappear { settingsAt = nil }
                }
                .sheet(isPresented: $showCards) {
                    NotificationsSheet(cards: cards, notices: notices, bot: { c in c.bot.flatMap { id in (real ? bots.rows.map(\.bot) : Fake.bots).first { $0.id == id } } },
                                       session: { await ConversationModel.ofSession($0, client: client, hostID: paired.id, draftStore: drafts) }, onDone: { showCards = false }, opens: looseCard)
                        .onDisappear { looseCard = nil }
                }
                .sheet(isPresented: $showNewBot) {
                    NewBotSheet(model: newBot, computer: paired.name, onCreated: { bot in
                        showNewBot = false
                        Task { await bots.load(); if self.paired?.id == paired.id { select(bot, on: paired) } }
                    }, onCancel: { showNewBot = false })
                }
            } else if !checked || pairing.restoring {
                DaybreakConnecting(loading: phoneText("Connecting to your environments"), retry: {
                    guard !pairing.restoring else { return }
                    if let active = await pairing.restore(), paired == nil { switchToHost(active) }
                    checked = true
                })
            } else {
                PairingScreen(model: pairing, appName: "MOSS", simulatedCamera: !real, welcome: launch.screen != .pairScan) { switchToHost($0) }
            }
        }
        #if DEBUG
        .modifier(AuditBox(page: real ? nil : launch.settingsTab))
        #endif
        // Settings presents the card it raises itself. Don't also announce it on the page behind Settings.
        .modifier(LooseCardLine(cards: cards, covered: showCards || showSettings || paired == nil, bars: botTab != .chat || bots.loaded && bots.rows.isEmpty) { looseCard = $0.id; showCards = true })
        .modifier(DaybreakArrival(destination: PhoneDestination(app: .moss, client: client, host: paired, simulated: !real,
                                                                change: { switchToHost($0) }),
                                  bars: botTab != .chat || bots.loaded && bots.rows.isEmpty,
                                  preview: launch.daybreakPreview, previewGone: launch.daybreakGone, opening: launch.daybreakOpening))
        .reportsAnswers(.moss)
        .tint(Theme.accent)
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .preferredColorScheme(launch.dark ? .dark : nil)
        .environment(\.linkReconnecting, link.reconnecting)
        .background { if real { WindowInput(client: client) } }
        .modifier(CardsHearTheApp(cards: cards))
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            // Put away: ask iOS for the short time it grants so the link keeps working; no background mode is used.
            case .background: link.wentToBackground()
            // Back: give the time back and dial at once.
            case .active: if paired != nil { Task { await link.returnedToFront() } }
            default: break
            }
        }
        .onChange(of: scenePhase) { _, phase in
            guard phase == .active, checked, real else { return }
            Task {
                if let restored = await pairing.restore(), paired == nil { switchToHost(restored) }
            }
        }
        .opensPairingLinks(pairing, appName: "MOSS", checked: checked, paired: paired != nil, off: demo)
        .modifier(OutsideDoors(app: .moss, client: client, ready: ready(for: PhoneDoors.shared.asked?.door), listed: outside, keep: real, off: demo,
                               places: (bots.pinned + bots.others).map { FilePlace(id: $0.id, name: $0.bot.name, bot: $0.bot) },
                               open: open, choose: { id in if let paired { select(id, on: paired) } }))
        .environment(\.nowMs, real ? nil : Fake.now)
        .restWatched()
        .environment(\.moreOptionsOpen, launch.moreOptions)
        .environment(\.conversationStartsAtTop, launch.scrollTop)
        .environment(\.conversationScrollTo, launch.scrollTo)
        .environment(\.searchOpensAtLaunch, launch.searchOpen)
        .environment(\.settingsOpensAt, launch.settingsTab)
        .environment(\.conversationScrollBy, launch.scrollBy)
        .environment(\.composerPreset, launch.composer)
        .environment(\.dictationEar, launch.composer.ear)
        .task {
            if real || (launch.unpaired && launch.screen == .home) {
                if let p = await pairing.restore(), paired == nil { switchToHost(p) }
                checked = true
            } else {
                link.start()
                #if DEBUG
                if launch.reconnecting, let fake = client as? FakeEngineClient {
                    try? await Task.sleep(for: .seconds(2))
                    await fake.setHoldsDial(true)
                    await fake.dropLink()
                }
                #endif
                await cards.load(); cards.start(); notices.start()
            }
            let stream = await client.events()
            await withTaskExecutorPreference(OwnQueue.link) {
                for await event in stream {
                    if Task.isCancelled { break }
                    switch event {
                    case .hostChanged(let active): switchToHost(active)
                    case .answerFinished where UIApplication.shared.applicationState == .active:
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    default: break
                    }
                }
            }
        }
        .task(id: checked ? AlertDestination.shared.look(bots.connection) : nil) {
            let alerts = AlertDestination.shared
            guard keeps || launch.answersNotifications, checked, let route = alerts.route, let host = await alerts.host(of: route, client, app: .moss), !Task.isCancelled else { return }
            switchToHost(host)
            showSettings = false
            showCards = false
            showNotices = false
            if let id = route.bot {
                guard let bot = await alerts.find(for: route, client, gone: "That bot isn't there any more.", { try await client.bots().first { $0.id == id } }) else { return }
                botTab = .chat
                showSearch = false
                settingsBot = nil; lookBot = nil
                showNewBot = false
                select(bot, on: host)
            }
            if let card = route.card, !Task.isCancelled { looseCard = card; showCards = true }
            if !Task.isCancelled { alerts.done(route) }
        }
        .task(id: launch.screen) {
            #if DEBUG
            if let pressed = launch.pressed { AlertDestination.shared.open(host: pressed[0], bot: pressed[1], session: nil) }
            if launch.handedFile {
                let file = FileManager.default.temporaryDirectory.appending(path: "Notes.txt")
                try? Data("Milk, eggs, bread".utf8).write(to: file)
                PhoneDoors.shared.take(file)
            }
            if launch.screen == .pairWords {
                if launch.pairLink { await pairing.opened(PairingAddress.sample(for: launch.pairLinkOther ? .code : .moss)) }
                else { await pairing.scanned("moss-pair:sample") }
            }
            #endif
        }
    }
}

/// The windows of MOSS Code on an iPad: the app's own, and those that hold one session each.
@MainActor @Observable public final class CodeWindows {
    public static let session = "session"
    static let shared = CodeWindows()
    /// The one that answers what comes from outside (a notification, a link, Siri): the app's own that was used last, and a session's only where there is none.
    fileprivate(set) var lead: UUID?
    /// What is written and not sent is the same in every window.
    static let drafts = HostDraftStore()
    /// Another window is still in front: the link stays.
    static var inFront: Bool { UIApplication.shared.connectedScenes.contains { [.foregroundActive, .foregroundInactive].contains($0.activationState) } }
}

extension EnvironmentValues {
    /// A session can have a window of its own; not in the demo.
    @Entry var ownWindows = true
}

private struct OneOfTheWindows: ViewModifier {
    let me: UUID
    /// The app's own, not a session's.
    let own: Bool
    @Environment(\.scenePhase) private var phase
    func body(content: Content) -> some View {
        content
            .onChange(of: CodeWindows.shared.lead, initial: true) { _, lead in if lead == nil { CodeWindows.shared.lead = me } }
            .onChange(of: phase, initial: true) { _, phase in
                if phase == .active, own || UIApplication.shared.connectedScenes.count == 1 { CodeWindows.shared.lead = me }
            }
            .onDisappear { if CodeWindows.shared.lead == me { CodeWindows.shared.lead = nil } }
    }
}

private extension View {
    /// `on` stays as it is for as long as the view is there.
    @ViewBuilder func only<V: View>(_ on: Bool, @ViewBuilder _ more: (Self) -> V) -> some View { if on { more(self) } else { self } }
}

/// The MOSS Code app: the sessions with coding agents, and what needs the person.
public struct MossCodeRoot: View {
    /// This window holds this session (an iPad's, beside the app's own).
    private let window: String?
    @State private var windowOpened = false
    @State private var me = UUID()
    private var leads: Bool { CodeWindows.shared.lead == me }
    @State private var client: any EngineClient
    @State private var sessions: SessionsListModel
    @State private var notices: NoticesModel
    @State private var showNotices: Bool
    @State private var cards: CardsModel
    @State private var pairing: PairingModel
    @State private var settings: SettingsModel
    @State private var paired: PairedComputer?
    /// The page of Settings a yes on a card leads to.
    @State private var settingsAt: String?
    @State private var showSettings: Bool
    @State private var selectedSetting: SettingsPage?
    @State private var showNew: Bool
    @State private var showNewProject = false
    /// An environment's screen, opened from Environments; it stays while the phone switches hosts.
    @State private var environmentScreen: EnvironmentScreenModel?
    @State private var newSession: NewSessionModel
    /// The open conversation and drafts are scoped to the paired host.
    @State private var drafts: HostDraftStore
    @State private var path: [SessionRow] = []
    @State private var trail = SessionTrail()
    @State private var showingTabs = false
    @State private var pages = CodePageSelection()
    @State private var directory: DirectoryPlace?
    @State private var archivedSessions = false
    @State private var searchingSessions = false
    @State private var libraryOpen = false
    /// The session opened last on each environment.
    @State private var lastOpened: [String: String] = [:]
    /// The sessions list, revealed at the left.
    @State private var sidebarOpen: Bool
    @State private var addingEnvironment = false
    @State private var addEnvironmentModel: PairingModel?
    /// The hosts and the profile at the panel's bottom edge.
    @State private var hostsRail: HostsRailModel
    @State private var tab = CodeTab.home
    @State private var showCards = false
    /// The card of no conversation that the notifications open at.
    @State private var looseCard: String?
    @State private var checked: Bool
    /// The tab bar, its sheets, and the grace the app asks for when it is put away.
    @State private var bar: TabBarModel
    @State private var previewShard: Bool
    @State private var link: LinkKeeper
    @Environment(\.scenePhase) private var scenePhase
    private let launch: AppLaunch
    private let real: Bool
    /// The demo (`DemoPhone`): a person uses it as the real app, and nothing of it is kept on the phone or told to the system.
    private let demo: Bool
    private var keeps: Bool { real && !demo }
    /// The page before the first message (`WhereMessagesGo`).
    @State private var asksFirst: Bool

    public init(launch: AppLaunch = .fromProcess(), engine: (any EngineClient)? = nil, window: String? = nil) {
        self.init(launch: launch, engine: engine, demo: false, window: window)
    }
    init(launch given: AppLaunch, engine: (any EngineClient)?, demo: Bool, window: String? = nil) {
        self.window = window
        // Release: always the engine given (the real client); Debug: the fake when none is given or a picture asks.
        #if DEBUG
        let real = engine != nil && !given.explicit
        #else
        let real = true
        #endif
        self.real = real
        self.demo = demo
        let keeps = real && !demo
        _asksFirst = State(initialValue: WhereMessagesGo.asks(keeps))
        // Launch arguments drive the fake only: on the real client none of them applies (no bot made, no session started,
        // no file staged, no draft typed by anything but the person).
        var launch = real ? AppLaunch() : given
        if let window, !real { launch.screen = .session; launch.openID = window; launch.panels = [] }
        self.launch = launch
        _checked = State(initialValue: !real && !(launch.unpaired && launch.screen == .home))
        let c: any EngineClient = real ? (engine ?? NoEngineClient()) : Fake.client(launch)
        _client = State(initialValue: c)
        let draftStore = keeps ? CodeWindows.drafts : HostDraftStore()
        _drafts = State(initialValue: draftStore)
        let list = SessionsListModel(client: c)
        _sessions = State(initialValue: list)
        let barStore: BarStore = keeps && window == nil ? DefaultsBarStore() : MemoryBarStore(launch.barSeed.map { [Fake.computerName: $0] } ?? [:], chatLast: launch.chatLast)
        let tabBar = TabBarModel(client: c, sessions: list,
                                 store: barStore,
                                 computer: real ? "" : Fake.computerName,
                                 hostID: "default",
                                 draftStore: draftStore)
        tabBar.fixedDestinations = true
        _bar = State(initialValue: tabBar)
        // The bar dials on the return (and follows its sessions again); its conversations show the quiet line meanwhile.
        let keeper = LinkKeeper(client: c, grace: BackgroundGrace(), window: launch.reconnecting ? .seconds(3600) : LinkKeeper.window, dial: { await tabBar.returnedToFront() })
        tabBar.link = keeper
        _link = State(initialValue: keeper)
        _notices = State(initialValue: NoticesModel(client: c))
        _showNotices = State(initialValue: launch.screen == .notices)
        _cards = State(initialValue: real ? CardsModel(client: c, app: .code) : CardsModel(client: c, app: .code, now: { Fake.now }))
        _pairing = State(initialValue: PairingModel(client: c, app: .code))
        let st = SettingsModel(client: c, app: .code, version: SettingsModel.bundleVersion()); st.confirmingUnpair = launch.confirmUnpair
        _settings = State(initialValue: st)
        // On the real engine the client names the computer it is linked to.
        _newSession = State(initialValue: NewSessionModel(client: c, computer: real ? "" : Fake.computerName, places: barStore))
        _paired = State(initialValue: real || launch.unpaired ? nil : PairedComputer(name: Fake.computerName, deviceName: Fake.phoneName))
        _showCards = State(initialValue: launch.screen == .cards)
        _showSettings = State(initialValue: launch.screen == .settings)
        _showNew = State(initialValue: launch.screen == .newSession)
        #if DEBUG
        _showNewProject = State(initialValue: !real && launch.scenario == .projects && launch.openID == "create-project")
        #endif
        _previewShard = State(initialValue: launch.screen == .barEdit)
        _showingTabs = State(initialValue: launch.screen == .barIcons)
        if launch.screen == .environments { _tab = State(initialValue: .environments) }
        if launch.screen == .environments, let id = launch.openID { _newSession.wrappedValue.environment = id }
        if launch.screen == .canvas { _tab = State(initialValue: .canvas) }
        _sidebarOpen = State(initialValue: launch.screen == .sessions || launch.sidebar)
        _hostsRail = State(initialValue: HostsRailModel(client: c, app: .code))
        _pages = State(initialValue: CodePageSelection(opens: launch.panels))
        if [.session, .barIcons, .barEdit].contains(launch.screen), var s = Fake.sessions.first(where: { $0.id == (launch.openID ?? "c2") }) {
            #if DEBUG
            // As the list gives it: how far the person has seen it.
            if [FakeEngineClient.Scenario.newReplies, .newRepliesDone].contains(launch.scenario) { s.seen = SampleData.newRepliesSeen }
            if [FakeEngineClient.Scenario.closingCard, .closingCardJa].contains(launch.scenario), s.id == "c1" { s = SampleData.withClosing(s, japanese: launch.scenario == .closingCardJa) }
            if launch.scenario == .codePlan { s.level = "plan:ask-risky" }
            #endif
            _path = State(initialValue: [s])
            tabBar.show(s.id)
        }
    }

    private func switchToHost(_ next: PairedComputer?, removedHostID: String? = nil) {
        if let removedHostID { drafts.clear(host: removedHostID) }
        if next?.id == paired?.id && (next != nil) == (paired != nil) { return }
        trail = SessionTrail()
        showingTabs = false
        pages = CodePageSelection()
        directory = nil; libraryOpen = false; searchingSessions = false; archivedSessions = false
        bar.stop()
        ShardLibrary.shared.tabDesign = .standard
        settings = SettingsModel(client: client, app: .code)
        sessions.stopListening()
        cards.stopListening()
        notices.stopListening()
        link.stop()
        path = []
        tab = .home
        showCards = false
        showNotices = false
        showNew = false
        showNewProject = false
        previewShard = false
        if let next {
            let newSessions = SessionsListModel(client: client)
            let newStore: BarStore = keeps && window == nil ? DefaultsBarStore(hostID: next.id) : MemoryBarStore()
            let newBar = TabBarModel(
                client: client,
                sessions: newSessions,
                store: newStore,
                computer: next.name,
                hostID: next.id,
                draftStore: drafts
            )
            let newLink = LinkKeeper(client: client, grace: BackgroundGrace(), window: launch.reconnecting ? .seconds(3600) : LinkKeeper.window, dial: { await newBar.returnedToFront() })
            newBar.fixedDestinations = true
            newBar.link = newLink
            let newNotices = NoticesModel(client: client)
            let newCards = real ? CardsModel(client: client, app: .code) : CardsModel(client: client, app: .code, now: { Fake.now })
            let newSessionModel = NewSessionModel(client: client, computer: real ? "" : next.name, places: newStore)
            sessions = newSessions
            bar = newBar
            link = newLink
            notices = newNotices
            cards = newCards
            newSession = newSessionModel
            paired = next
            newLink.start()
            newCards.start()
            newNotices.start()
        } else {
            showSettings = false
            paired = nil
            pairing.retry()
        }
    }

    private func pairedBody(_ paired: PairedComputer) -> some View {
        SideDrawer(open: $sidebarOpen, fullWidth: true) {
            sessionsList(paired)
        } content: {
            ZStack {
                switch tab {
                case .home:
                    home(paired)
                case .canvas:
                    NavigationStack {
                        SessionMap(sessions: sessions, client: client, open: openRow)
                            .toolbar { ToolbarItem(placement: .topBarLeading) { SidebarButton { sidebarOpen = true } } }
                    }
                case .environments:
                    NavigationStack {
                        EnvironmentList(sessions: sessions, client: client, open: openRow, draft: newSession) { row in
                            startBeside(row)
                            path = []
                            tab = .home
                        }
                        .safeAreaBar(edge: .bottom, spacing: 0) {
                            PhoneBar(fadesInto: Theme.panel) {
                                CodeHome(model: newSession, sessions: sessions, client: client, host: paired, onOpen: openCreated, browsing: true, compact: true)
                            }
                        }
                        .scrollEdgeEffectStyle(.soft, for: .bottom)
                        .endsAtTabs()
                        .toolbar { ToolbarItem(placement: .topBarLeading) { SidebarButton { sidebarOpen = true } } }
                    }
                }
            }
            .phoneTabs($tab, items: CodeTab.icons, codeHome: .home)
            .modifier(PanelColumn(pages: pages, shown: tab == .home))
        }
        .id(paired.id)
        .task(id: "\(sidebarOpen)\(paired.id)") { await hostsRail.follow(whileOpen: sidebarOpen) }
        .focusedSceneValue(\.codeKeys, sessionKeys)
        .environment(\.openSessionTabs, { showingTabs = true })
        .sheet(isPresented: $showingTabs) {
            CodeSessionTabs(bar: bar) { row in
                showingTabs = false
                openRow(row)
            }
        }
        .task(id: paired.id) { await settings.run() }
        .onChange(of: settings.shardDesign, initial: true) { _, value in
            ShardLibrary.shared.tabDesign = value
        }
        .environment(sessions)
        .environment(\.waitingCards, cards.cards)
        .onChange(of: sessions.sessions.first { $0.id == path.last?.id }?.archived) { _, archived in
            if archived == true { path = []; sidebarOpen = true }
        }
        .environment(\.personalShard, settings.shardDesign)
        .onChange(of: sessions.removedIDs) { _, deleted in
            if let id = path.last?.id, deleted.contains(id) { path = []; sidebarOpen = true }
        }
        .environment(\.codeAppearance, CodeAppearance(entries: settings.environments.first(where: \.isSelf)?.entries ?? []))
        .task {
            guard launch.cycleDrawer else { return }
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(2)) } catch { return }
                sidebarOpen.toggle()
            }
        }
    }

    private var sessionKeys: CodeKeys? {
        guard !cardsCovered, !currentPlace.overlay else { return nil }
        func step(_ direction: Int) -> (() -> Void)? {
            guard let row = bar.adjacentTab(direction) else { return nil }
            return { openRow(row) }
        }
        var close: (() -> Void)?
        if tab == .home, !sidebarOpen, let id = path.last?.id, bar.isOnBar(id) {
            close = {
                let next = bar.adjacentTab(1)
                bar.remove(id)
                if let next, next.id != id { openRow(next) } else { path = [] }
            }
        }
        return CodeKeys(create: { sidebarOpen = false; path = []; tab = .home },
                        search: { sidebarOpen = true; searchingSessions = true },
                        settings: { sidebarOpen = false; selectedSetting = nil; showSettings = true },
                        tabs: { showingTabs = true }, back: revisit(-1), forward: revisit(1),
                        close: close, next: step(1), previous: step(-1), items: bar.items, pick: openRow)
    }

    /// A new session in this one's folder, or a new chat.
    private func startBeside(_ row: SessionRow) {
        Task { await newSession.beside(row, linked: paired?.name) }
    }

    /// Another version of the chat on the screen, at the message that has versions.
    private func openVersion(_ id: String, at: Int64?, unsent: String?) async {
        if !sessions.sessions.contains(where: { $0.id == id }) { await sessions.load() }
        guard let row = sessions.sessions.first(where: { $0.id == id }) else { return }
        let model = bar.conversation(for: row)
        model.startsAt = at
        if let unsent { model.putBack(unsent) }
        openRow(row)
    }

    /// From a coding agent's card in "Needs you": its session is on show, and the list is away.
    private func openCardSession(_ id: String) async -> Bool {
        guard let row = (real ? sessions.sessions : Fake.sessions).first(where: { $0.id == id }) else { return false }
        showCards = false
        openRow(row)
        return true
    }
    private func openRow(_ row: SessionRow) {
        path = [row]
        tab = .home
        sidebarOpen = false
    }

    private var currentPlace: SessionTrail.Place {
        if showSettings { return .settings(pages.settings) }
        if showCards { return .cards }
        if showNotices { return .notices }
        if showNew { return .newSession }
        if showNewProject { return .newProject }
        if previewShard { return .shard }
        if sidebarOpen {
            if let directory { return .directory(directory) }
            if libraryOpen { return .library }
            if searchingSessions { return .search }
            if archivedSessions { return .archive }
        }
        switch tab {
        case .canvas: return .canvas
        case .environments: return .environments
        case .home:
            guard let id = path.last?.id else { return .home }
            if let (session, panel) = pages.panel, id == session { return .panel(id, panel) }
            if let (session, place) = pages.work, id == session { return .work(id, place) }
            return .session(id)
        }
    }

    private func revisit(_ step: Int) -> (() -> Void)? {
        guard let spot = trail.destination(step, among: sessions.rows) else { return nil }
        return {
            trail.go(to: spot.index)
            clearTheWay()
            directory = nil; libraryOpen = false; searchingSessions = false; archivedSessions = false
            pages.panel = nil; pages.work = nil; sidebarOpen = false
            if let id = spot.place.sessionID, let row = sessions.rows.first(where: { $0.id == id && $0.archived != true }) {
                openRow(row)
            }
            switch spot.place {
            case .home: tab = .home; path = []
            case .session: break
            case .panel(let id, let panel): pages.panel = (id, panel)
            case .work(let id, let place): pages.work = (id, place)
            case .canvas: tab = .canvas
            case .environments: tab = .environments
            case .notices: showNotices = true
            case .cards: showCards = true
            case .settings(let saved): pages.settings = saved; showSettings = true
            case .directory(let place): sidebarOpen = true; directory = place
            case .archive: sidebarOpen = true; archivedSessions = true
            case .library: sidebarOpen = true; libraryOpen = true
            case .search: sidebarOpen = true; searchingSessions = true
            case .newSession: showNew = true
            case .newProject: showNewProject = true
            case .shard: previewShard = true
            }
        }
    }

    // MARK: From outside the app

    private var listedSessions: [SessionRow] {
        sessions.rows.filter { $0.archived != true && $0.isListed }.sorted { $0.updatedAt > $1.updatedAt }
    }
    private func ready(for door: PhoneDoor?) -> Bool {
        guard checked, let paired, let door else { return false }
        switch door {
        case .newSession, .bot, .newMessage: return true
        case .session(_, let host): return (host != nil && host != paired.id) || (sessions.loaded && !sessions.loadFailed)
        case .file: return sessions.loaded && !sessions.loadFailed
        }
    }
    private var outside: OutsideDoors.Listed? {
        guard let paired else { return checked ? .unpaired : nil }
        guard sessions.loaded, !sessions.loadFailed else { return nil }
        return .items(listedSessions.map { DoorItem(host: paired.id, subject: $0.id, name: $0.title ?? $0.untitled, place: paired.shown, at: $0.updatedAt) })
    }
    private func open(_ door: PhoneDoor) async -> Bool {
        let doors = PhoneDoors.shared
        guard let paired else { return false }
        switch door {
        case .session(let id, let host):
            if let host, host != paired.id {
                let other: PairedComputer
                do { other = try await client.selectHost(id: host) } catch { doors.note = await HostSwitch.words(for: error, to: host, client, app: .code); return true }
                // Its sessions are read first; then this is asked again.
                switchToHost(other)
                return false
            }
            clearTheWay()
            if let row = sessions.sessions.first(where: { $0.id == id }) { openRow(row) } else { doors.note = phoneText("That session isn't there any more.") }
        case .newSession(let words):
            clearTheWay()
            sidebarOpen = false
            path = []
            tab = .home
            if !words.isEmpty { newSession.firstMessage = newSession.firstMessage.isEmpty ? words : newSession.firstMessage + "\n\n" + words }
            doors.writeIn = PhoneDoors.start
        case .file(let file):
            clearTheWay()
            let last = path.last?.id ?? lastOpened[paired.id] ?? (keeps ? UserDefaults.standard.string(forKey: DefaultsBarStore.lastSessionKey(paired.id)) : nil)
            guard let row = listedSessions.first(where: { $0.id == last }) ?? listedSessions.first else {
                doors.stop(file)
                doors.note = phoneText("Start a session first, then open the file again.")
                return true
            }
            openRow(row)
            doors.land(file, in: row.id)
        case .bot, .newMessage: break
        }
        return true
    }
    private func chose(_ id: String) {
        if let row = sessions.sessions.first(where: { $0.id == id }) { openRow(row) }
    }
    /// The page the person asked for is what they see now: nothing stands over it.
    private func clearTheWay() {
        showSettings = false; showCards = false; showNotices = false; showNew = false; showNewProject = false
        previewShard = false; addingEnvironment = false; environmentScreen = nil
        showingTabs = false
    }
    private func keepLast(_ row: SessionRow?, on host: PairedComputer) {
        guard let row else { return }
        lastOpened[host.id] = row.id
        if keeps, window == nil { UserDefaults.standard.set(row.id, forKey: DefaultsBarStore.lastSessionKey(host.id)) }
    }

    private func home(_ paired: PairedComputer) -> some View {
        NavigationStack {
            Group {
                if let row = path.last {
                    conversation(sessions.sessions.first { $0.id == row.id } ?? row)
                } else {
                    CodeHome(model: newSession, sessions: sessions, client: client, host: paired, onOpen: openCreated, hour: real ? nil : 19)
                        .toolbar {
                            ToolbarItem(placement: .topBarLeading) { SidebarButton { sidebarOpen = true } }
                            ToolbarItem(placement: .topBarTrailing) {
                                PrivateChatButton(client: client, computer: paired.name, cards: cards, connected: sessions.connection == .connected)
                            }
                            if !demo {
                                ToolbarItem(placement: .topBarTrailing) {
                                    Button(phoneText("New project"), moss: .peopleAdd) { showNewProject = true }
                                        .accessibilityIdentifier("new-project")
                                }
                            }
                        }
                }
            }
        }
    }

    private func openCreated(_ row: SessionRow, _ message: String) {
        // The conversation sends once its initial history and offers are ready. Failed sends keep the draft.
        _ = bar.conversation(for: row, autoSend: message.isEmpty ? nil : message)
        path = [row]
        tab = .home
    }

    private func sessionsList(_ paired: PairedComputer) -> some View {
        SessionsSidebar(model: sessions, cards: cards, computer: paired.name, notices: notices, current: path.last?.id,
                        onPick: openRow,
                        settings: settings,
                        onSettings: { destination in selectedSetting = destination; sidebarOpen = false; showSettings = true },
                        onBell: { showCards = true },
                        onNew: { sidebarOpen = false; path = []; tab = .home },
                        onNewProject: { sidebarOpen = false; showNewProject = true }, onNotices: { showNotices = true },
                        onAddEnvironment: {
                            addEnvironmentModel = settings.pairingModelForAddHost()
                            addingEnvironment = true
                        },
                        client: client, onClose: { sidebarOpen = false },
                        onProject: { row in
                            startBeside(row)
                            path = []
                            tab = .home
                            sidebarOpen = false
                        },
                        composer: CodeHome(model: newSession, sessions: sessions, client: client, host: paired,
                                           onOpen: { row, message in
                                               sidebarOpen = false
                                               openCreated(row, message)
                                           }, browsing: true, compact: true),
                        hosts: hostsRail.hosts,
                        onSwitchHost: { host in
                            sidebarOpen = false
                            Task { if let next = await hostsRail.switchTo(host) { switchToHost(next) } }
                        }, archived: $archivedSessions, searching: $searchingSessions, showLibrary: $libraryOpen,
                        place: $directory, back: revisit(-1), forward: revisit(1))
            .phoneTabs(Binding(get: { tab }, set: { destination in
                tab = destination
                sidebarOpen = false
            }), items: CodeTab.icons, codeHome: .home)
    }

    /// A session's conversation, kept by the bar's model (a bar session's stays alive with its scroll place and draft).
    @ViewBuilder private func conversation(_ s: SessionRow) -> some View {
        let model = s.id == path.last?.id ? bar.conversation(for: s, autoSend: launch.sendsOnOpen) : (bar.keptConversation(s.id) ?? bar.conversation(for: s))
        ConversationScreen(model: model, cards: cards)
            .environment(\.linkedEnvironment, paired?.name)
            .accessibilityElement(children: sidebarOpen ? .ignore : .contain)
            .accessibilityHidden(sidebarOpen)
            .id("\(paired?.id ?? "")::\(s.id)")
            .environment(\.sessionControls, SessionControls(row: s, open: { sidebarOpen = true }, create: { path = [] }, openSession: openRow, cards: cards, opens: { panel in
                switch panel {
                case .changes: sessions.openingChanges = s.id
                case .sideChat(let chat, let unsent): sessions.keepQuestion(unsent, in: chat); sessions.openingSideChat = chat
                case .ask(let about): sessions.askingBeside = .init(session: s.id, about: about)
                case .version(let id, let at, let unsent): Task { await openVersion(id, at: at, unsent: unsent) }
                case .model, .permissions: break
                }
            }, client: client, back: revisit(-1), forward: revisit(1)))
    }

    /// What follows the app's own life: the shown session, the keyboard, the app put away and brought back, the bar's start.
    private func living<V: View>(_ v: V, _ paired: PairedComputer) -> some View {
        v
            .onChange(of: path) { _, p in bar.show(p.last?.id); if let row = p.last { newSession.opened(row) }; keepLast(p.last, on: paired) }
            .environment(\.codePages, pages)
            .onChange(of: currentPlace, initial: true) { _, place in trail.open(place) }
            .onChange(of: scenePhase) { _, phase in sceneChanged(phase) }
            .task(id: paired.id) { bar.computer = paired.name; await bar.start() }
    }

    private func sceneChanged(_ phase: ScenePhase) {
        switch phase {
        // Put away: ask iOS for the short time it grants so the link keeps working; no background mode is used.
        case .background: if !CodeWindows.inFront { link.wentToBackground() }
        // Back: give the time back and dial at once; the core follows every bar session again from its last event.
        case .active: Task { await link.returnedToFront(); await settings.reloadSettings() }
        default: break
        }
    }

    private var cardsCovered: Bool { addingEnvironment || showCards || showSettings || showNew || showNewProject || showNotices || showingTabs || previewShard || environmentScreen != nil || PhoneDoors.shared.moving != nil }

    public var body: some View {
        Group {
            if paired != nil, asksFirst {
                WhereMessagesGoPage(app: .code) { asksFirst = false }
            } else if let paired {
                living(pairedBody(paired), paired)
                .sheet(isPresented: $addingEnvironment, onDismiss: { addEnvironmentModel = nil }) {
                    if let addEnvironmentModel {
                        PairingScreen(model: addEnvironmentModel, appName: "MOSS Code", simulatedCamera: !real,
                                      onCancel: { addingEnvironment = false }, onPaired: { added in
                            addingEnvironment = false
                            sidebarOpen = false
                            Task {
                                await settings.hostAdded(added)
                                switchToHost(added)
                            }
                        })
                    }
                }
                .sheet(isPresented: $previewShard) { NavigationStack { ShardCreator(model: settings) } }
                // A sheet over the stack covers its cards (the Needs You sheet's own cards are not under it).
                .environment(\.cardsCovered, cardsCovered)
                .fullScreenCover(item: $environmentScreen) { EnvironmentScreenSheet(model: $0, appName: "MOSS Code", app: .code, simulatedCamera: !real) }
                .task {
                    guard let asked = launch.environmentScreen, environmentScreen == nil else { return }
                    environmentScreen = EnvironmentScreenModel(name: asked == "?" ? nil : asked, client: client, app: .code) { switchToHost($0) }
                }
                .environment(\.openEnvironmentScreen, { name in
                    environmentScreen = EnvironmentScreenModel(name: name, client: client, app: .code) { switchToHost($0) }
                })
                .sheet(isPresented: $showNotices) { NoticesSheet(model: notices, onDone: { showNotices = false }) }
                .sheet(isPresented: $showCards) {
                    NeedsYouSheet(cards: cards, who: { c in c.session.flatMap { id in (real ? sessions.sessions : Fake.sessions).first { $0.id == sessions.beside.session(of: id) ?? id }?.title } ?? phoneText("A session") }, onDone: { showCards = false })
                        .environment(\.openCardSession, openCardSession)
                }
                .modifier(OpensSetUp(cards: cards, client: client, app: .code, others: $showCards, asked: launch.settingsTab) { settingsAt = $0; showSettings = true })
                .sheet(isPresented: $showSettings) {
                    SettingsScreen(
                        model: settings,
                        appName: "MOSS Code",
                        simulatedCamera: !real,
                        cards: cards,
                        onHostChanged: { next, removed in switchToHost(next, removedHostID: removed) },
                        onUnpaired: { switchToHost(nil) },
                        onDone: { showSettings = false }
                    )
                    .environment(\.settingsOpensAt, settingsAt ?? launch.settingsTab)
                    .environment(\.startsSession, { sidebarOpen = false; path = []; tab = .home })
                    .environment(\.codeSetting, selectedSetting)
                    .environment(\.codePages, pages)
                    .onDisappear { settingsAt = nil; selectedSetting = nil; pages.settings = [] }
                }
                .sheet(isPresented: $showNewProject) {
                    if demo {
                        NavigationStack {
                            Text("Pair an environment to create projects, use terminals and manage connections.")
                                .foregroundStyle(Theme.subtle).multilineTextAlignment(.center).padding()
                                .navigationTitle("New project")
                                .toolbar { ScreenClose { showNewProject = false } }
                        }
                    } else {
                        ProjectStartSheet(client: client, host: paired, sessions: sessions) { row in
                            showNewProject = false
                            if let row { openRow(row) }
                        }
                    }
                }
                .sheet(isPresented: $showNew) {
                    NewSessionScreen(model: newSession, onStarted: { id in
                        showNew = false
                        Task {
                            await sessions.load()
                            if let row = sessions.sessions.first(where: { $0.id == id }) { path = [row] }
                        }
                    }, onCancel: { showNew = false })
                }
            } else if !checked || pairing.restoring {
                DaybreakConnecting(loading: phoneText("Connecting to your environments"), retry: {
                    guard !pairing.restoring else { return }
                    if let active = await pairing.restore(), paired == nil { switchToHost(active) }
                    checked = true
                })
            } else {
                PairingScreen(model: pairing, appName: "MOSS Code", simulatedCamera: !real, welcome: launch.screen != .pairScan) { switchToHost($0) }
            }
        }
        .modifier(LooseCardLine(cards: cards, covered: showCards || showSettings || paired == nil, bars: true) { looseCard = $0.id; showCards = true })
        .modifier(DaybreakArrival(destination: PhoneDestination(app: .code, client: client, host: paired, simulated: !real,
                                                                change: { switchToHost($0) }),
                                  bars: true,
                                  preview: launch.daybreakPreview, previewGone: launch.daybreakGone, opening: launch.daybreakOpening))
        .reportsAnswers(.code)
        .tint(Theme.accent)
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .preferredColorScheme(launch.dark ? .dark : nil)
        .environment(\.linkReconnecting, link.reconnecting)
        .background { if real { WindowInput(client: client) } }
        .modifier(CardsHearTheApp(cards: cards))
        .onChange(of: scenePhase) { _, phase in
            guard phase == .active, checked, real else { return }
            Task {
                if let restored = await pairing.restore(), paired == nil { switchToHost(restored) }
            }
        }
        .only(window == nil) { page in page
            .opensPairingLinks(pairing, appName: "MOSS Code", checked: checked, paired: paired != nil, off: demo)
            .modifier(OutsideDoors(app: .code, client: client, ready: ready(for: PhoneDoors.shared.asked?.door), listed: outside, keep: real, off: demo,
                                   places: listedSessions.map { FilePlace(id: $0.id, name: $0.title ?? $0.untitled) }, leads: leads,
                                   open: open, choose: chose))
        }
        .environment(\.nowMs, real ? nil : Fake.now)
        .restWatched()
        .environment(\.moreOptionsOpen, launch.moreOptions)
        .environment(\.conversationStartsAtTop, launch.scrollTop)
        .environment(\.conversationScrollTo, launch.scrollTo)
        .environment(\.searchOpensAtLaunch, launch.searchOpen)
        .environment(\.settingsOpensAt, launch.settingsTab)
        .environment(\.conversationScrollBy, launch.scrollBy)
        .environment(\.composerPreset, launch.composer)
        .environment(\.dictationEar, launch.composer.ear)
        .task {
            if real || (launch.unpaired && launch.screen == .home) {
                if let p = await pairing.restore(), paired == nil { switchToHost(p) }
                checked = true
            } else {
                link.start()
                #if DEBUG
                if launch.reconnecting, let fake = client as? FakeEngineClient {
                    try? await Task.sleep(for: .seconds(2))
                    await fake.setHoldsDial(true)
                    await fake.dropLink()
                }
                #endif
                await cards.load(); cards.start(); notices.start()
            }
            let stream = await client.events()
            await withTaskExecutorPreference(OwnQueue.link) {
                for await event in stream {
                    if Task.isCancelled { break }
                    switch event {
                    case .hostChanged(let active): switchToHost(active)
                    case .answerFinished where UIApplication.shared.applicationState == .active:
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    default: break
                    }
                }
            }
        }
        .only(!demo) { $0.modifier(OneOfTheWindows(me: me, own: window == nil)) }
        .environment(\.ownWindows, !demo)
        // A window of a session's own opens at it once its environment's list is there; one that isn't in it any more leaves the start page.
        .task(id: window == nil || !checked ? nil : paired?.id) {
            guard real, let window, checked, paired != nil, !windowOpened else { return }
            windowOpened = true
            await sessions.load()
            if let row = sessions.sessions.first(where: { $0.id == window }) { openRow(row) }
        }
        .task(id: checked && leads ? AlertDestination.shared.look(sessions.connection) : nil) {
            let alerts = AlertDestination.shared
            guard keeps || launch.answersNotifications, checked, leads, let route = alerts.route, let host = await alerts.host(of: route, client, app: .code), !Task.isCancelled else { return }
            switchToHost(host)
            showSettings = false
            showCards = false
            showNotices = false
            if let id = route.session {
                guard let row = await alerts.find(for: route, client, gone: "That session isn't there any more.", { try await client.sessions().first { $0.id == id } }) else { return }
                showNew = false
                // A side chat opens over the session it stands beside.
                if let of = row.sideOf {
                    await sessions.load()
                    if let main = sessions.sessions.first(where: { $0.id == of }) { openRow(main); sessions.openingSideChat = row.id }
                } else { openRow(row) }
            }
            if let card = route.card, !Task.isCancelled { looseCard = card; showCards = true }
            if !Task.isCancelled { alerts.done(route) }
        }
        .task(id: launch.screen) {
            #if DEBUG
            if let pressed = launch.pressed { AlertDestination.shared.open(host: pressed[0], bot: nil, session: pressed[1]) }
            if ProcessInfo.processInfo.arguments.contains("-newSessionDoor") { PhoneDoors.shared.open(.newSession(words: "")) }
            if launch.handedFile {
                let file = FileManager.default.temporaryDirectory.appending(path: "Notes.txt")
                try? Data("Milk, eggs, bread".utf8).write(to: file)
                PhoneDoors.shared.take(file)
            }
            if launch.screen == .pairWords {
                if launch.pairLink { await pairing.opened(PairingAddress.sample(for: launch.pairLinkOther ? .moss : .code)) }
                else { await pairing.scanned("moss-pair:sample") }
            }
            #endif
            #if DEBUG
            if let chat = launch.sideChat { sessions.openingSideChat = chat }
            if launch.startNew {
                await newSession.load()
                if let id = await newSession.start() { await sessions.load(); if let row = sessions.sessions.first(where: { $0.id == id }) { path = [row] } }
            }
            #endif
        }
    }
}

/// A yes to "Set up GitHub?" opens that connector's page, where its steps and fields are: in Settings, or by itself for one of another environment. The
/// sheet the card was in goes first.
private struct OpensSetUp: ViewModifier {
    let cards: CardsModel
    let client: EngineClient
    let app: PhoneApp
    @Binding var others: Bool
    /// For pictures (Debug): `there|Laptop|moss/github`.
    var asked: String?
    let open: (String) -> Void
    @State private var there: SetUpPlace?
    func body(content: Content) -> some View {
        content.onChange(of: cards.setUpAsked) { _, place in
            guard let place else { return }
            cards.setUpOpened()
            let wait = others
            others = false
            Task {
                // One sheet leaves before the next comes.
                if wait { try? await Task.sleep(for: .milliseconds(600)) }
                if place.there == nil { open("plugins|" + place.plugin) } else { there = place }
            }
        }
        .sheet(item: $there) { place in SetUpThereSheet(client: client, app: app, place: place, onDone: { there = nil }) }
        #if DEBUG
        .onAppear {
            let part = asked?.split(separator: "|").map(String.init) ?? []
            if part.count == 3, part[0] == "there" { there = SetUpPlace(plugin: part[2], there: part[1]) }
        }
        #endif
    }
}
