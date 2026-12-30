import QuickLook
import SwiftUI

/// The strip at the page's other side in a wide window, as on the desktop: what belongs to the open bot (its screen, its
/// routines, its settings) and to all of MOSS (the library, the agents, the computers, the plugins). Wide enough for each entry's
/// name beside its icon to begin with; an entry that shows something widens it and leaves the icons.
/// What it shows can take the whole window (`full`), and comes back.
struct BotSideStrip: View {
    enum Entry: String, CaseIterable, Identifiable {
        case screen = "Screen", files = "Library", agents = "Agents", routines = "Routines", environment = "Computer", plugins = "Plugins"
        var id: String { rawValue }
        var title: String { self == .environment ? phoneText("Environment") : phoneText(rawValue) }
        var icon: MossIcon { switch self { case .screen: .monitor; case .files: .library; case .agents: .agent; case .routines: .calendar; case .environment: .laptop; case .plugins: .plugin } }
    }
    static let page: CGFloat = 304
    /// Keep a full message column beside a page, or show the page over the chat until the window grows again.
    static func needsWholeWindow(_ width: CGFloat) -> Bool { width - HostRail.width - page < 360 }
    /// The rail with the names; wider at the large letters, where they need it to stand whole.
    static func named(_ letters: DynamicTypeSize) -> CGFloat { letters.isAccessibilitySize ? 350 : 236 }
    static func width(_ entry: Entry?, letters: DynamicTypeSize) -> CGFloat { entry == nil ? named(letters) : HostRail.width + page }

    /// A file that is looked at: one of a message in the open chat, or one of the library.
    enum File: Identifiable, Equatable {
        case sent(ChatReplyFile, ChatMessage), library(LibraryItem)
        var id: String { switch self { case .sent(let f, let m): "\(m.id)#\(f.n)"; case .library(let i): i.id } }
        var name: String { switch self { case .sent(let f, _): f.name; case .library(let i): i.name } }
        /// What it is told by while it is got.
        @MainActor var key: String { switch self { case .sent(let f, let m): KeptFiles.key(f, m); case .library(let i): LibraryModel.key(i) } }
        static func == (a: File, b: File) -> Bool { a.id == b.id }
    }

    let bot: Bot
    let client: any EngineClient
    let cards: CardsModel
    let hostID: String
    let drafts: HostDraftStore
    @Binding var entry: Entry?
    @Binding var file: File?
    /// What the card in the chat showed as it was pressed: the screen is that computer's. Nil: the bot's, wherever it works.
    @Binding var work: ScreenWork?
    @Binding var full: Bool
    let mustFill: Bool
    let settings: SettingsModel
    let onPlugin: (String) -> Void
    let onSettings: () -> Void
    /// What the open bot looks at, told in the head while it has the window.
    @Environment(\.demoExamples) private var examples
    @State private var looks: BotScreenPage.Looks?
    @Environment(\.openEnvironmentScreen) private var openScreen
    @Environment(\.windowControls) private var windowControls
    @Environment(\.dynamicTypeSize) private var letters

