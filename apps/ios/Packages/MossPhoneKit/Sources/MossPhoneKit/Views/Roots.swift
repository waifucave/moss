import SwiftUI

/// What the process was asked to show, for pictures and tests of the apps (`-screen`, `-scenario`). Real runs pass none.
/// The launch arguments are read in a Debug build only: a Release build ignores every one of them, so there is no debugging door in it.
public struct AppLaunch {
    public enum Screen: String { case home, conversation, cards, pairScan, pairWords, sessions, session, settings, newSession, notices, barIcons, barEdit }
    public var screen: Screen = .home
    #if DEBUG
    public var scenario: FakeEngineClient.Scenario = .idle
    public init(screen: Screen = .home, scenario: FakeEngineClient.Scenario = .idle) { self.screen = screen; self.scenario = scenario }
    var unpaired: Bool { scenario == .unpaired }
    #else
    // A Release build has no fake and no scenario: it runs on the engine it was given.
    public init(screen: Screen = .home) { self.screen = screen }
    var unpaired: Bool { false }
    #endif

    public static func fromProcess(_ args: [String] = ProcessInfo.processInfo.arguments) -> AppLaunch {
        #if DEBUG
        var l = AppLaunch()
        if let i = args.firstIndex(of: "-screen"), i + 1 < args.count, let s = Screen(rawValue: args[i + 1]) { l.screen = s }
        if let i = args.firstIndex(of: "-scenario"), i + 1 < args.count {
            switch args[i + 1] {
            case "quiet": l.scenario = .quiet
            case "midTurn": l.scenario = .midTurn
            case "unpaired": l.scenario = .unpaired
            case "unreachable": l.scenario = .unreachable
            case "empty": l.scenario = .empty
            case "loading": l.scenario = .loading
            case "cardStates": l.scenario = .cardStates
            case "sendFails": l.scenario = .sendFails
            case "manyPaths": l.scenario = .manyPaths
            case "longCardChat": l.scenario = .longCardChat
            case "tallCardChat": l.scenario = .tallCardChat
            case "hugeCardChat": l.scenario = .hugeCardChat
            case "providerConsent": l.scenario = .providerConsent
            case "botLimit": l.scenario = .botLimit
            case "questionSwitch": l.scenario = .questionSwitch
            case "pluginOK": l.scenario = .pluginOK
            case "browserTab": l.scenario = .browserTab
            case "visualReply": l.scenario = .visualReply
            case "cardColours": l.scenario = .cardColours
            case "approvals": l.scenario = .approvals
            case "delivery": l.scenario = .delivery
            case "screenShare": l.scenario = .screenShare
            case "notices": l.scenario = .notices
            case "tabBar": l.scenario = .tabBar
            case "longNames": l.scenario = .longNames
            case "composerControls": l.scenario = .composerControls
            case "tabBarMany": l.scenario = .tabBarMany
            case "thinking": l.scenario = .thinking
            case "multiHost": l.scenario = .multiHost
            case "threeHosts": l.scenario = .threeHosts
            default: break
            }
        }
        l.startNew = args.contains("-startNew")
        l.confirmUnpair = args.contains("-confirmUnpair")
        l.scrollTop = args.contains("-scrollTop")
        l.sidebar = args.contains("-sidebar") || args.contains("-rail")
        l.cycleTabs = args.contains("-cycleTabs")
        l.cycleDrawer = args.contains("-cycleDrawer")
        l.searchOpen = args.contains("-searchOpen")
        l.reconnecting = args.contains("-reconnecting")
        if let i = args.firstIndex(of: "-open"), i + 1 < args.count { l.openID = args[i + 1] }
        if let i = args.firstIndex(of: "-settingsTab"), i + 1 < args.count { l.settingsTab = args[i + 1] }
        if let i = args.firstIndex(of: "-draft"), i + 1 < args.count { l.composer.draft = args[i + 1] }
        l.pairLink = args.contains("-pairLink") || args.contains("-pairLinkOther")
        l.pairLinkOther = args.contains("-pairLinkOther")
        l.newBot = args.contains("-newBot") || args.contains("-newBotTry")
        l.newBotTry = args.contains("-newBotTry")
        l.composer.file = args.contains("-file")
        if let i = args.firstIndex(of: "-controls"), i + 1 < args.count { l.composer.controls = args[i + 1] }
        l.composer.focus = args.contains("-focus"); l.composer.picker = args.contains("-picker")
        if let i = args.firstIndex(of: "-scrollTo"), i + 1 < args.count { l.scrollTo = args[i + 1] }
        if let i = args.firstIndex(of: "-scrollBy"), i + 1 < args.count, let by = Double(args[i + 1]) { l.scrollBy = CGFloat(by) }
        l.dark = args.contains("-dark")
        if l.screen == .pairScan || l.screen == .pairWords { l.scenario = .unpaired }
        // Any of these asks for a picture or a test: the app then runs on the fake (and the real client never sees one).
        l.explicit = args.contains { ["-screen", "-scenario", "-newBot", "-newBotTry", "-startNew", "-confirmUnpair", "-scrollTop", "-open", "-draft", "-file", "-focus", "-picker", "-scrollTo", "-scrollBy", "-dark", "-pairLink", "-pairLinkOther", "-controls", "-thinkingOpen", "-sidebar", "-rail", "-cycleTabs", "-cycleDrawer", "-searchOpen", "-settingsTab"].contains($0) }
        return l
        #else
        return AppLaunch()
        #endif
    }
    /// Opens the new-session sheet, fills nothing, and starts with the preselected choices (for the picture of the result).
    public var startNew = false
    public var confirmUnpair = false
    /// For pictures: with `-screen pairWords`, open the app the way a pairing link does (the same call the system's open makes: the
    /// screen that asks first), or, for `-pairLinkOther`, with the other app's link (told to open there).
    public var pairLink = false
    public var pairLinkOther = false
    /// Opens conversations at their first message (for the picture of the top).
    public var scrollTop = false
    /// With `-screen settings`: the tab Settings opens at ("phone" or a section's id; pictures and tests).
    public var settingsTab: String?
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
    /// A message id to show at the bottom edge, under the composer (for pictures).
    public var scrollTo: String?
    /// For pictures and tests: then the content moves up by this many points (negative: down).
    public var scrollBy: CGFloat?
    /// For tests: draws the app in the dark look whatever the system's (a simulator driven by a UI test cannot be switched).
    public var dark = false
    /// For pictures: which bot or session to open, and what the composer starts with.
    public var openID: String?
    /// For pictures: open the new-bot sheet with a name typed.
    public var newBot = false
    /// Types a name and presses Create, for the picture of a refusal.
    public var newBotTry = false
    public var composer = ComposerPreset()
    /// A picture or a test asked for a screen or a scenario: the app runs on the fake, whatever engine it was given.
    public var explicit = false
    #if DEBUG
    var sendsOnOpen: String? { scenario == .sendFails ? "Can you also look at the invoice?" : nil }
    /// The bar the person already made (for the picture of a long bar).
    var barQuery: String { screen == .barEdit && scenario != .longNames ? "test" : "" }
    var barSeed: [String]? { scenario == .tabBarMany ? ["c1", "c2", "c3", "c4", "c5", "m1", "m2"] : (scenario == .longNames ? SampleData.longNameBar : nil) }
    #else
    var sendsOnOpen: String? { nil }
    var barQuery: String { "" }
    var barSeed: [String]? { nil }
    #endif
}

