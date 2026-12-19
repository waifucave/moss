import SwiftUI

enum BotTab { case chat, routines, files }

struct BotTabs: View {
    @State private var model: ConversationModel
    let bot: Bot
    let client: any EngineClient
    let cards: CardsModel
    @Binding var tab: BotTab
    @Environment(\.botControls) private var controls
    @State private var keyboardUp = false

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
                        .toolbar(keyboardUp ? .hidden : .visible, for: .tabBar)
                }
            } label: { Image(systemName: "bubble.left").accessibilityLabel("Chat") }
            Tab(value: BotTab.routines) {
                BotRoutines(bot: bot, client: client, onChat: { tab = .chat })
            } label: { Image(systemName: "calendar").accessibilityLabel("Routines") }
            Tab(value: BotTab.files) {
                NavigationStack {
                    BotFiles(model: model)
                        .toolbar { ToolbarItem(placement: .topBarLeading) { SidebarButton { controls?.open() } } }
                }
            } label: { Image(systemName: "folder").accessibilityLabel("Files") }
        }
        .tint(Color.primary)
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in keyboardUp = true }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in keyboardUp = false }
        .task { model.start() }
        .onDisappear { model.stopListening() }
    }
}

private struct BotFiles: View {
    let model: ConversationModel
    @State private var share: ShareFile?
    @State private var failed = false
    @State private var fetching = false
    @State private var paging = false

    var body: some View {
        let replies = model.messages.reversed().filter { ($0.role == .bot || $0.role == .agent) && !$0.files.isEmpty }
        List {
            ForEach(replies) { message in
                ReplyFilesRow(message: message) { file in
                    guard !fetching else { return }
                    fetching = true
                    Task {
                        defer { fetching = false }
                        guard let url = await model.fetchReplyFile(file, in: message) else { failed = true; return }
                        share = ShareFile(url: url)
                    }
                }
                .buttonStyle(.plain)
                .disabled(fetching)
            }
            if model.hasEarlier {
                Button("Look for older files") {
                    paging = true
                    Task {
                        let first = model.messages.first?.id
                        await model.loadEarlier()
                        failed = model.hasEarlier && model.messages.first?.id == first
                        paging = false
                    }
                }.disabled(paging || fetching)
            }
        }
        .overlay {
            if !model.loaded || fetching || paging { ProgressView() }
            else if replies.isEmpty && !model.hasEarlier {
                ContentUnavailableView(model.errorText ?? "No files", systemImage: "folder")
            }
        }
        .task(id: model.loaded) {
            guard model.loaded else { return }
            // An empty page does not mean an empty file history.
            while !Task.isCancelled, model.hasEarlier, !model.messages.contains(where: { !$0.files.isEmpty && ($0.role == .bot || $0.role == .agent) }) {
                paging = true
                let before = model.messages.first?.id
                await model.loadEarlier()
                paging = false
                if before == model.messages.first?.id { failed = model.hasEarlier; break }
            }
        }
        .navigationTitle("Files")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(item: $share) { ShareSheet(url: $0.url) }
        .alert("Couldn’t load files", isPresented: $failed) { Button("OK") {} }
    }
}