    var body: some View {
        HStack(spacing: 0) {
            if let entry {
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 0) {
                        if shownFile != nil {
                            Button { file = nil } label: { MossGlyph(.chevronLeft, size: 20).dynamicTypeSize(...ComposerMetrics.iconCap).frame(width: 36, height: 44).contentShape(.rect) }
                                .sideRow(phoneText("All files"), id: "side-all-files", selected: false).padding(.leading, -12)
                        }
                        Text(shownFile?.name ?? (entry == .screen ? BotScreenPage.title(bot) : entry.title)).font(.headline).fadesWhenLong(wrapLines: 1).accessibilityAddTraits(.isHeader)
                        if let looks, wideScreen {
                            Text(verbatim: [looks.title, looks.address].filter { !$0.isEmpty }.joined(separator: " · ")).font(.subheadline).foregroundStyle(Theme.subtle).fadesWhenLong(wrapLines: 1).padding(.leading, 14)
                            if looks.live {
                                HStack(spacing: 6) { Circle().fill(.green).frame(width: 7, height: 7); Text("Live").font(.footnote) }.fixedSize().padding(.leading, 14)
                            } else {
                                Image("opensky", bundle: .module).resizable().scaledToFit().frame(width: 24, height: 24).accessibilityLabel(Text(phoneText("OpenSky"))).padding(.leading, 14)
                            }
                        }
                        Spacer(minLength: 8)
                        Button { full.toggle() } label: { MossGlyph(mustFill ? .close : full ? .collapse : .expand, size: 22).dynamicTypeSize(...ComposerMetrics.iconCap).frame(width: 44, height: 44).contentShape(.circle) }
                            .sideRow(mustFill ? phoneText("Close") : full ? phoneText("Back beside the chat") : phoneText("Fill the window"), id: "side-full", selected: false)
                    }
                    .frame(height: 44)
                    .padding(.leading, full ? windowControls.width : 0)
                    words(entry)
                        .frame(maxWidth: full && shownFile == nil && !wideScreen ? ReadingColumn.width : .infinity)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                        .padding(.leading, wideScreen ? -20 : 0)
                }
                .padding(.leading, 20).padding(.top, BotTopBar.buttonTop - BotTopBar.raised(windowControls))
                .frame(width: full ? nil : Self.page, alignment: .leading)
                .transition(.opacity)
            }
            GeometryReader { room in
                ScrollView {
                    rail.frame(minHeight: room.size.height, alignment: .top)
                }
                .scrollBounceBehavior(.basedOnSize)
            }
            .padding(.top, BotTopBar.buttonTop - BotTopBar.raised(windowControls))
            .frame(width: entry == nil ? Self.named(letters) : HostRail.width)
        }
        .frame(maxHeight: .infinity)
    }

    private var rail: some View {
        VStack(alignment: .leading, spacing: entry == nil ? 4 : 12) {
            ForEach(Entry.allCases) { item in
                Button { if entry == item { full = false }; file = nil; work = nil; entry = entry == item ? nil : item } label: {
                    label(item.icon, item.title)
                        .background(entry == item ? Color(uiColor: .secondarySystemFill) : .clear, in: SignMark())
                }
                .sideRow(item.title, id: "side-" + item.rawValue, selected: entry == item)
            }
            // The other app, under the bot's own places: the small arrow says that it leaves this one.
            OpensMossCode { label(.code, "MOSS Code", leaves: true) }
                .buttonStyle(.plain).contentShape(.hoverEffect, SignMark()).hoverEffect(.highlight)
            Spacer(minLength: 0)
            Button(action: onSettings) { label(.controls, phoneText("Settings")) }
                .sideRow(phoneText("Bot settings"), id: "side-settings", selected: false)
        }
        .padding(.horizontal, (HostRail.width - 44) / 2)
    }

    /// The bot's screen has the window: its picture runs from the edge to the signs.
    private var wideScreen: Bool { full && entry == .screen && looks != nil }
    private var shownFile: File? { entry == .files ? file : nil }

    /// The icon keeps its place in the row while the name beside it comes and goes.
    private func label(_ icon: MossIcon, _ name: String, leaves: Bool = false) -> some View {
        HStack(spacing: 12) {
            MossGlyph(icon, size: 22).dynamicTypeSize(...ComposerMetrics.iconCap)
            if entry == nil {
                Text(name).fadesWhenLong(alwaysFade: true).minimumScaleFactor(0.7).transition(.opacity)
                Spacer(minLength: 0)
                if leaves { MossGlyph(.arrowUpRight, size: 16).foregroundStyle(Theme.subtle).dynamicTypeSize(...ComposerMetrics.iconCap).transition(.opacity) }
            }
        }
        .foregroundStyle(.primary)
        .padding(.horizontal, 11).frame(height: 44)
        // The whole row takes the press, not its sign and its word alone.
        .contentShape(.capsule)
    }

    @ViewBuilder private func words(_ entry: Entry) -> some View {
        switch entry {
        case .screen:
            if examples != nil { Text("With a paired environment, you can watch your bot use the browser here.").foregroundStyle(Theme.subtle).multilineTextAlignment(.center).padding() } else {
                let its = work?.worker == .bot(bot.id) ? work : nil
                BotScreenPage(.bot(bot), at: its?.computer, tab: its?.tab, client: client, strip: true, full: full) { looks = $0 }.id([bot.id, its?.computer, its?.tab])
            }
        case .files:
            if let file { SideFile(file: file, bot: bot, client: client, onEscape: { if full { full = false } else { self.file = nil } }).id(file.id) } else { LibraryView(client: client, strip: true, onFile: { file = .library($0) }) }
        case .agents:
            SideAgents(client: client, cards: cards, hostID: hostID, drafts: drafts, strip: true).padding(.leading, -8)
        case .routines:
            if let examples { DemoExamplePage(examples: examples, routine: true) } else { BotRoutines(bot: bot, client: client, cards: cards, plain: true, onChat: { full = false }).padding(.leading, -8) }
        case .environment:
            SideComputers(model: settings) { openScreen?($0) }
        case .plugins:
            if let examples { DemoExamplePage(examples: examples) } else { SidePlugins(model: settings, onPlugin: onPlugin) }
        }
    }
}