/// The fake and its sample data, for pictures and UI tests: compiled into a Debug build only. A Release build has neither,
/// so it can't be switched to canned data and carries no sample conversation.
enum Fake {
    #if DEBUG
    static func client(_ l: AppLaunch) -> any EngineClient { FakeEngineClient(scenario: l.scenario, waitForComputer: l.screen == .pairWords, previewGlow: l.settingsTab == "bot-glow") }
    static var pinned: [String] { SampleData.pinned }
    static var now: Int64 { SampleData.now }
    static var computerName: String { SampleData.computerName }
    static var phoneName: String { SampleData.phoneName }
    static var bots: [Bot] { SampleData.bots + SampleData.longNameBots }
    static var sessions: [SessionRow] { SampleData.sessions + SampleData.longNameSessions + SampleData.manySessions(60) }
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
    @State private var routineBot: Bot?
    @State private var settingsBot: Bot?
    @State private var metrics: [String: CGFloat] = [:]
    @State private var recent: [String: String] = [:]
    @State private var showCards = false
    @State private var showNewBot = false
    @State private var newBot: NewBotModel
    @State private var drafts = HostDraftStore()
    @State private var checked: Bool
    /// The face rail behind the open transcript.
    @State private var railOpen: Bool
    @State private var railPictures = RailPictures()
    @Environment(\.colorScheme) private var botScheme
    /// The link as the person sees it when the app is put away and comes back: the time the system grants, a dial at once on
    /// return, and the last state kept with a quiet line meanwhile.
    @State private var link: LinkKeeper
    @Environment(\.scenePhase) private var scenePhase
    private let launch: AppLaunch
    /// On the real engine (lane IW): what the person runs. Otherwise the fake, for pictures and UI tests.
    private let real: Bool

