import SwiftUI

/// What a bot has beside its chat. On an iPhone each is a block of the last tab and may stand in the bar itself; in a wide window they are the
/// right sidebar's entries.
enum BotPlace: String, CaseIterable, Identifiable {
    case plugins, routines, computer, agents, library, screen
    var id: String { rawValue }
    var title: String { self == .computer ? phoneText("Environment") : phoneText(rawValue.capitalized) }
    var icon: MossIcon {
        switch self {
        case .plugins: .plugin
        case .routines: .calendar
        case .computer: .laptop
        case .agents: .agent
        case .library: .library
        case .screen: .monitor
        }
    }
}

/// The other app on this device. Its link only brings it to the front: it carries nothing.
enum MossCodeApp {
    static let scheme = "mosscode"
    static let link = URL(string: scheme + "://open")!
    static func isLink(_ url: URL) -> Bool { url.scheme?.lowercased() == scheme }
    /// What the note says without that app.
    static func missing(pad: Bool) -> String { pad ? phoneText("MOSS Code isn’t on this iPad") : phoneText("MOSS Code isn’t on this phone") }
}

/// Brings MOSS Code to the front; without it a note says so. The iPhone's block and the iPad's row both wear it.
struct OpensMossCode<Look: View>: View {
    @ViewBuilder let look: () -> Look
    @Environment(\.demoExamples) private var examples
    @Environment(\.openURL) private var openURL
    @State private var none = false
    var body: some View {
        if examples == nil {
        Button { openURL(MossCodeApp.link) { if !$0 { none = true } } } label: { look() }
            .accessibilityLabel("MOSS Code").accessibilityHint(phoneText("Opens the MOSS Code app")).accessibilityIdentifier("open-moss-code")
            .alert(MossCodeApp.missing(pad: UIDevice.current.userInterfaceIdiom == .pad), isPresented: $none) { Button("OK", role: .cancel) {} } message: {
                Text(phoneText("Install it to work with your coding agents from here."))
            }
        }
    }
}

/// The order of the blocks and which of them stand in the bar, kept on this phone.
@MainActor @Observable final class BotPlacesBar {
    /// With the chat and the blocks' own tab, five is what the bar holds.
    static let most = 3
    var pinned: [BotPlace] { didSet { store?.set(pinned.map(\.rawValue), forKey: "bot-bar") } }
    var order: [BotPlace] { didSet { store?.set(order.map(\.rawValue), forKey: "bot-places") } }
    @ObservationIgnored private let store: UserDefaults?
    /// `store`: none in the demo, which begins with the usual blocks and keeps nothing.
    init(store: UserDefaults? = .standard) {
        self.store = store
        let read = { (key: String) in store?.stringArray(forKey: key)?.compactMap(BotPlace.init) }
        pinned = read("bot-bar") ?? [.routines, .library]
        let kept = read("bot-places") ?? []
        order = kept + BotPlace.allCases.filter { !kept.contains($0) }
    }
    func toggle(_ place: BotPlace) {
        if let at = pinned.firstIndex(of: place) { pinned.remove(at: at) } else if pinned.count < Self.most { pinned.append(place) }
    }
}

/// The blocks: a press opens one, a hold offers its place in the bar and their order.
struct BotPlacesPage: View {
    let bot: Bot
    let bar: BotPlacesBar
    @Environment(\.botControls) private var controls
    @Environment(\.accessibilityReduceMotion) private var still
    @Environment(\.dynamicTypeSize) private var letters
    @State private var ordering = false
    @State private var dragged: BotPlace?

