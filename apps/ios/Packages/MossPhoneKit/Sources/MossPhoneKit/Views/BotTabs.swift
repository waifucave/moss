import QuickLook
import SwiftUI

enum BotTab { case chat, routines, files }

struct BotTabs: View {
    @State private var model: ConversationModel
    let bot: Bot
    let client: any EngineClient
    let cards: CardsModel
    @Binding var tab: BotTab
    @Environment(\.botControls) private var controls

    init(tab: Binding<BotTab>, bot: Bot, client: any EngineClient, cards: CardsModel, link: LinkKeeper,
         autoSend: String?, hostID: String, draftStore: HostDraftStore) {
        self._tab = tab
        self.bot = bot
        self.client = client
        self.cards = cards
        let conversation = ConversationModel(source: .bot(bot), client: client, autoSend: autoSend, hostID: hostID, draftStore: draftStore)
        conversation.link = link
        _model = State(initialValue: conversation)
    }

    var body: some View {
        TabView(selection: $tab) {
            Tab(value: BotTab.chat) {
                NavigationStack {
                    ConversationScreen(model: model, cards: cards)
                }
                .toolbarVisibility(.hidden, for: .tabBar)
            } label: { MossGlyph(.chat, size: 22).accessibilityLabel("Chat") }
            Tab(value: BotTab.routines) {
                BotRoutines(bot: bot, client: client, onChat: { tab = .chat })
                .toolbarVisibility(.hidden, for: .tabBar)
            } label: { MossGlyph(.calendar, size: 22).accessibilityLabel("Routines") }
            Tab(value: BotTab.files) {
                NavigationStack {
                    BotFiles(model: model, client: client, botID: bot.id)
                        .toolbar { ToolbarItem(placement: .topBarLeading) { SidebarButton(rail: true) { controls?.open() } } }
                }
                .toolbarVisibility(.hidden, for: .tabBar)
            } label: { MossGlyph(.folder, size: 22).accessibilityLabel("Files") }
        }
        .tint(Color.primary)
        .phoneTabs($tab, items: [(.chat, "Chat", .chat), (.routines, "Routines", .calendar), (.files, "Files", .folder)])
        .task { model.start() }
        .onDisappear { model.stopListening() }
    }
}

private struct BotFiles: View {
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
            EnvironmentScreenRow()
            Button { showAll = true } label: { HStack(spacing: 12) {
                MossGlyph(.library, size: 22)
                Text("All files").font(.headline)
                Spacer()
            }.frame(minHeight: 48).contentShape(.rect) }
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
                ContentUnavailableView { Label(model.errorText ?? "No files", moss: .folder, size: 48) }
                    .allowsHitTesting(false)
            }
        }
        .environment(\.keptFiles, model.keptFiles)
        .task(id: model.loaded) {
            if model.loaded && model.hasEarlier && replies.isEmpty && !scanned { await scan() }
        }
        .fadesUnderTabs()
        .navigationTitle("Files")
        .navigationBarTitleDisplayMode(.inline)
        .quickLookPreview($open)
        .modifier(AsksBeforeLarge(kept: model.keptFiles))
        .alert("Couldn’t load files", isPresented: $failed) { Button("OK") {} }
    }
}