private extension View {
    func sideRow(_ name: String, id: String, selected: Bool) -> some View {
        buttonStyle(.plain).contentShape(.rect(cornerRadius: SignMark.radius))
            .contentShape(.hoverEffect, SignMark()).hoverEffect(.highlight)
            .accessibilityLabel(name).accessibilityIdentifier(id)
            .accessibilityAddTraits(selected ? [.isSelected] : [])
    }
}

/// The button at the very corner that opens it; on a phone's page there is none.
struct SideStripButton: View {
    @Environment(\.drawerDocked) private var docked
    @Environment(\.botControls) private var controls
    var body: some View {
        if docked, let side = controls?.side {
            Button(action: side) { MossGlyph(.panel, size: 22) }.accessibilityLabel("Sidebar").accessibilityIdentifier("side-open")
        }
    }
}

/// A row of the strip's pages: a mark, a name and a line under it.
private struct SideListRow<Mark: View>: View {
    let name: String
    let line: String
    @ViewBuilder let mark: () -> Mark
    var body: some View {
        HStack(spacing: 12) {
            mark().frame(width: 40, height: 40)
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: name).font(.subheadline.weight(.medium)).modifier(FadingLines(lines: 2))
                Text(verbatim: line).font(.footnote).foregroundStyle(Theme.subtle)
            }
            .multilineTextAlignment(.leading)
            Spacer(minLength: 0)
        }
        .padding(8).frame(minHeight: 56)
        .contentShape(.rect(cornerRadius: 14))
        .contentShape(.hoverEffect, .rect(cornerRadius: 14)).hoverEffect(.highlight)
    }
}

/// The person's computers: a press opens that one's screen.
private struct SideComputers: View {
    let model: SettingsModel
    let onOpen: (String) -> Void
    var body: some View {
        ScrollView {
            VStack(spacing: 0) {
                ForEach(model.environments, id: \.computer) { c in
                    Button { onOpen(c.computer) } label: { SideListRow(name: c.computer, line: c.online ? phoneText("Online") : phoneText("Offline")) { SideMark(icon: .laptop) } }.buttonStyle(.plain).disabled(!c.online)
                }
            }
            .padding(.leading, -8)
        }
        .scrollBounceBehavior(.basedOnSize).task { await model.load() }
    }
}

/// The environment's plugins: a press opens that one in Settings.
private struct SidePlugins: View {
    let model: SettingsModel
    let onPlugin: (String) -> Void
    var body: some View {
        ScrollView {
            LazyVStack(spacing: 0) {
                ForEach(model.host.plugins.filter { !$0.provider && model.opens($0) }) { p in
                    Button { onPlugin(p.id) } label: { SideListRow(name: p.name, line: p.stateWords) { SideMark(icon: .plugin) } }.buttonStyle(.plain)
                }
            }
            .padding(.leading, -8)
        }
        .scrollBounceBehavior(.basedOnSize)
        .task { await model.load() }
        .task(id: model.hostRevision) { if model.hostRevision > 0, !model.olderMoss { await model.host.refresh() } }
    }
}
private struct SideMark: View {
    let icon: MossIcon
    var body: some View { MossGlyph(icon, size: 20).frame(width: 40, height: 40).background(Color(uiColor: .secondarySystemFill), in: .rect(cornerRadius: 10)) }
}

/// The one line of a page that holds nothing yet: what will be there, or what to do. That it is empty can be seen.
struct EmptyLine: View {
    let words: String
    init(_ words: String) { self.words = words }
    var body: some View {
        Text(words).foregroundStyle(Theme.subtle).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 32).frame(maxWidth: 420).frame(maxWidth: .infinity)
    }
}
/// The same in the strip, near its top.
struct SideNone: View {
    let more: String
    var body: some View { EmptyLine(more).padding(.horizontal, -12).padding(.top, 40) }
}

