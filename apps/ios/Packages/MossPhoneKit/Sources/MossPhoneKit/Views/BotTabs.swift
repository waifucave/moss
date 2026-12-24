import QuickLook
import SwiftUI

enum BotTab: Hashable {
    case chat, place(BotPlace), more
    static let routines = BotTab.place(.routines), files = BotTab.place(.library)
}

struct BotTabs: View {
    @State private var model: ConversationModel
    let bot: Bot
    let client: any EngineClient
    let cards: CardsModel
    let hostID: String
    let settings: SettingsModel?
    let bar: BotPlacesBar
    @Binding var tab: BotTab
    @Environment(\.botControls) private var controls
    @Environment(\.drawerDocked) private var docked

    init(tab: Binding<BotTab>, bot: Bot, client: any EngineClient, cards: CardsModel, link: LinkKeeper,
         autoSend: String?, hostID: String, draftStore: HostDraftStore, settings: SettingsModel? = nil, bar: BotPlacesBar) {
        self._tab = tab
        self.bot = bot
        self.client = client
        self.cards = cards
        self.hostID = hostID
        self.settings = settings
        self.bar = bar
        let conversation = ConversationModel(source: .bot(bot), client: client, autoSend: autoSend, hostID: hostID, draftStore: draftStore)
        conversation.link = link
        _model = State(initialValue: conversation)
    }

    /// The ones with a tab of their own. A wide window has all of them in its right sidebar, so its bar stays as it was.
    private var pinned: [BotPlace] { docked ? [.routines, .library] : bar.pinned }
    private var items: [(BotTab, String, MossIcon)] {
        [(.chat, "Chat", .chat)] + pinned.map { (.place($0), $0.title, $0.icon) } + (docked ? [] : [(.more, "More", .grid)])
    }

    var body: some View {
        TabView(selection: $tab) {
            Tab(value: BotTab.chat) {
                NavigationStack {
                    ConversationScreen(model: model, cards: cards).wholeWithAttachedKeys()
                }
                .toolbarVisibility(.hidden, for: .tabBar)
            } label: { MossGlyph(.chat, size: 22).accessibilityLabel("Chat") }
            ForEach(pinned) { place in
                Tab(value: BotTab.place(place)) {
                    NavigationStack {
                        page(place)
                            .toolbar { ToolbarItem(placement: .topBarLeading) { SidebarButton(rail: true) { controls?.open() } }
                                ToolbarItem(placement: .topBarTrailing) { SideStripButton() } }
                    }
                    .toolbarVisibility(.hidden, for: .tabBar)
                } label: { MossGlyph(place.icon, size: 22).accessibilityLabel(place.title) }
            }
            if !docked {
                Tab(value: BotTab.more) {
                    NavigationStack {
                        BotPlacesPage(bot: bot, bar: bar).navigationDestination(for: BotPlace.self) { page($0) }
                    }
                    .toolbarVisibility(.hidden, for: .tabBar)
                } label: { MossGlyph(.grid, size: 22).accessibilityLabel("More") }
            }
        }
        .tint(Color.primary)
        .phoneTabs($tab, items: items)
        // The one that was looked at left the bar: it is among the blocks.
        .onChange(of: items.map(\.1)) { if !items.contains(where: { $0.0 == tab }) { tab = docked ? .chat : .more } }
        .task { model.start() }
        .onDisappear { model.stopListening() }
    }

    private func page(_ place: BotPlace) -> some View {
        BotPlacePage(place: place, bot: bot, client: client, cards: cards, hostID: hostID, conversation: model, settings: settings, onChat: { tab = .chat })
    }
}

/// What the bot sent, the newest first.
struct BotFiles: View {
    let model: ConversationModel
    let client: any EngineClient
    let botID: String
    @State private var showAll = false
    @State private var older = [ChatMessage]()
    @State private var cursor: Int64?
    @State private var scanned = false
    @State private var open: URL?
    @State private var failed = false
    @State private var paging = false

    nonisolated private static func carriesFiles(_ message: ChatMessage) -> Bool {
        (message.role == .bot || message.role == .agent) && !message.files.isEmpty
    }

    private var replies: [ChatMessage] {
        let live = model.messages.filter(Self.carriesFiles)
        let ids = Set(live.map(\.id))
        return (live + older.filter { !ids.contains($0.id) }).sorted { $0.at > $1.at }
    }

    /// The search cursor is independent of chat pagination. Keep only the file records here.
    private func scan() async {
        guard !paging else { return }
        paging = true
        defer { paging = false }
        do {
            repeat {
                let page = try await client.searchPage(bot: botID, cursor: cursor)
                guard !Task.isCancelled else { return }
                let seen = Set(older.map(\.id))
                let files = page.messages.filter { Self.carriesFiles($0) && !seen.contains($0.id) }
                older.append(contentsOf: files)
                scanned = true
                let previous = cursor
                cursor = page.next
                if cursor == previous { cursor = nil }
                if files.contains(where: { item in !model.messages.contains { $0.id == item.id } }) { break }
            } while cursor != nil && !Task.isCancelled
        } catch { if !Task.isCancelled { failed = true } }
    }

    var body: some View {
        let replies = self.replies
        PhoneList {
            Button { showAll = true } label: { Label("All files", moss: .library).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(.rect) }
                .buttonStyle(.plain)
                .accessibilityIdentifier("all-files")
            ForEach(replies) { message in
                ReplyFilesRow(message: message) { file in
                    // (One that didn't come says why on its card.)
                    Task { open = await model.fetchReplyFile(file, in: message) }
                }
                .buttonStyle(.plain)
            }
            if cursor != nil || (!scanned && model.hasEarlier) {
                Button("Look for older files") { Task { await scan() } }
                    .disabled(paging)
            }
        }
        .navigationDestination(isPresented: $showAll) { LibraryScreen(client: client) }
        #if DEBUG
        .task { if UserDefaults.standard.string(forKey: "settingsTab") == "library" { showAll = true } }
        #endif
        .overlay {
            if !model.loaded { DaybreakConnecting(loading: "Opening files", retry: { await model.load() }) }
            else if paging { ProgressView() }
            else if replies.isEmpty && cursor == nil && (scanned || !model.hasEarlier) {
                EmptyLine(model.errorText ?? "What \(model.title) sends you shows up here.")
                    .allowsHitTesting(false)
            }
        }
        .environment(\.keptFiles, model.keptFiles)
        .task(id: model.loaded) {
            if model.loaded && model.hasEarlier && replies.isEmpty && !scanned { await scan() }
        }
        .scrollEdgeEffectStyle(.soft, for: .bottom)
        .navigationTitle("Library")
        .navigationBarTitleDisplayMode(.inline)
        .quickLookPreview($open)
        .modifier(AsksBeforeLarge(kept: model.keptFiles))
        .alert("Couldn’t load files", isPresented: $failed) { Button("OK") {} }
    }
}
