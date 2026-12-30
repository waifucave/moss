import QuickLook
import SwiftUI

enum BotTab: Hashable {
    case chat, place(BotPlace), more
    static let routines = BotTab.place(.routines), files = BotTab.place(.library)

    static func shortcut(_ place: BotPlace, pinned: [BotPlace]) -> BotTab {
        pinned.contains(place) ? .place(place) : .more
    }
}

struct BotTabs: View {
    @State private var voice = false
    @State private var model: ConversationModel
    @Environment(\.demoExamples) private var examples
    let bot: Bot
    let client: any EngineClient
    let cards: CardsModel
    let hostID: String
    let settings: SettingsModel?
    let bar: BotPlacesBar
    @Binding var tab: BotTab
    @Binding var shortcut: BotPlace?
    @Binding var threadOwner: ConversationModel?
    @State private var morePath = NavigationPath()
    @Environment(\.botControls) private var controls
    @Environment(\.drawerDocked) private var docked

    init(tab: Binding<BotTab>, shortcut: Binding<BotPlace?>, threadOwner: Binding<ConversationModel?>, bot: Bot, client: any EngineClient, cards: CardsModel, link: LinkKeeper,
         autoSend: String?, hostID: String, draftStore: HostDraftStore, settings: SettingsModel? = nil, bar: BotPlacesBar) {
        self._tab = tab
        self._shortcut = shortcut
        self._threadOwner = threadOwner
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
        [(.chat, phoneText("Chat"), .chat)] + pinned.map { (.place($0), phoneText($0.title), $0.icon) } + (docked ? [] : [(.more, phoneText("More"), .grid)])
    }

    var body: some View {
        TabView(selection: $tab) {
            Tab(value: BotTab.chat) {
                NavigationStack {
                    ConversationScreen(model: model, cards: cards).wholeWithAttachedKeys()
                        .environment(\.botVoiceOpen, voice)
                        .environment(\.openBotVoice, model.gone || model.reconnecting ? nil : { voice = true })
                        .sheet(isPresented: $voice) {
                            NavigationStack {
                                if examples != nil { DemoConnection(voice: true) }
                                else { VoiceConversation(client: client, bot: bot) }
                            }
                            .tint(CardPalette.reply(bot.voiceAccent, .text))
                        }
                        .onChange(of: bot.mainSession) { voice = false }
                        .onChange(of: model.gone || model.reconnecting) { _, unavailable in if unavailable { voice = false } }
                        #if DEBUG
                        .onAppear { if ProcessInfo.processInfo.arguments.contains("-botVoiceSheet") { voice = true } }
                        #endif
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
                } label: { MossGlyph(place.icon, size: 22).accessibilityLabel(phoneText(place.title)) }
            }
            if !docked {
                Tab(value: BotTab.more) {
                    NavigationStack(path: $morePath) {
                        BotPlacesPage(bot: bot, bar: bar).navigationDestination(for: BotPlace.self) { page($0) }
                    }
                    .toolbarVisibility(.hidden, for: .tabBar)
                } label: { MossGlyph(.grid, size: 22).accessibilityLabel("More") }
            }
        }
        .tint(Color.primary)
        .phoneTabs($tab, items: items)
        .onChange(of: model.openThread, initial: true) { _, open in
            if open != nil { threadOwner = model }
            else if threadOwner === model { threadOwner = nil }
        }
        // A narrow window can have either page unpinned. Use its existing destination without changing the person's pins.
        .onChange(of: shortcut) { _, place in
            guard let place else { return }
            let destination = BotTab.shortcut(place, pinned: pinned)
            if destination == .more { morePath = NavigationPath([place]) }
            tab = destination
            shortcut = nil
        }
        // The one that was looked at left the bar: it is among the blocks.
        .onChange(of: items.map(\.1)) { if !items.contains(where: { $0.0 == tab }) { tab = docked ? .chat : .more } }
        .task { model.start() }
        .onDisappear {
            if threadOwner === model { threadOwner = nil }
            model.stopListening()
        }
    }

    private func page(_ place: BotPlace) -> some View {
        BotPlacePage(place: place, bot: bot, client: client, cards: cards, hostID: hostID, conversation: model, settings: settings, onChat: { tab = .chat })
    }
}