    var body: some View {
        ScrollView {
            // (One in a row at the accessibility sizes: beside each other their names broke in the middle of a word.)
            LazyVGrid(columns: letters.isAccessibilitySize ? [GridItem(.flexible())] : [GridItem(.flexible(), spacing: 15), GridItem(.flexible())], spacing: 15) {
                ForEach(bar.order) { place in
                    if ordering {
                        block(place)
                            .opacity(dragged == place ? 0.35 : 1)
                            .onDrag { dragged = place; return NSItemProvider(object: place.rawValue as NSString) }
                            .onDrop(of: [.text], delegate: Swap(place: place, bar: bar, dragged: $dragged, still: still))
                            .accessibilityHint("Drag to move it")
                    } else {
                        NavigationLink(value: place) { block(place) }
                            .buttonStyle(BlockPress())
                            .contextMenu { menu(place) }
                            .accessibilityIdentifier("place-" + place.rawValue)
                    }
                }
            }
            .padding(.horizontal, 22).padding(.top, 14)
            OpensMossCode { codeBlock }
                .buttonStyle(BlockPress()).disabled(ordering).opacity(ordering ? 0.35 : 1)
                .padding(.horizontal, 22).padding(.top, 7)
            Text(ordering ? phoneText("Drag a block to move it") : phoneText("Tap and hold a block to pin it to the tab bar"))
                .font(.footnote).foregroundStyle(Theme.subtle).multilineTextAlignment(.center).padding(.top, 24).padding(.horizontal, 32)
        }
        .background(Color.cardsPage)
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .safeAreaBar(edge: .bottom, spacing: 0) {
            PhoneBar { if !ordering, let search = controls?.search { SearchPill(open: search) } }
        }
        .toolbar {
            ToolbarItem(placement: .topBarLeading) { SidebarButton(rail: true) { controls?.open() } }
            ToolbarItem(placement: .topBarTrailing) {
                if ordering {
                    Button { withAnimation(.snappy(duration: 0.25)) { ordering = false } } label: { MossGlyph(.check, size: 22) }.accessibilityLabel("Done")
                } else {
                    Button { controls?.appSettings?() } label: { MossGlyph(.gear, size: 22) }.accessibilityLabel("Settings").accessibilityIdentifier("places-settings")
                }
            }
        }
        .navigationBarTitleDisplayMode(.inline)
    }

    /// The other app: under the bot's own blocks, as wide as two, with the sign of what leaves this app.
    private var codeBlock: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("MOSS Code").font(.body.weight(.medium)).foregroundStyle(Color.primary)
                Spacer(minLength: 8)
                MossGlyph(.arrowUpRight, size: 18).foregroundStyle(Theme.subtle).dynamicTypeSize(...DynamicTypeSize.accessibility1)
            }
            Spacer(minLength: 12)
            MossGlyph(.code, size: 26).foregroundStyle(Color.primary)
        }
        .frame(maxWidth: .infinity, minHeight: 72, alignment: .leading)
        .padding(19)
        .background(Theme.botBubble, in: .rect(cornerRadius: 26, style: .continuous))
        .contentShape(.rect(cornerRadius: 26, style: .continuous))
    }

    private func block(_ place: BotPlace) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(place.title).font(.body.weight(.medium)).foregroundStyle(Color.primary)
            Spacer(minLength: 12)
            MossGlyph(place.icon, size: 26).foregroundStyle(place == .screen ? tint : .primary)
        }
        .frame(maxWidth: .infinity, minHeight: 72, alignment: .leading)
        .padding(19)
        .background(Theme.botBubble, in: .rect(cornerRadius: 26, style: .continuous))
        .contentShape(.rect(cornerRadius: 26, style: .continuous))
        .contentShape(.contextMenuPreview, .rect(cornerRadius: 26, style: .continuous))
    }
    /// The bot's own colour, as on its bubbles: for its screen alone, the others belong to all of MOSS.
    private var tint: Color { CardPalette.botAccent(name: bot.name, face: bot.face).map { CardPalette.bubble($0) } ?? .primary }

    @ViewBuilder private func menu(_ place: BotPlace) -> some View {
        let on = bar.pinned.contains(place)
        Button { withAnimation(.snappy(duration: 0.25)) { ordering = true } } label: { Label(phoneText("Reorder"), moss: .swapVertical) }
        Button { bar.toggle(place) } label: { Label(on ? phoneText("Unpin from tab bar") : phoneText("Pin to tab bar"), moss: on ? .unpin : .pin) }
            .disabled(!on && bar.pinned.count >= BotPlacesBar.most)
    }

    private struct Swap: DropDelegate {
        let place: BotPlace
        let bar: BotPlacesBar
        @Binding var dragged: BotPlace?
        let still: Bool
        func dropEntered(info: DropInfo) {
            guard let dragged, dragged != place, let from = bar.order.firstIndex(of: dragged), let to = bar.order.firstIndex(of: place) else { return }
            withAnimation(still ? nil : .snappy(duration: 0.28)) { bar.order.move(fromOffsets: [from], toOffset: to > from ? to + 1 : to) }
        }
        func dropUpdated(info: DropInfo) -> DropProposal? { DropProposal(operation: .move) }
        func performDrop(info: DropInfo) -> Bool { dragged = nil; return true }
    }
    private struct BlockPress: ButtonStyle {
        func makeBody(configuration: Configuration) -> some View { configuration.label.opacity(configuration.isPressed ? 0.6 : 1) }
    }
}