    /// `engine`: the real client; the fake runs when none is given, or when the launch asks for a screen or a scenario.
    public init(launch given: AppLaunch = .fromProcess(), engine: (any EngineClient)? = nil) {
        // Release: always the engine given (the real client); Debug: the fake when none is given or a picture asks.
        #if DEBUG
        let real = engine != nil && !given.explicit
        #else
        let real = true
        #endif
        self.real = real
        // Launch arguments drive the fake only: on the real client none of them applies (no bot made, no session started,
        // no file staged, no draft typed by anything but the person).
        let launch = real ? AppLaunch() : given
        self.launch = launch
        _checked = State(initialValue: !real)
        let c: any EngineClient = real ? (engine ?? NoEngineClient()) : Fake.client(launch)
        _client = State(initialValue: c)
        _link = State(initialValue: LinkKeeper(client: c, grace: BackgroundGrace(), window: launch.reconnecting ? .seconds(3600) : LinkKeeper.window))
        _bots = State(initialValue: BotsListModel(client: c, store: real ? DefaultsPinStore() : MemoryPinStore(Fake.pinned)))
        _railOpen = State(initialValue: launch.sidebar)
        _notices = State(initialValue: NoticesModel(client: c))
        _showNotices = State(initialValue: launch.screen == .notices)
        let nb = NewBotModel(client: c)
        #if DEBUG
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
            if launch.settingsTab == "routines" { _routineBot = State(initialValue: bot) }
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
        railPictures = RailPictures()
        searchTarget = nil
        railOpen = false
        showSearch = false
        routineBot = nil
        settingsBot = nil
        showCards = false
        showNotices = false
        showNewBot = false
        if let next {
            let newBots = BotsListModel(client: client, store: real ? DefaultsPinStore(hostID: next.id) : MemoryPinStore(next.id == "default" ? Fake.pinned : []))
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

    private func select(_ bot: Bot, on host: PairedComputer, target: String? = nil, closeRail: Bool = true) {
        selectedID = bot.id
        searchTarget = target
        if closeRail { railOpen = false }
        recent[host.id] = bot.id
        if real { UserDefaults.standard.set(bot.id, forKey: DefaultsPinStore.lastBotKey(host.id)) }
    }

    private func botPage(_ host: PairedComputer) -> some View {
        SideDrawer(open: $railOpen, width: HostRail.width) {
            HostRail(pictures: railPictures, model: bots, cards: cards, current: selectedID, metrics: metrics,
                     onPick: { select($0, on: host) },
                     onBotSettings: { railOpen = false; settingsBot = $0 },
                     onNew: { railOpen = false; showNewBot = true },
                     onSettings: { railOpen = false; showSettings = true })
        } content: {
            NavigationStack {
                if let bot = bots.rows.first(where: { $0.id == selectedID })?.bot {
                    BotConversationView(bot: bot, client: client, cards: cards, link: link, autoSend: launch.sendsOnOpen, hostID: host.id, draftStore: drafts)
                        .id("\(host.id)::\(bot.id)")
                        .environment(\.conversationScrollTo, searchTarget ?? launch.scrollTo)
                        .environment(\.botControls, BotControls(bot: bot, activity: bots.activity[bot.id],
                            routines: { routineBot = bot }, settings: { settingsBot = bot }, open: { railOpen = true }, search: { showSearch = true },
                            bell: { if cards.waitingCount > 0 { showCards = true } else { showNotices = true } },
                            notices: { showNotices = true }, count: cards.waitingCount, hasNotices: !notices.notices.isEmpty))
                } else if !bots.loaded || !bots.rows.isEmpty {
                    ProgressView("Loading")
                } else {
                    Group {
                        if bots.loadFailed {
                            UnreachableNotice(computer: host.name, since: host.lastSeen, onRetry: { Task { await bots.load() } })
                        } else {
                            ContentUnavailableView {
                                Label("No bots yet", systemImage: "face.smiling")
                            } actions: {
                                Button("New bot") { showNewBot = true }.buttonStyle(.bordered)
                            }
                        }
                    }
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .topBarLeading) {
                            SidebarButton { railOpen = true }
                        }
                    }
                }
            }.id(host.id)
        }
    }