/// One file, drawn by the system's own preview, with Share under it.
private struct SideFile: View {
    let file: BotSideStrip.File
    let bot: Bot
    let client: any EngineClient
    let onEscape: () -> Void
    @State private var url: URL?
    @State private var kept: KeptFiles?
    @State private var failed = false
    /// How far it has come, or why it isn't here.
    private var line: String? {
        guard let kept else { return nil }
        return switch file { case .sent(let f, let m): kept.line(f, in: m); case .library(let i): kept.line(file.key, kept: !i.kept.isEmpty, size: i.size) }
    }
    private var why: String? {
        if case .sent(let f, _) = file, let word = kept?.word(f) { return word }
        return kept?.refused[file.key].map { phoneText($0) }
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let url {
                FilePage(url: url, onEscape: onEscape).clipShape(.rect(cornerRadius: 14))
                ShareLink(item: url) { Text("Share or open in…").padding(.horizontal, 16).frame(height: 36).background(Color(uiColor: .secondarySystemFill), in: .capsule) }
                    .buttonStyle(.plain).accessibilityIdentifier("side-share")
            } else if failed { SideNone(more: why ?? phoneText("It couldn’t be opened. It may have been moved, or your environment can’t be reached.")) }
            else {
                VStack(spacing: 10) {
                    if let kept, let coming = kept.coming[file.key] {
                        Button { kept.stop(file.key) } label: { FetchRing(coming: coming).frame(width: 44, height: 44).contentShape(.circle) }
                            .buttonStyle(.plain).accessibilityLabel(phoneText("Stop getting {0}", file.name))
                        if let line { Text(line).font(.footnote).foregroundStyle(Theme.subtle) }
                    } else { ProgressView() }
                }
                .frame(maxWidth: .infinity).padding(.top, 60)
            }
        }
        .padding(.bottom, 16)
        .task {
            let files = kept ?? KeptFiles(client: client)
            kept = files
            url = switch file {
            case .sent(let f, let m): await ConversationModel.fetch(f, in: m, session: bot.mainSession, kept: files)
            case .library(let i): await files.fetch(file.key, kept: !i.kept.isEmpty, name: i.name, at: .library(id: i.id))
            }
            failed = url == nil
        }
        .modifier(AsksBeforeLargeHere(kept: kept))
    }
}

private struct AsksBeforeLargeHere: ViewModifier {
    let kept: KeptFiles?
    func body(content: Content) -> some View { if let kept { content.modifier(AsksBeforeLarge(kept: kept)) } else { content } }
}

private struct FilePage: UIViewControllerRepresentable {
    let url: URL
    let onEscape: () -> Void
    /// The preview takes the attached keyboard, so Escape is its own to pass on.
    final class Page: QLPreviewController {
        var onEscape: (() -> Void)?
        override var keyCommands: [UIKeyCommand]? {
            let escape = UIKeyCommand(input: UIKeyCommand.inputEscape, modifierFlags: [], action: #selector(leave))
            escape.wantsPriorityOverSystemBehavior = true
            return [escape]
        }
        @objc private func leave() { onEscape?() }
    }
    final class Source: NSObject, QLPreviewControllerDataSource {
        let url: URL
        init(url: URL) { self.url = url }
        func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
        func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem { url as NSURL }
    }
    func makeCoordinator() -> Source { Source(url: url) }
    func makeUIViewController(context: Context) -> Page {
        let page = Page()
        page.dataSource = context.coordinator
        return page
    }
    func updateUIViewController(_ page: Page, context: Context) { page.onEscape = onEscape }
}

/// The coding agents every bot started: under each bot's face and name its agents, each the block its session has in the
/// conversation; one opens over the page. What runs or waits for the person stands first, and so does the bot whose agent moved last.
struct SideAgents: View {
    let client: any EngineClient
    let cards: CardsModel
    let hostID: String
    /// What is written in an agent's session, or picked on its question, stands when it is opened again.
    let drafts: HostDraftStore?
    /// On the strip's own ground a card is lighter than on a page.
    var strip = false
    private struct Opened: Identifiable { let id: String; let model: ConversationModel }
    private struct Group: Identifiable { let bot: Bot; let agents: [SessionRow]; var id: String { bot.id } }
    /// So many stand beside each other; two rows of a bot's agents are there at once (three where one stands alone), and all that
    /// still do something. A press brings the others.
    @State private var columns = 1
    @State private var groups: [Group]?
    @State private var failed = false
    @State private var opened: Opened?
    @State private var whole: Set<String> = []

