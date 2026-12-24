import QuickLook
import SwiftUI

/// The strip at the page's other side in a wide window, as on the desktop: what belongs to the open bot (its screen, the files it
/// sent, its agents, its routines, another computer's screen, its settings). Wide enough for each entry's
/// name beside its icon to begin with; an entry that shows something widens it and leaves the icons.
/// What it shows can take the whole window (`full`), and comes back.
struct BotSideStrip: View {
    enum Entry: String, CaseIterable, Identifiable {
        case screen = "Screen", files = "Library", agents = "Agents", routines = "Routines", environment = "Computer", plugins = "Plugins"
        var id: String { rawValue }
        var icon: MossIcon { switch self { case .screen: .monitor; case .files: .library; case .agents: .agent; case .routines: .calendar; case .environment: .laptop; case .plugins: .plugin } }
    }
    static let page: CGFloat = 304
    /// The rail with the names.
    static let named: CGFloat = 236
    static func width(_ entry: Entry?) -> CGFloat { entry == nil ? named : HostRail.width + page }

    /// A file and the message it came in.
    struct File: Identifiable, Equatable {
        let file: ChatReplyFile
        let message: ChatMessage
        var id: String { "\(message.id)#\(file.n)" }
    }

    let bot: Bot
    let client: any EngineClient
    let cards: CardsModel
    let hostID: String
    @Binding var entry: Entry?
    @Binding var file: File?
    @Binding var full: Bool
    let settings: SettingsModel
    let onPlugin: (String) -> Void
    let onSettings: () -> Void
    @Environment(\.openEnvironmentScreen) private var openScreen
    @Environment(\.windowControls) private var windowControls