    public var body: some View {
        Group {
            if let paired {
                let previews = RailPictures.Request(bots: (bots.pinned + bots.others).prefix(16).map(\.bot),
                                                    dark: botScheme == .dark, active: scenePhase == .active)
                botPage(paired)
                .task(id: previews) { await railPictures.preload(previews) }
                #if DEBUG
                .overlay(alignment: .bottom) {
                    if !real && FaceProbe.shared.enabled { FaceProbeLabel() }
                }
                #endif
                .task(id: paired.id) { bots.start() }
                .onChange(of: bots.rows.map(\.id), initial: true) { _, ids in
                    guard !ids.isEmpty, !ids.contains(selectedID ?? "") else { return }
                    let last = real ? UserDefaults.standard.string(forKey: DefaultsPinStore.lastBotKey(paired.id)) : recent[paired.id]
                    if let row = bots.rows.first(where: { $0.id == last }) ?? (bots.pinned + bots.others).first {
                        select(row.bot, on: paired, closeRail: false)
                    }
                }
                .onPreferenceChange(RailMetrics.self) { if !$0.isEmpty { metrics = $0 } }
                .task {
                    guard launch.cycleDrawer else { return }
                    while !Task.isCancelled {
                        do { try await Task.sleep(for: .seconds(2)) } catch { return }
                        if railOpen, let next = (bots.pinned + bots.others).first(where: { $0.id != selectedID }) {
                            select(next.bot, on: paired)
                        } else { railOpen.toggle() }
                    }
                }
                .sheet(item: $routineBot) { bot in
                    BotRoutines(bot: bot, client: client)
                }
                .sheet(item: $settingsBot) { bot in
                    BotPreferences(bot: bot, client: client, simulated: !real) { key, value in
                        guard self.paired?.id == paired.id,
                              var current = bots.rows.first(where: { $0.id == bot.id })?.bot else { return }
                        if key == "name" { current.name = value }
                        else { current.face = BotLook.updated(current.face, key: key, value: value) }
                        bots.apply(.botChanged(current))
                    }
                }
                .sheet(isPresented: $showSearch) {
                    BotSearch(rows: bots.pinned + bots.others, client: client) { bot, target in
                        select(bot, on: paired, target: target)
                        showSearch = false
                    }
                }
                // A sheet over the stack covers its cards (the Needs You sheet's own cards are not under it).
                .environment(\.cardsCovered, railOpen || routineBot != nil || settingsBot != nil || showSearch || showSettings || showCards || showNewBot || showNotices)
                .sheet(isPresented: $showNotices) { NoticesSheet(model: notices, onDone: { showNotices = false }) }
                .sheet(isPresented: $showSettings) {
                    SettingsScreen(
                        model: settings,
                        appName: "MOSS",
                        simulatedCamera: !real,
                        onHostChanged: { next, removed in switchToHost(next, removedHostID: removed) },
                        onUnpaired: { switchToHost(nil) },
                        onDone: { showSettings = false }
                    )
                }
                .sheet(isPresented: $showCards) {
                    NeedsYouSheet(cards: cards, who: { c in c.bot.flatMap { id in (real ? bots.rows.map(\.bot) : Fake.bots).first { $0.id == id }?.name } ?? "A bot" }, onDone: { showCards = false })
                }
                .sheet(isPresented: $showNewBot) {
                    NewBotSheet(model: newBot, computer: paired.name, onCreated: { bot in
                        showNewBot = false
                        Task { await bots.load(); if self.paired?.id == paired.id { select(bot, on: paired) } }
                    }, onCancel: { showNewBot = false })
                }
            } else if !checked {
                ProgressView()
            } else {
                PairingScreen(model: pairing, appName: "MOSS", simulatedCamera: !real) { switchToHost($0) }
            }
        }
        .tint(Theme.accent)
        .preferredColorScheme(launch.dark ? .dark : nil)
        .environment(\.linkReconnecting, link.reconnecting)
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            // Put away: ask iOS for the short time it grants so the link keeps working; no background mode is used.
            case .background: link.wentToBackground()
            // Back: give the time back and dial at once.
            case .active: if paired != nil { Task { await link.returnedToFront() } }
            default: break
            }
        }
        .opensPairingLinks(pairing, appName: "MOSS", checked: checked, paired: paired != nil)
        .environment(\.nowMs, real ? nil : Fake.now)
        .environment(\.conversationStartsAtTop, launch.scrollTop)
        .environment(\.conversationScrollTo, launch.scrollTo)
        .environment(\.searchOpensAtLaunch, launch.searchOpen)
        .environment(\.settingsOpensAt, launch.settingsTab)
        .environment(\.conversationScrollBy, launch.scrollBy)
        .environment(\.composerPreset, launch.composer)
        .task {
            if real {
                let p = await client.pairedComputer
                checked = true
                if let p {
                    switchToHost(p)
                } else {
                    paired = nil
                }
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
        .task(id: launch.screen) {
            #if DEBUG
            if launch.screen == .pairWords {
                if launch.pairLink { await pairing.opened(PairingAddress.sample(for: launch.pairLinkOther ? .code : .moss)) }
                else { await pairing.scanned("moss-pair:sample") }
            }
            #endif
        }
    }
}