    var body: some View {
        ScrollView {
            if let groups, !groups.isEmpty {
                LazyVStack(spacing: 28) { ForEach(groups) { part($0) } }
                    .onGeometryChange(for: Int.self, of: { $0.size.width >= 520 ? 2 : 1 }) { columns = $0 }
                    .frame(maxWidth: strip ? .infinity : ReadingColumn.width).frame(maxWidth: .infinity)
                    .padding(.top, 8).padding(.bottom, 24)
            } else if failed { SideNone(more: phoneText("Your environment can’t be reached right now.")) }
            else if groups != nil { SideNone(more: phoneText("When a bot hands work to a coding agent, you can follow it here.")) }
        }
        .scrollIndicators(.hidden)
        .scrollBounceBehavior(.basedOnSize)
        .task {
            while !Task.isCancelled {
                if let all = try? await client.sessions(), let bots = try? await client.bots() {
                    let agents = Dictionary(grouping: all.filter { $0.isBotsWork && $0.archived != true }.sorted { ($0.stillGoing ? 1 : 0, $0.updatedAt) > ($1.stillGoing ? 1 : 0, $1.updatedAt) }) { $0.bot ?? "" }
                    groups = bots.compactMap { bot in agents[bot.id].map { Group(bot: bot, agents: $0) } }.sorted { ($0.agents.map(\.updatedAt).max() ?? 0) > ($1.agents.map(\.updatedAt).max() ?? 0) }
                    failed = false
                } else { failed = groups == nil }
                if client is DemoEngineClient { break }
                try? await Task.sleep(for: .seconds(5))
            }
        }
        .sheet(item: $opened) { target in
            NavigationStack {
                ConversationScreen(model: target.model, cards: cards)
                    .environment(\.botControls, nil)
                    .environment(\.sessionControls, nil)
                    .safeAreaInset(edge: .top) {
                        HStack {
                            Text(target.model.title).font(.headline).fadesWhenLong(wrapLines: 1)
                            Spacer()
                            Button("Done") { opened = nil }
                        }.padding(.horizontal).padding(.vertical, 8)
                    }
            }
        }
    }

    private func part(_ group: Group) -> some View {
        let first = columns * 2 + (columns == 1 ? 1 : 0), all = whole.contains(group.id) || group.agents.count <= first + 1
        let shown = all ? group.agents : Array(group.agents.enumerated().filter { $0.offset < first || $0.element.stillGoing }.map(\.element))
        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 10) {
                BotFaceView(name: group.bot.name, face: group.bot.face, mood: (group.bot.state ?? .idle).faceMood, size: 28)
                Text(group.bot.name).font(.body.weight(.semibold)).fadesWhenLong(alwaysFade: true)
            }
            .padding(.horizontal, 4).padding(.bottom, 10)
            .accessibilityElement(children: .ignore).accessibilityLabel(group.bot.name).accessibilityAddTraits(.isHeader)
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10), count: columns), spacing: strip ? 8 : 10) {
                ForEach(shown) { row in
                    SessionBlock(session: .init(title: row.title ?? (row.isTask ? phoneText("A copy of it") : AgentLook.of(row.backend).name), id: row.id), given: row,
                                 ground: strip ? Color(uiColor: .secondarySystemGroupedBackground) : Theme.cardGround) { _ in
                        opened = Opened(id: row.id, model: ConversationModel(source: .session(row), client: client, hostID: hostID, draftStore: drafts))
                        return true
                    }
                }
            }
            if !all {
                Button { withAnimation(.smooth(duration: 0.3)) { _ = whole.insert(group.id) } } label: {
                    Text(phoneText("Show {0} more", group.agents.count - shown.count)).font(.subheadline).foregroundStyle(Theme.subtle)
                        .padding(.horizontal, 4).frame(minHeight: 44).contentShape(.rect)
                }
                .buttonStyle(.plain).accessibilityIdentifier("agents-more")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private extension SessionRow {
    /// It runs, waits on something, or waits for the person.
    var stillGoing: Bool { motion == .running || motion == .waiting || word == "Needs you" || isTask }
}