/// Where the message box stands on the chat's page: it opens the search over all bots.
private struct SearchPill: View {
    let open: () -> Void
    var body: some View {
        Button(action: open) {
            Text("Search").foregroundStyle(Theme.subtle).frame(maxWidth: .infinity, minHeight: 46)
                .overlay(alignment: .leading) { MossGlyph(.search, size: 22).foregroundStyle(Color.primary).dynamicTypeSize(...ComposerMetrics.iconCap).padding(.leading, 14) }
                .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .glassEffect(.regular.interactive(), in: .capsule)
        .padding(.horizontal, 22).padding(.vertical, 8)
        .accessibilityIdentifier("places-search")
    }
}

/// One of them as a page.
struct BotPlacePage: View {
    let place: BotPlace
    let bot: Bot
    let client: any EngineClient
    let cards: CardsModel
    let hostID: String
    @Environment(\.demoExamples) private var examples
    let conversation: ConversationModel
    let settings: SettingsModel?
    let onChat: () -> Void

    var body: some View {
        Group {
            switch place {
            case .plugins:
                if let examples { DemoExamplePage(examples: examples) } else { if let settings { PluginsPage(model: settings) } }
            case .routines: if let examples { DemoExamplePage(examples: examples, routine: true) } else { BotRoutines(bot: bot, client: client, cards: cards, own: false, onChat: onChat) }
            case .library: LibraryView(client: client)
            case .computer:
                if let settings { ComputersPage(model: settings) }
            case .agents: SideAgents(client: client, cards: cards, hostID: hostID, drafts: conversation.draftStore).padding(.horizontal, 20).fadesUnderTabs(page: .cardsPage).background(Color.cardsPage)
            case .screen:
                if examples != nil { Text("With a paired environment, you can watch your bot use the browser here.").foregroundStyle(Theme.subtle).multilineTextAlignment(.center).padding() } else { BotScreenPage(bot: bot, client: client) }
            }
        }
        .navigationTitle(place.title)
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// The environment's plugins, as in Settings.
private struct PluginsPage: View {
    @Bindable var model: SettingsModel
    @State private var help: SettingsEntry?
    var body: some View {
        CardList { PluginsTab(model: model) }
            .overlay { if !model.loadedSettings { DaybreakConnecting(loading: phoneText("Opening plugins"), compact: true, retry: { await model.load() }) } }
            .settingsPage(model)
            .task { await model.load() }
            .task(id: model.hostRevision) { if model.hostRevision > 0, !model.olderMoss { await model.host.refresh() } }
            .navigationDestination(for: SettingsPage.self) { page in
                switch page {
                case .plugin(let id, let focus): PluginPage(model: model, id: id, onHelp: { help = $0 }).id(focus)
                case .tools(let server): PluginToolsPage(model: model, server: server)
                case .tool(let server, let name): ToolPage(model: model, server: server, name: name)
                default: ModelPluginsPage(model: model)
                }
            }
            .alert(phoneText(help?.title ?? ""), isPresented: Binding(get: { help != nil }, set: { if !$0 { help = nil } }), presenting: help) { _ in Button("OK", role: .cancel) {} } message: { Text(phoneText($0.help ?? "")) }
    }
}

/// The person's computers: a press opens that one's screen.
struct ComputersPage: View {
    let model: SettingsModel
    @Environment(\.openEnvironmentScreen) private var open
    var body: some View {
        CardList {
            Section {
                ForEach(model.environments, id: \.computer) { c in
                    Button { open?(c.computer) } label: {
                        HStack(spacing: 14) {
                            MossGlyph(.laptop, size: 24).frame(width: 28)
                            Text(c.computer)
                            Spacer(minLength: 8)
                            Text(c.online ? phoneText("Online") : phoneText("Offline")).foregroundStyle(Theme.subtle)
                            MossGlyph(.chevronRight, size: 16).foregroundStyle(Theme.subtle)
                        }
                        .foregroundStyle(Color.primary).frame(minHeight: 44).contentShape(.rect)
                    }
                    .buttonStyle(.plain).disabled(!c.online)
                    .containerValue(\.wordsBegin, 60)
                }
            } footer: { Text("See and use an environment’s screen from here.").foregroundStyle(Theme.subtle).cardNote() }
        }
        .task { await model.load() }
    }
}