/// The MOSS Code app: the sessions with coding agents, and what needs the person.
public struct MossCodeRoot: View {
    @State private var client: any EngineClient
    @State private var sessions: SessionsListModel
    @State private var notices: NoticesModel
    @State private var showNotices: Bool
    @State private var cards: CardsModel
    @State private var pairing: PairingModel
    @State private var settings: SettingsModel
    @State private var paired: PairedComputer?
    @State private var showSettings: Bool
    @State private var showNew: Bool
    @State private var newSession: NewSessionModel
    /// The session on screen (its last element; empty: New session). The app opens on the last session shown.
    @State private var drafts: HostDraftStore
    @State private var path: [SessionRow] = []
    /// The sessions list, revealed at the left.
    @State private var sidebarOpen: Bool
    /// The hosts and the profile at the panel's bottom edge.
    @State private var hostsRail: HostsRailModel
    /// The selected tab: a session's id or the search tab.
    @State private var tab: String = MossCodeRoot.searchTab
    /// The session pushed in the search tab (one not on the bar).
    @State private var searchPath: [SessionRow] = []
    @State private var openedFirst = false
    @AppStorage("moss.code.lastSession") private var lastSession = ""
    @State private var showCards = false
    @State private var checked: Bool
    /// The tab bar, its sheets, and the grace the app asks for when it is put away.
    @State private var bar: TabBarModel
    @State private var iconRow: SessionRow? = nil
    @State private var showEditor: Bool
    @State private var keyboardUp = false
    @State private var link: LinkKeeper
    @Environment(\.accessibilityReduceMotion) private var reduceShardMotion
    @Environment(\.colorScheme) private var shardScheme
    @Environment(\.scenePhase) private var scenePhase
    private let launch: AppLaunch
    private let real: Bool

    public init(launch given: AppLaunch = .fromProcess(), engine: (any EngineClient)? = nil) {
        // Release: always the engine given (the real client); Debug: the fake when none is given or a picture asks.
        #if DEBUG
        let real = engine != nil && !given.explicit
        #else
        let real = true
        #endif
        self.real = real
        // Launch arguments drive the fake only: on the real client none of them applies (no bot made, no session started,
        // no file staged, no draft typed by anything but the person).
        let launch = real ? AppLaunch() : given
        self.launch = launch
        _checked = State(initialValue: !real)
        let c: any EngineClient = real ? (engine ?? NoEngineClient()) : Fake.client(launch)
        _client = State(initialValue: c)
        let draftStore = HostDraftStore()
        _drafts = State(initialValue: draftStore)
        let list = SessionsListModel(client: c)
        _sessions = State(initialValue: list)
        let tabBar = TabBarModel(client: c, sessions: list,
                                 store: real ? DefaultsBarStore() : MemoryBarStore(launch.barSeed.map { [Fake.computerName: $0] } ?? [:]),
                                 computer: real ? "" : Fake.computerName,
                                 hostID: "default",
                                 draftStore: draftStore)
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
        _newSession = State(initialValue: NewSessionModel(client: c, computer: real ? "" : Fake.computerName))
        _paired = State(initialValue: real || launch.unpaired ? nil : PairedComputer(name: Fake.computerName, deviceName: Fake.phoneName))
        _showCards = State(initialValue: launch.screen == .cards)
        _showSettings = State(initialValue: launch.screen == .settings)
        _showNew = State(initialValue: launch.screen == .newSession)
        _showEditor = State(initialValue: launch.screen == .barEdit)
        _sidebarOpen = State(initialValue: launch.screen == .sessions || launch.sidebar)
        _hostsRail = State(initialValue: HostsRailModel(client: c))
        if [.session, .barIcons, .barEdit].contains(launch.screen), let s = Fake.sessions.first(where: { $0.id == (launch.openID ?? "c2") }) {
            _path = State(initialValue: [s])
            _tab = State(initialValue: s.id)
            _openedFirst = State(initialValue: true)
            _iconRow = State(initialValue: launch.screen == .barIcons ? s : nil)
            tabBar.show(s.id)
        }
    }

    /// The search tab's value (no session id has this shape).
    static let searchTab = "moss.search"