    var body: some View {
        HStack(spacing: 0) {
            if let entry {
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 0) {
                        if shownFile != nil {
                            Button { file = nil } label: { MossGlyph(.chevronLeft, size: 20).frame(width: 36, height: 44).contentShape(.rect) }
                                .sideRow("All files", id: "side-all-files", selected: false).padding(.leading, -12)
                        }
                        Text(shownFile?.file.name ?? entry.rawValue).font(.headline).lineLimit(1).truncationMode(.middle).accessibilityAddTraits(.isHeader)
                        Spacer(minLength: 8)
                        Button { full.toggle() } label: { MossGlyph(full ? .collapse : .expand, size: 22).frame(width: 44, height: 44).contentShape(.circle) }
                            .sideRow(full ? "Back beside the chat" : "Fill the window", id: "side-full", selected: false)
                    }
                    .frame(height: 44)
                    .padding(.leading, full ? windowControls.width : 0)
                    words(entry)
                        .frame(maxWidth: full && shownFile == nil ? ReadingColumn.width : .infinity)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                }
                .padding(.leading, 20).padding(.top, BotTopBar.buttonTop - BotTopBar.raised(windowControls))
                .frame(width: full ? nil : Self.page, alignment: .leading)
                .transition(.opacity)
            }
            VStack(alignment: .leading, spacing: entry == nil ? 4 : 12) {
                ForEach(Entry.allCases) { item in
                    Button { if entry == item { full = false }; file = nil; entry = entry == item ? nil : item } label: {
                        label(item.icon, item.rawValue)
                            .background(entry == item ? Color(uiColor: .secondarySystemFill) : .clear, in: SignMark())
                    }
                    .sideRow(item.rawValue, id: "side-" + item.rawValue, selected: entry == item)
                }
                Spacer(minLength: 0)
                Button(action: onSettings) { label(.controls, "Settings") }
                    .sideRow("Bot settings", id: "side-settings", selected: false)
            }
            .padding(.top, BotTopBar.buttonTop - BotTopBar.raised(windowControls))
            .padding(.horizontal, (HostRail.width - 44) / 2)
            .frame(width: entry == nil ? Self.named : HostRail.width)
        }
        .frame(maxHeight: .infinity)
    }

    private var shownFile: File? { entry == .files ? file : nil }

    /// The icon keeps its place in the row while the name beside it comes and goes.
    private func label(_ icon: MossIcon, _ name: String) -> some View {
        HStack(spacing: 12) {
            MossGlyph(icon, size: 22)
            if entry == nil {
                Text(name).lineLimit(1).minimumScaleFactor(0.7).transition(.opacity)
                Spacer(minLength: 0)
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
            SideNone(more: "When \(bot.name) uses a tool that shows its work, like the browser, you can watch it here.")
        case .files:
            if let file { SideFile(file: file, bot: bot, client: client, onEscape: { if full { full = false } else { self.file = nil } }).id(file.id) } else { SideFiles(bot: bot, client: client) { file = $0 } }
        case .agents:
            SideAgents(client: client, cards: cards, hostID: hostID, strip: true).padding(.leading, -8)
        case .routines:
            BotRoutines(bot: bot, client: client, plain: true, onChat: { full = false }).id(bot.id).padding(.leading, -20)
        case .environment:
            SideComputers(model: settings) { openScreen?($0) }
        case .plugins:
            SidePlugins(model: settings, onPlugin: onPlugin)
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
                Text(verbatim: name).font(.subheadline.weight(.medium)).lineLimit(2)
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
                    Button { onOpen(c.computer) } label: { SideListRow(name: c.computer, line: c.online ? "Online" : "Offline") { SideMark(icon: .laptop) } }.buttonStyle(.plain).disabled(!c.online)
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

/// What the bot sent in its replies, the newest first.
private struct SideFiles: View {
    let bot: Bot
    let client: any EngineClient
    let onFile: (BotSideStrip.File) -> Void
    @State private var files: [BotSideStrip.File]?
    @State private var failed = false
    /// How many pages of the conversation are read for it.
    private static let pages = 6

    var body: some View {
        ScrollView {
            if let files, !files.isEmpty {
                LazyVStack(spacing: 0) {
                    ForEach(files) { f in
                        Button { onFile(f) } label: {
                            SideListRow(name: FileSign.short(f.file.name), line: (f.file.name as NSString).pathExtension.uppercased()) {
                                if let data = f.file.preview.flatMap({ Data(base64Encoded: $0) }), let image = UIImage(data: data) {
                                    Image(uiImage: image).resizable().scaledToFill().frame(width: 40, height: 40).clipShape(.rect(cornerRadius: 10))
                                } else {
                                    MossGlyph(.file, size: 20).frame(width: 40, height: 40).background(Color(uiColor: .secondarySystemFill), in: .rect(cornerRadius: 10))
                                }
                            }
                        }
                        .buttonStyle(.plain).accessibilityIdentifier("side-file")
                    }
                }
                .padding(.leading, -8)
            } else if failed { SideNone(more: "Your environment can’t be reached right now.") }
            else if files != nil { SideNone(more: "What \(bot.name) sends you shows up here.") }
        }
        .scrollBounceBehavior(.basedOnSize)
        .task(id: bot.id) {
            var found: [BotSideStrip.File] = [], cursor: Int64?
            for _ in 0..<Self.pages {
                guard let page = try? await client.searchPage(bot: bot.id, cursor: cursor) else { failed = found.isEmpty; break }
                found += page.messages.flatMap { m in m.files.map { BotSideStrip.File(file: $0, message: m) } }
                cursor = page.next
                if cursor == nil { break }
            }
            files = found.sorted { $0.message.at > $1.message.at }
        }
    }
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
    private var line: String? { kept.flatMap { $0.line(file.file, in: file.message) } }
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let url {
                FilePage(url: url, onEscape: onEscape).clipShape(.rect(cornerRadius: 14))
                ShareLink(item: url) { Text("Share or open in…").padding(.horizontal, 16).frame(height: 36).background(Color(uiColor: .secondarySystemFill), in: .capsule) }
                    .buttonStyle(.plain).accessibilityIdentifier("side-share")
            } else if failed { SideNone(more: kept.flatMap { $0.word(file.file) ?? $0.refused[KeptFiles.key(file.file, file.message)] } ?? "It couldn’t be opened. It may have been moved, or your environment can’t be reached.") }
            else {
                VStack(spacing: 10) {
                    if let kept, let coming = kept.coming[KeptFiles.key(file.file, file.message)] {
                        Button { kept.stop(KeptFiles.key(file.file, file.message)) } label: { FetchRing(coming: coming).frame(width: 44, height: 44).contentShape(.circle) }
                            .buttonStyle(.plain).accessibilityLabel("Stop getting \(file.file.name)")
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
            url = await ConversationModel.fetch(file.file, in: file.message, session: bot.mainSession, kept: files)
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

/// The coding agents every bot started: a card for each bot, its face and name at the top and its agents under it, with what each is doing
/// now; one opens over the page. What runs or waits for the person stands first, and so does the bot whose agent moved last.
struct SideAgents: View {
    let client: any EngineClient
    let cards: CardsModel
    let hostID: String
    /// On the strip's own ground a card is lighter than on a page.
    var strip = false
    private struct Opened: Identifiable { let id: String; let model: ConversationModel }
    private struct Group: Identifiable { let bot: Bot; let agents: [SessionRow]; var id: String { bot.id } }
    /// So many of a bot's agents stand there at once, and all that still do something; a press brings the others.
    private static let first = 3
    @State private var groups: [Group]?
    @State private var failed = false
    @State private var opened: Opened?
    @State private var whole: Set<String> = []

    var body: some View {
        ScrollView {
            if let groups, !groups.isEmpty {
                LazyVStack(spacing: 14) { ForEach(groups) { card($0, places: Set(groups.flatMap(\.agents).map(\.computer)).count > 1) } }
                    .padding(.top, 8).padding(.bottom, 24)
            } else if failed { SideNone(more: "Your environment can’t be reached right now.") }
            else if groups != nil { SideNone(more: "When a bot hands work to a coding agent, you can follow it here.") }
        }
        .scrollIndicators(.hidden)
        .scrollBounceBehavior(.basedOnSize)
        .task {
            while !Task.isCancelled {
                if let all = try? await client.sessions(), let bots = try? await client.bots() {
                    let agents = Dictionary(grouping: all.filter { $0.bot != nil && $0.kind == "coding" && $0.archived != true }.sorted { ($0.stillGoing ? 1 : 0, $0.updatedAt) > ($1.stillGoing ? 1 : 0, $1.updatedAt) }) { $0.bot ?? "" }
                    groups = bots.compactMap { bot in agents[bot.id].map { Group(bot: bot, agents: $0) } }.sorted { ($0.agents.map(\.updatedAt).max() ?? 0) > ($1.agents.map(\.updatedAt).max() ?? 0) }
                    failed = false
                } else { failed = groups == nil }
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

    private func card(_ group: Group, places: Bool) -> some View {
        let shape = RoundedRectangle(cornerRadius: 24, style: .continuous)
        let all = whole.contains(group.id) || group.agents.count <= Self.first + 1
        let shown = all ? group.agents : Array(group.agents.enumerated().filter { $0.offset < Self.first || $0.element.stillGoing }.map(\.element))
        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 12) {
                BotFaceView(name: group.bot.name, face: group.bot.face, mood: (group.bot.state ?? .idle).faceMood, size: 28).frame(width: 32)
                Text(group.bot.name).font(.body.weight(.semibold)).lineLimit(1)
            }
            .padding(.horizontal, 14).padding(.top, 14).padding(.bottom, 6)
            .accessibilityElement(children: .ignore).accessibilityLabel(group.bot.name).accessibilityAddTraits(.isHeader)
            ForEach(shown) { row in
                Button { opened = Opened(id: row.id, model: ConversationModel(source: .session(row), client: client, hostID: hostID)) } label: { agent(row, places: places) }
                    .buttonStyle(.plain).accessibilityIdentifier("side-agent")
                if row.id != shown.last?.id || !all { BubbleRim.colour.frame(height: 0.5).padding(.leading, 58) }
            }
            if !all {
                Button { withAnimation(.smooth(duration: 0.3)) { _ = whole.insert(group.id) } } label: {
                    Text("Show \(group.agents.count - shown.count) more").font(.subheadline).foregroundStyle(Theme.subtle)
                        .padding(.leading, 58).frame(maxWidth: .infinity, minHeight: 46, alignment: .leading).contentShape(.rect)
                }
                .buttonStyle(.plain).accessibilityIdentifier("agents-more")
            }
        }
        .padding(.bottom, all ? 6 : 2)
        .background(strip ? Color(uiColor: .secondarySystemGroupedBackground) : Theme.botBubble, in: shape).clipShape(shape).cardRim(24)
    }

    private func agent(_ row: SessionRow, places: Bool) -> some View {
        let look = AgentLook.of(row.backend)
        return HStack(spacing: 12) {
            AgentMarkView(backend: row.backend, size: 24).frame(width: 32)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: row.title ?? look.name).font(strip ? .subheadline : .body).fadesWhenLong(wrapLines: 2)
                Text(verbatim: ([look.name] + (places ? [row.computer] : [])).joined(separator: " · ")).font(.footnote).foregroundStyle(Theme.subtle).lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if let word = row.word, !word.isEmpty { AgentState(word: word) }
        }
        .multilineTextAlignment(.leading)
        .padding(.horizontal, 14).padding(.vertical, 10).frame(minHeight: 60).contentShape(.rect)
        .hoverEffect(.highlight)
        .accessibilityElement(children: .combine)
    }
}

private extension SessionRow {
    /// It runs, waits on something, or waits for the person.
    var stillGoing: Bool { motion == .running || motion == .waiting || word == "Needs you" }
}

/// What an agent does now, at its row's end: a dot that breathes while it runs, orange when it waits for the person, red when it failed;
/// a finished one says so in grey alone.
private struct AgentState: View {
    let word: String
    @State private var low = false
    @Environment(\.accessibilityReduceMotion) private var still
    private var dot: Color? { switch word { case "Running": .green; case "Needs you": Theme.waiting; case "Failed": .red; default: nil } }
    var body: some View {
        HStack(spacing: 6) {
            if let dot {
                Circle().fill(dot).frame(width: 7, height: 7).opacity(low ? 0.35 : 1)
                    .animation(word == "Running" && !still ? .easeInOut(duration: 0.9).repeatForever(autoreverses: true) : nil, value: low)
                    .onAppear { low = word == "Running" && !still }
            }
            Text(word).font(.footnote).foregroundStyle(dot == nil ? Theme.subtle : Color.primary).lineLimit(1)
        }
        .fixedSize()
    }
}