    private func switchToHost(_ next: PairedComputer?, removedHostID: String? = nil) {
        if let removedHostID { drafts.clear(host: removedHostID) }
        if next?.id == paired?.id && (next != nil) == (paired != nil) { return }
        bar.stop()
        sessions.stopListening()
        cards.stopListening()
        notices.stopListening()
        link.stop()
        path = []
        searchPath = []
        tab = Self.searchTab
        openedFirst = false
        showCards = false
        showNotices = false
        showNew = false
        iconRow = nil
        showEditor = false
        if let next {
            let newSessions = SessionsListModel(client: client)
            let newBar = TabBarModel(
                client: client,
                sessions: newSessions,
                store: real ? DefaultsBarStore(hostID: next.id) : MemoryBarStore(),
                computer: next.name,
                hostID: next.id,
                draftStore: drafts
            )
            let newLink = LinkKeeper(client: client, grace: BackgroundGrace(), window: launch.reconnecting ? .seconds(3600) : LinkKeeper.window, dial: { await newBar.returnedToFront() })
            newBar.link = newLink
            let newNotices = NoticesModel(client: client)
            let newCards = real ? CardsModel(client: client, app: .code) : CardsModel(client: client, app: .code, now: { Fake.now })
            let newSessionModel = NewSessionModel(client: client, computer: real ? "" : next.name)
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

    /// The paired app: the system's tab bar with at most four session tabs and the search tab (the sessions list, a picked
    /// session pushed in it), and the sessions list sliding in from the left over all of it.
    private func pairedBody(_ paired: PairedComputer) -> some View {
        panelEvents(SideDrawer(open: $sidebarOpen, edge: !(tab == Self.searchTab && !searchPath.isEmpty)) {
            sessionsList(paired, inSearchTab: false)
        } content: {
            let still = reduceShardMotion || Motion.stillForTests
            TimelineView(.animation(minimumInterval: 0.25, paused: still || scenePhase != .active || keyboardUp || showSettings || showNew || showEditor || sidebarOpen)) { tick in
                sessionTabs(paired, time: still ? nil : tick.date.timeIntervalSinceReferenceDate)
            }
        }
        .id(paired.id)
        .task(id: "\(sidebarOpen)\(paired.id)") { await hostsRail.follow(whileOpen: sidebarOpen) }
        )
    }

    private func sessionTabs(_ paired: PairedComputer, time: Double?) -> some View {
            TabView(selection: $tab) {
                ForEach(bar.items) { item in
                    Tab(value: item.id) {
                        NavigationStack { conversation(item.row) }
                    } label: {
                        Label { Text(item.row.title ?? "Untitled") } icon: { BarTabImage.image(row: item.row, time: time, scheme: shardScheme, working: bar.keptConversation(item.id)?.turnLine != nil) }
                            .labelStyle(.iconOnly)
                            .accessibilityLabel(item.label)
                            .accessibilityIdentifier("bar-item-\(item.id)")
                    }
                }
                Tab("Search", systemImage: "magnifyingglass", value: Self.searchTab, role: .search) {
                    NavigationStack(path: $searchPath) {
                        sessionsList(paired, inSearchTab: true)
                            .navigationDestination(for: SessionRow.self) { conversation($0) }
                    }
                }
            }
            .tint(Color.primary)
            .accessibilityIdentifier("tab-bar")
            // A tab added to a running tab bar came without its label (VoiceOver read nothing): the bar is drawn afresh when the
            // sessions on it change (each conversation is kept by the bar's model, so nothing in it is lost).
            .id(bar.items.map(\.id))
    }

    private func panelEvents<V: View>(_ view: V) -> some View {
        view
        // For the recording only (`-cycleDrawer`, Debug): the panel opens and closes in turn.
        .task {
            guard launch.cycleDrawer else { return }
            while !Task.isCancelled { try? await Task.sleep(for: .seconds(2)); sidebarOpen.toggle() }
        }
        // The session on screen is the selected tab's, or the one pushed in the search tab.
        .onChange(of: path) { _, p in
            if real, let s = p.last { lastSession = s.id }
            place(p.last)
        }
        // The bar read or changed: the session on screen finds its tab again (or the search tab when it is not on the bar).
        .onChange(of: bar.items.map(\.id), initial: true) { _, _ in place(path.last) }
        .onChange(of: tab) { _, t in
            let shown = t == Self.searchTab ? searchPath.last : bar.items.first { $0.id == t }?.row
            if path.last?.id != shown?.id { path = shown.map { [$0] } ?? [] }
        }
        .onChange(of: searchPath) { _, sp in
            if tab == Self.searchTab, path.last?.id != sp.last?.id { path = sp.last.map { [$0] } ?? [] }
        }
        // For the recording only (`-cycleTabs`, Debug): the selection moves from tab to tab, as a tap would move it.
        .task {
            guard launch.cycleTabs else { return }
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1.6))
                let ids = bar.items.map(\.id)
                guard !ids.isEmpty else { continue }
                let next = ids.firstIndex(of: tab).map { ids[($0 + 1) % ids.count] } ?? ids[0]
                withAnimation { tab = next }
            }
        }
        // The app opens on the last session shown (or the latest, the first time); with none at all, on the sessions list.
        .onChange(of: sessions.loaded, initial: true) { _, loaded in
            guard loaded, !openedFirst else { return }
            openedFirst = true
            let all = sessions.sessions
            if let row = all.first(where: { $0.id == lastSession && real }) ?? all.max(by: { $0.updatedAt < $1.updatedAt }) { path = [row] }
            else { tab = Self.searchTab }
        }
    }

    /// Shows a session in its tab, or pushed in the search tab when it is not on the bar.
    private func place(_ s: SessionRow?) {
        guard let s else { return }
        if bar.isOnBar(s.id) { if tab != s.id { tab = s.id } }
        else { if tab != Self.searchTab { tab = Self.searchTab }; if searchPath.last?.id != s.id { searchPath = [s] } }
    }

    private func sessionsList(_ paired: PairedComputer, inSearchTab: Bool) -> some View {
        SessionsSidebar(model: sessions, cards: cards, computer: paired.name, notices: notices, bar: bar, current: path.last?.id,
                        onPick: { row in path = [row]; sidebarOpen = false },
                        onSettings: { sidebarOpen = false; showSettings = true }, onBell: { showCards = true },
                        onNew: { sidebarOpen = false; showNew = true }, onNotices: { showNotices = true },
                        onChangeIcon: { iconRow = $0 }, onEditBar: { showEditor = true }, inSearchTab: inSearchTab,
                        hosts: hostsRail.hosts,
                        onSwitchHost: { host in
                            sidebarOpen = false
                            Task { if let next = await hostsRail.switchTo(host) { switchToHost(next) } }
                        },
                        onDrawer: { sidebarOpen = true })
    }

    /// A session's conversation, kept by the bar's model (a bar session's stays alive with its scroll place and draft).
    @ViewBuilder private func conversation(_ s: SessionRow) -> some View {
        let model = s.id == path.last?.id ? bar.conversation(for: s, autoSend: launch.sendsOnOpen) : (bar.keptConversation(s.id) ?? bar.conversation(for: s))
        SessionConversationView(model: model, cards: cards, session: s)
            .id("\(paired?.id ?? "")::\(s.id)")
            .toolbar { ToolbarItem(placement: .topBarLeading) { SidebarButton { sidebarOpen = true } } }
    }

    /// What follows the app's own life: the shown session, the keyboard, the app put away and brought back, the bar's start.
    private func living<V: View>(_ v: V, _ paired: PairedComputer) -> some View {
        v
            .onChange(of: path) { _, p in bar.show(p.last?.id) }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in keyboardUp = true }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in keyboardUp = false }
            .onChange(of: scenePhase) { _, phase in sceneChanged(phase) }
            .task(id: paired.id) { bar.computer = paired.name; await bar.start() }
    }

    private func sceneChanged(_ phase: ScenePhase) {
        switch phase {
        // Put away: ask iOS for the short time it grants so the link keeps working; no background mode is used.
        case .background: link.wentToBackground()
        // Back: give the time back and dial at once; the core follows every bar session again from its last event.
        case .active: Task { await link.returnedToFront() }
        default: break
        }
    }

    /// The bar's own sheets.
    private func barSheets<V: View>(_ v: V) -> some View {
        v
            .sheet(item: $iconRow) { row in
                IconPickerSheet(row: row, current: bar.shownIcon(row),
                                onPick: { id in iconRow = nil; Task { await bar.setIcon(row.id, to: id) } },
                                onDefault: { iconRow = nil; Task { await bar.setIcon(row.id, to: nil) } },
                                onDone: { iconRow = nil })
            }
            .sheet(isPresented: $showEditor) {
                BarEditorSheet(model: bar, query: launch.barQuery, onDone: { showEditor = false })
            }
    }

    private var cardsCovered: Bool { showCards || showSettings || showNew || showNotices || iconRow != nil || showEditor }

    public var body: some View {
        Group {
            if let paired {
                barSheets(living(pairedBody(paired), paired))
                // A sheet over the stack covers its cards (the Needs You sheet's own cards are not under it).
                .environment(\.cardsCovered, cardsCovered)
                .sheet(isPresented: $showNotices) { NoticesSheet(model: notices, onDone: { showNotices = false }) }
                .sheet(isPresented: $showCards) {
                    NeedsYouSheet(cards: cards, who: { c in c.session.flatMap { id in (real ? sessions.sessions : Fake.sessions).first { $0.id == id }?.title } ?? "A session" }, onDone: { showCards = false })
                }
                .sheet(isPresented: $showSettings) {
                    SettingsScreen(
                        model: settings,
                        appName: "MOSS Code",
                        simulatedCamera: !real,
                        onHostChanged: { next, removed in switchToHost(next, removedHostID: removed) },
                        onUnpaired: { switchToHost(nil) },
                        onDone: { showSettings = false }
                    )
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
            } else if !checked {
                ProgressView()
            } else {
                PairingScreen(model: pairing, appName: "MOSS Code", simulatedCamera: !real) { switchToHost($0) }
            }
        }
        .tint(Theme.accent)
        .preferredColorScheme(launch.dark ? .dark : nil)
        .environment(\.linkReconnecting, link.reconnecting)
        .opensPairingLinks(pairing, appName: "MOSS Code", checked: checked, paired: paired != nil)
        .environment(\.nowMs, real ? nil : Fake.now)
        .environment(\.conversationStartsAtTop, launch.scrollTop)
        .environment(\.conversationScrollTo, launch.scrollTo)
        .environment(\.searchOpensAtLaunch, launch.searchOpen)
        .environment(\.settingsOpensAt, launch.settingsTab)
        .environment(\.conversationScrollBy, launch.scrollBy)
        .environment(\.composerPreset, launch.composer)
        .task {
            if real {
                let p = await client.pairedComputer
                checked = true
                if let p {
                    switchToHost(p)
                } else {
                    paired = nil
                }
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
        .task(id: launch.screen) {
            #if DEBUG
            if launch.screen == .pairWords {
                if launch.pairLink { await pairing.opened(PairingAddress.sample(for: launch.pairLinkOther ? .moss : .code)) }
                else { await pairing.scanned("moss-pair:sample") }
            }
            #endif
            #if DEBUG
            if launch.startNew {
                await newSession.load()
                if let id = await newSession.start() { await sessions.load(); if let row = sessions.sessions.first(where: { $0.id == id }) { path = [row] } }
            }
            #endif
        }
    }
}

struct BotConversationView: View {
    @State private var model: ConversationModel
    let cards: CardsModel
    let bot: Bot
    init(bot: Bot, client: EngineClient, cards: CardsModel, link: LinkKeeper? = nil, autoSend: String? = nil, hostID: String = "default", draftStore: HostDraftStore? = nil) {
        self.bot = bot; self.cards = cards
        let m = ConversationModel(source: .bot(bot), client: client, autoSend: autoSend, hostID: hostID, draftStore: draftStore)
        m.link = link
        _model = State(initialValue: m)
    }
    var body: some View {
        // The bot's face and name are the conversation's top (`BotTopBar`), drawn by the conversation itself.
        ConversationScreen(model: model, cards: cards)
    }
}

struct SessionConversationView: View {
    /// Kept by the tab bar (read once, heard live while it is on the bar or on screen).
    let model: ConversationModel
    let cards: CardsModel
    let session: SessionRow
    var body: some View {
        ConversationScreen(model: model, cards: cards)
            // The title is the bar's own principal item (not the system's title): a long name fades out at its end like the Mac's,
            // never ending in "…". The stack still carries the name (the back button's label, VoiceOver's heading).
            .navigationTitle(session.title ?? "Session")
            .toolbar {
                ToolbarItem(placement: .principal) { SessionTitle(title: session.title ?? "Session", subtitle: subtitle) }
                ToolbarItem(placement: .topBarTrailing) { SessionShard(row: session, waiting: model.question != nil || cards.cards.contains { $0.session == session.id && cards.note(for: $0) == nil }, working: model.turnLine != nil, size: 28) }
            }
    }
    private var subtitle: String { [AgentLook.of(session.backend).name, session.model].compactMap { $0 }.joined(separator: " · ") }
}

/// A coding session's name over the agent and model it runs, in the bar: each on one line, faded at its end when too long.
struct SessionTitle: View {
    let title: String
    let subtitle: String
    var body: some View {
        VStack(spacing: 0) {
            Text(title).font(.headline).fadesWhenLong(wrapLines: 1)
            if !subtitle.isEmpty { Text(subtitle).font(.caption).foregroundStyle(Theme.subtle).fadesWhenLong(wrapLines: 1) }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(title)
        .accessibilityValue(subtitle)
        .accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier("session-title")
    }
}
