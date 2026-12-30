import QuickLook
import SwiftUI

/// Where a file of the library leads: to its session, and to the chat of the bot it is of where the app has bots.
struct LibraryWays {
    var session: (@MainActor (String) async -> Bool)?
    var bot: (@MainActor (String) -> Void)?
}
extension EnvironmentValues { @Entry var libraryWays = LibraryWays() }

/// The bots' app: a session shows over the page, as from a bot's own words; a bot's chat takes its place.
struct LibraryLeads: ViewModifier {
    let client: any EngineClient
    let hostID: String
    let drafts: HostDraftStore?
    let cards: CardsModel
    let bot: @MainActor (String) -> Void
    @State private var linked: LinkedConversation?
    func body(content: Content) -> some View {
        content.environment(\.libraryWays, LibraryWays(session: { id in
            guard let model = await ConversationModel.ofSession(id, client: client, hostID: hostID, draftStore: drafts) else { return false }
            linked = LinkedConversation(id: id, model: model)
            return true
        }, bot: bot))
        .modifier(ShowsLinked(linked: $linked, cards: cards, open: nil))
    }
}

/// The Library, one for both apps: every file of the person's bots, sessions and agents, what they sent and what they made (`library.list`,
/// `LibraryModel`). The newest stand in a grid of two full rows, each older one is a block; over them a tab for each kind, at the foot the search and
/// beside it whose, which bot's and the order. On an iPhone and in the bar's tab a page, in a wide window's strip one of its pages.
/// Code opens the same Library from the sidebar, a search or the files of one session.
struct LibraryScreen: View {
    let client: any EngineClient
    var session: String? = nil
    var sessions: [SessionRow] = []
    var search = ""
    var computer: String? = nil
    var select: ((SessionRow) -> Void)? = nil

    var body: some View {
        LibraryView(client: client, code: true, session: session, search: search,
                    computer: computer, places: Set(sessions.map(\.computer)))
            .navigationTitle(session == nil ? phoneText("Library") : phoneText("Session files")).navigationBarTitleDisplayMode(.inline)
            .environment(\.libraryWays, ways)
    }

    private var ways: LibraryWays {
        guard let select else { return LibraryWays() }
        return LibraryWays(session: { id in
            guard let row = sessions.first(where: { $0.id == id && $0.archived != true }) else { return false }
            select(row)
            return true
        })
    }
}

struct LibraryView: View {
    let client: any EngineClient
    /// In the strip: its own ground, narrower, and a file opens there.
    var strip = false
    var onFile: ((LibraryItem) -> Void)?

    enum Kind: String, CaseIterable, Identifiable {
        case pictures = "Pictures", documents = "Documents", tables = "Tables", other = "Other"
        var id: String { rawValue }
        static func of(_ item: LibraryItem) -> Kind {
            switch item.kind {
            case "picture": .pictures
            case "document", "slides", "page": .documents
            case "sheet": .tables
            default: .other
            }
        }
        /// As the engine names them.
        var asked: [String] {
            switch self { case .pictures: ["picture"]; case .documents: ["document", "slides", "page"]; case .tables: ["sheet"]; case .other: ["video", "sound", "file"] }
        }
    }
    private static let whose: [LibraryAsk.By: String] = [.bots: "From your bots", .sessions: "From sessions", .person: "Yours"]
    private static let orders: [LibraryAsk.Sort: String] = [.newest: "Newest first", .oldest: "Oldest first", .name: "By name"]
    /// So many stand beside each other in the grid; it has two full rows of the latest.
    @State private var fits = 3
    @Environment(\.dynamicTypeSize) private var letters
    /// At the largest letters fewer stand beside each other, so that their names can be read.
    private var columns: Int { letters.isAccessibilitySize ? max(2, fits * 2 / 3) : fits }
    private var gap: CGFloat { strip ? 10 : 12 }

    private let code: Bool
    private let session: String?
    private let places: Set<String>
    @State private var computer: String?
    @State private var origin: String?
    @State private var fileType: String?
    @State private var grid: Bool?
    @State private var creates = false
    @State private var newFile = false
    @State private var made: CreatedFile?
    @State private var model: LibraryModel
    @State private var words = ""
    @State private var kind: Kind?
    @State private var by: LibraryAsk.By?
    @State private var from: String?
    @State private var sort = LibraryAsk.Sort.newest
    @State private var bots: [Bot] = []
    @State private var shown: URL?
    @State private var zoom = FileZoom()
    @State private var reach: ScrollViewProxy?
    @State private var lost: String?
    @FocusState private var typing: Bool
    @Environment(\.libraryWays) private var ways

    init(client: any EngineClient, strip: Bool = false, onFile: ((LibraryItem) -> Void)? = nil, code: Bool = false,
         session: String? = nil, search: String = "", computer: String? = nil, places: Set<String> = []) {
        self.client = client; self.strip = strip; self.onFile = onFile
        self.code = code; self.session = session; self.places = places
        _words = State(initialValue: search)
        _computer = State(initialValue: computer)
        _model = State(initialValue: LibraryModel(client: client, session: session))
    }

    private var ask: LibraryAsk {
        LibraryAsk(words.trimmingCharacters(in: .whitespacesAndNewlines), kinds: fileType.map { [$0] } ?? kind?.asked ?? [],
                   by: by, bot: from, sort: sort, session: session, computer: computer, origin: origin)
    }
    private var filters: Bool { by != nil || from != nil || sort != .newest || computer != nil || origin != nil || fileType != nil }
    private func clearFilters() {
        by = nil; from = nil; sort = .newest; computer = nil; origin = nil; fileType = nil; kind = nil
    }
    private var tab: Binding<Kind?> {
        Binding(get: { kind }, set: { kind = $0; fileType = nil })
    }
    private var narrowed: Bool { ask != LibraryAsk() }

    var body: some View {
        // Pictures alone are all a grid; a search or a filter gives rows, so that names can be read.
        let found = model.items
        let mode = grid
        let tiles = mode == true || (mode == nil && kind == .pictures) ? found : mode == false || narrowed ? [] : Array(found.prefix(2 * columns))
        let rows = Array(found.dropFirst(tiles.count))
        ScrollViewReader { page in ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                PageTabs(items: [(nil, phoneText("All"))] + Kind.allCases.map { ($0, phoneText($0.rawValue)) }, picked: tab, small: strip).padding(.bottom, 14)
                if filters { chips.padding(.bottom, 14) }
                if let said = model.errorText { Text(phoneText(said)).font(.footnote).foregroundStyle(Theme.subtle).padding(.leading, strip ? 4 : 18).padding(.bottom, 10) }
                if !tiles.isEmpty {
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: gap, alignment: .top), count: columns),
                              alignment: .leading, spacing: 16) { ForEach(tiles) { tile($0) } }
                }
                if !rows.isEmpty {
                    if !tiles.isEmpty { Text("Earlier").font(.subheadline).foregroundStyle(Theme.subtle).padding(.leading, strip ? 4 : 18).padding(.top, 24).padding(.bottom, 8) }
                    blocks(rows)
                }
                if !model.loaded { ProgressView().frame(maxWidth: .infinity).padding(.top, 60) }
                else if found.isEmpty, !model.hasMore { EmptyLine(model.failed ? phoneText("Your environment can’t be reached right now.") : narrowed ? phoneText("Nothing found.") : phoneText("What your bots and agents make, and what you send them, shows up here.")).padding(.top, 40) }
                // What it is narrowed to may lie further back: the list is read on until something is there, and as its end comes into view.
                if model.hasMore { ProgressView().frame(maxWidth: .infinity).padding(.top, 20).id(model.items.count).onScrollVisibilityChange(threshold: 0.01) { if $0 { Task { await model.more() } } } }
                if let foot = model.foot, !model.items.isEmpty, !narrowed, !model.hasMore {
                    Text(foot).font(.footnote).foregroundStyle(Theme.subtle).padding(.leading, strip ? 4 : 18).padding(.top, 14).accessibilityIdentifier("library-space")
                }
            }
            .frame(maxWidth: strip ? .infinity : ReadingColumn.width)
            .onGeometryChange(for: Int.self, of: { max(3, Int(($0.size.width + 12) / 126)) }) { fits = $0 }
            .frame(maxWidth: .infinity)
            .padding(.leading, strip ? 0 : CardList<EmptyView>.margin).padding(.trailing, strip ? 8 : CardList<EmptyView>.margin).padding(.top, 6).padding(.bottom, 20)
            .animation(.smooth(duration: 0.25), value: narrowed)
        }
        .onAppear { reach = page }
        #if DEBUG
        .launchScroll()
        #endif
        .scrollIndicators(.hidden).scrollDismissesKeyboard(.interactively)
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        }
        .background(strip ? Color.clear : Color.cardsPage)
        .safeAreaBar(edge: .bottom, spacing: 0) { if strip { bar.padding(.trailing, 8).padding(.bottom, 16) } else { PhoneBar { bar.padding(.horizontal, 22).padding(.vertical, 8).frame(maxWidth: ReadingColumn.width) } } }
        .modifier(MadeFilePreview(file: $shown, enabled: code))
        .task { if code && session == nil { creates = await model.canCreate() } }
        .toolbar {
            if creates {
                ToolbarItem(placement: .primaryAction) {
                    Button(phoneText("New file"), moss: .plus) { newFile = true }.accessibilityIdentifier("library-new-file")
                }
            }
        }
        .sheet(isPresented: $newFile, onDismiss: {
            guard let file = made else { return }
            made = nil
            Task { shown = await model.kept.fetch(file.id, kept: false, name: file.name, at: .library(id: file.id)) }
        }) {
            NewLibraryDocument(model: model) { file in
                clearFilters()
                words = ""
                made = file
                newFile = false
            }
        }
        .modifier(AsksBeforeLarge(kept: model.kept, here: zoom.shown == nil))
        .zoomsFiles(zoom)
        .alert("Couldn’t open it", isPresented: Binding(get: { lost != nil }, set: { if !$0 { lost = nil } }), presenting: lost) { _ in Button("OK") {} } message: { Text($0) }
        .alert(model.deleting.map { phoneText("Delete {0}?", $0.name) } ?? "", isPresented: Binding(get: { model.deleting != nil }, set: { if !$0 { model.deleting = nil } }), presenting: model.deleting) { item in
            Button("Delete", role: .destructive) { Task { await model.delete(item) } }
            Button("Keep it", role: .cancel) {}
        } message: { item in Text(phoneText("It goes from the library on {0}, for all your devices. Its messages can't open it any more.", model.space?.on ?? item.on)) }
        .task { if ways.bot != nil { bots = (try? await client.bots()) ?? [] } }
        .task(id: ask) {
            // (Words are waited for a moment as they are typed; a tab or a choice asks at once.)
            if model.loaded, ask.words != model.ask.words { try? await Task.sleep(for: .milliseconds(250)) }
            guard !Task.isCancelled else { return }
            model.ask = ask
            await model.follow()
        }
        .refreshable { await model.load() }
    }

    // MARK: The foot

    private var bar: some View {
        GlassEffectContainer(spacing: 8) {
            HStack(spacing: 8) {
                PageSearch(words: $words, prompt: phoneText("Search files"), id: "library-search", typing: $typing)
                Menu {
                    Picker("Whose", selection: $by) {
                        Text("All files").tag(LibraryAsk.By?.none)
                        ForEach(ways.bot == nil ? [.sessions, .person] : LibraryAsk.By.allCases, id: \.self) { Text(phoneText(Self.whose[$0]!)).tag(LibraryAsk.By?.some($0)) }
                    }.pickerStyle(.inline)
                    if bots.count > 1 {
                        Picker(from.flatMap { id in bots.first { $0.id == id }?.name } ?? phoneText("All bots"), selection: $from) {
                            Text("All bots").tag(String?.none)
                            ForEach(bots) { Text($0.name).tag(String?.some($0.id)) }
                        }.pickerStyle(.menu)
                    }
                    Picker("Order", selection: $sort) { ForEach(LibraryAsk.Sort.allCases, id: \.self) { Text(phoneText(Self.orders[$0]!)).tag($0) } }.pickerStyle(.inline)
                    if code { codeOptions }
                } label: {
                    let on = filters
                    MossGlyph(.filterLines, size: 22).foregroundStyle(on ? Color(uiColor: .systemBackground) : Color.primary)
                        .frame(width: 46, height: 46).background(on ? Theme.inverse : Color.clear, in: .circle).contentShape(.circle)
                }
                .menuOrder(.fixed).glassEffect(.regular.interactive(), in: .circle).dynamicTypeSize(...ComposerMetrics.iconCap)
                .accessibilityLabel("Whose and order").accessibilityIdentifier("library-filter")
            }
        }
    }
    @ViewBuilder private var codeOptions: some View {
        let computers = places.union(model.computers)
        if computers.count > 1 || computer != nil {
            Picker("Environment", selection: $computer) {
                Text("All environments").tag(String?.none)
                ForEach(computers.sorted(), id: \.self) { on in Text(verbatim: Sealed.visible(on)).tag(String?.some(on)) }
            }.pickerStyle(.menu)
        }
        if session == nil {
            Picker("Source", selection: $origin) {
                Text("All sources").tag(String?.none)
                Text("My files").tag(String?.some("own"))
                Text("Sessions").tag(String?.some("sessions"))
            }.pickerStyle(.menu)
        }
        Picker("File type", selection: Binding(get: { fileType }, set: { fileType = $0; kind = nil })) {
            Text("All types").tag(String?.none)
            ForEach(["page", "document", "sheet", "slides", "picture", "video", "sound", "file"], id: \.self) { value in
                Label(value == "file" ? phoneText("Other files") : phoneText(value.capitalized), moss: LibraryModel.icon(value)).tag(String?.some(value))
            }
        }.pickerStyle(.menu)
        Picker("View", selection: $grid) {
            Text("Automatic").tag(Bool?.none)
            Label(phoneText("List"), moss: .list).tag(Bool?.some(false))
            Label(phoneText("Grid"), moss: .grid).tag(Bool?.some(true))
        }.pickerStyle(.menu)
        if filters || kind != nil { Button("Clear filters") { clearFilters() } }
    }

    /// What it is narrowed to, each taken off by a press.
    private var chips: some View {
        ScrollView(.horizontal) { HStack(spacing: 8) {
            if let computer { chip(Sealed.visible(computer)) { self.computer = nil } }
            if let origin { chip(origin == "own" ? phoneText("My files") : phoneText("Sessions")) { self.origin = nil } }
            if let fileType { chip(fileType == "file" ? phoneText("Other files") : phoneText(fileType.capitalized)) { self.fileType = nil } }
            if let by { chip(phoneText(Self.whose[by]!)) { self.by = nil } }
            if let from, let bot = bots.first(where: { $0.id == from }) { chip(bot.name) { self.from = nil } }
            if sort != .newest { chip(phoneText(Self.orders[sort]!)) { sort = .newest } }
        } }
        .scrollIndicators(.hidden).scrollBounceBehavior(.basedOnSize, axes: .horizontal).scrollClipDisabled()
    }
    private func chip(_ name: String, off: @escaping () -> Void) -> some View {
        Button(action: off) {
            HStack(spacing: 6) { Text(name).font(.subheadline); MossGlyph(.close, size: 14).foregroundStyle(Theme.subtle) }
                .padding(.leading, 14).padding(.trailing, 10).padding(.vertical, 4).frame(minHeight: 44).background(Theme.softButton, in: .capsule).contentShape(.capsule)
        }
        .buttonStyle(.plain).accessibilityLabel(phoneText("{0}, remove", name))
    }

    // MARK: The files

    /// Pressed while it comes, it is stopped; one that lies only on an environment that is off can't be opened now.
    private func press(_ item: LibraryItem) {
        typing = false
        let key = LibraryModel.key(item)
        if model.kept.coming[key] != nil { return model.stop(item) }
        guard !model.away(item) else { return }
        // A picture or a film grows out of its place, also in the strip.
        if let file = whole(item) {
            return zoom.show(file, in: ZoomRow(files: { model.items.compactMap(whole) }, more: { before in
                // (The list begins with its first one; further back it goes on.)
                guard !before else { return }
                let had = model.items.count { opensAs($0) != nil }
                while model.hasMore, model.items.count(where: { opensAs($0) != nil }) == had {
                    let all = model.items.count
                    await model.more()
                    if model.items.count == all { return }
                }
            }, bring: { file in reach?.scrollTo(file.id, anchor: .center) }))
        }
        if let onFile { return onFile(item) }
        Task {
            if let url = await model.open(item) { shown = url }
            // (Why it didn't come stands on it; stopped, it says nothing.)
            else if model.kept.refused[key] == nil, !model.stopped(item) { lost = phoneText("It may have been moved, or your environment can’t be reached.") }
        }
    }
    /// What a press shows whole; one that lies only on an environment that is off can't be opened now.
    private func whole(_ item: LibraryItem) -> ZoomedFile? {
        guard let kind = opensAs(item), !model.away(item) else { return nil }
        return ZoomedFile(id: item.id, name: item.name, film: kind != .picture, preview: { LibraryPreviews.had(item) }, look: { await LibraryPreviews.of(item, client: client) },
                          kept: model.kept, key: LibraryModel.key(item), sound: kind == .sound) { await model.open(item) }
    }
    private func opensAs(_ item: LibraryItem) -> ZoomedFile.Kind? { item.kind == "video" ? .film : item.kind == "sound" ? .sound : ZoomedFile.kind(item.name, picture: item.kind == "picture") }
    /// What can be done with one that is held: back to where it is from, and Delete for one the library keeps.
    @ViewBuilder private func more(_ item: LibraryItem) -> some View {
        if let id = item.session, let open = ways.session {
            Button(item.chat ? phoneText("Go to chat") : phoneText("Go to session")) { typing = false; Task { if !(await open(id)) { lost = phoneText("Its session can’t be reached right now.") } } }
        } else if let id = item.bot, let open = ways.bot { Button("Go to chat") { typing = false; open(id) } }
        if !item.kept.isEmpty { Button("Delete", role: .destructive) { model.deleting = item } }
    }

    private func tile(_ item: LibraryItem) -> some View {
        let away = model.away(item), coming = model.kept.coming[LibraryModel.key(item)]
        return Button { press(item) } label: {
            VStack(alignment: .leading, spacing: 2) {
                let shape = RoundedRectangle(cornerRadius: strip ? 16 : 20, style: .continuous)
                Color.clear.aspectRatio(1, contentMode: .fit)
                    .overlay { Preview(item: item, client: client, model: model, sign: strip ? 28 : 34, plays: true) }
                    .overlay(alignment: .topTrailing) { if !away, coming == nil, !model.kept.here.contains(LibraryModel.key(item)) { DownloadSign() } }
                    .overlay { if let coming { FetchRing(coming: coming).foregroundStyle(.white).frame(maxWidth: .infinity, maxHeight: .infinity).background(.black.opacity(0.35)).environment(\.colorScheme, .dark) } }
                    .clipShape(shape).cardRim(strip ? 16 : 20).zoomSource(item.id, radius: strip ? 16 : 20).padding(.bottom, 5)
                Text(verbatim: FileSign.short(item.name)).font(.footnote).foregroundStyle(Color.primary).fadesWhenLong(wrapLines: nil)
                Text(verbatim: away ? phoneText("{0} is off", item.on) : coming != nil || model.kept.refused[LibraryModel.key(item)] != nil ? model.line(item) : whose(item)).font(.caption).foregroundStyle(Theme.subtle).fadesWhenLong(wrapLines: nil)
            }
            .opacity(away ? 0.5 : 1)
            .contentShape(.rect)
        }
        .buttonStyle(.plain).hoverEffect(.lift).contextMenu { more(item) }.accessibilityActions { more(item) }
        .accessibilityLabel((coming == nil ? "" : phoneText("Stop getting ")) + "\(item.name), \(model.line(item))").accessibilityIdentifier("library-" + item.name)
    }

    /// The older ones, each a block of its own: two beside each other, one on a phone's page and in the narrow strip.
    private func blocks(_ rows: [LibraryItem]) -> some View {
        let shape = RoundedRectangle(cornerRadius: 20, style: .continuous)
        return LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: gap), count: fits > 3 && !letters.isAccessibilitySize ? 2 : 1), spacing: strip ? 8 : 10) {
            ForEach(rows) { item in
                let away = model.away(item), coming = model.kept.coming[LibraryModel.key(item)]
                Button { press(item) } label: {
                    HStack(spacing: strip ? 10 : 12) {
                        Color.clear.frame(width: 40, height: 40).overlay { Preview(item: item, client: client, model: model, sign: 22) }
                            .clipShape(.rect(cornerRadius: 11, style: .continuous)).zoomSource(item.id, radius: 11)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: FileSign.short(item.name)).font(strip ? .subheadline : .body).fadesWhenLong(wrapLines: nil)
                            Text(verbatim: line(item)).font(.footnote).foregroundStyle(Theme.subtle).fadesWhenLong(wrapLines: nil)
                        }
                        Spacer(minLength: 0)
                        if let coming { FetchRing(coming: coming) }
                        else if !away, !model.kept.here.contains(LibraryModel.key(item)) { MossGlyph(.downCircle, size: 23).foregroundStyle(Theme.subtle) }
                    }
                    .opacity(away ? 0.5 : 1)
                    .padding(.horizontal, strip ? 10 : 12).padding(.vertical, 9).frame(minHeight: 60)
                    .background(strip ? Color(uiColor: .secondarySystemGroupedBackground) : Theme.botBubble, in: shape).cardRim(20).contentShape(shape)
                    .contentShape(.hoverEffect, shape).hoverEffect(.highlight)
                }
                .buttonStyle(.plain).contextMenu { more(item) }.accessibilityActions { more(item) }
                .accessibilityLabel((coming == nil ? "" : phoneText("Stop getting ")) + "\(item.name), \(line(item))").accessibilityIdentifier("library-" + item.name)
            }
        }
    }
    private func whose(_ item: LibraryItem) -> String { item.attached ? phoneText("Sent by you") : item.own ? phoneText("Yours") : item.of ?? item.on }
    /// "Juniper · PDF · 310 KB · 22 Nov"; what stands in its way in its place: how far it has come, where it lies, why it isn't here.
    private func line(_ item: LibraryItem) -> String {
        let key = LibraryModel.key(item)
        if model.away(item) || model.kept.coming[key] != nil || model.kept.refused[key] != nil { return model.line(item) }
        let day = Date(timeIntervalSince1970: Double(item.at) / 1000).formatted(.dateTime.day().month(.abbreviated))
        return [whose(item), FileSign.kind(item.name), strip ? nil : item.size.map(KeptFiles.words), day].compactMap { $0 }.joined(separator: " · ")
    }

    /// The picture itself, or the sign of the file's kind on its red ground.
    private struct Preview: View {
        let item: LibraryItem
        let client: any EngineClient
        let model: LibraryModel
        let sign: CGFloat
        /// On a film's picture the sign that it plays.
        var plays = false
        @State private var image: UIImage?
        var body: some View {
            ZStack {
                if GIFInput.matches(item.name) {
                    GIFFrames(id: item.id, pixels: plays ? 800 : 144, enabled: !model.away(item), needsPoster: image == nil, load: {
                        if let url = FetchedFiles.at(LibraryModel.key(item)) { return .file(url) }
                        guard Fetches.byItself(item.size, metered: await model.kept.metered()) else { return nil }
                        return await model.open(item).map(GIFInput.file)
                    }) { frame in picture(frame ?? image) }
                } else { picture(image) }
            }
            .task(id: item.id) { image = await LibraryPreviews.of(item, client: client) }
        }
        @ViewBuilder private func picture(_ current: UIImage?) -> some View {
            if let current { Image(uiImage: current).resizable().scaledToFill().overlay { if plays, item.kind == "video" { PlaySign(side: 36) } } }
            else { Theme.fileGround; MossGlyph(AttachmentSymbol.forName(item.name), size: sign).foregroundStyle(Theme.fileInk) }
        }
    }
}

/// A picture's small preview, or a still of a film: of the picture itself when it is on this device, else the one its environment makes. Each once while the app runs.
@MainActor enum LibraryPreviews {
    private static let kept = NSCache<NSString, UIImage>()
    /// The one that stands in the list already.
    static func had(_ item: LibraryItem) -> UIImage? { kept.object(forKey: item.id as NSString) }
    static func of(_ item: LibraryItem, client: any EngineClient) async -> UIImage? {
        guard item.kind == "picture" || item.kind == "video" else { return nil }
        if let image = had(item) { return image }
        guard let data = await bytes(item, client), let whole = UIImage(data: data), whole.size.width > 0, whole.size.height > 0 else { return nil }
        let by = min(1, 400 / min(whole.size.width, whole.size.height))
        guard let small = await whole.byPreparingThumbnail(ofSize: CGSize(width: whole.size.width * by, height: whole.size.height * by)) else { return nil }
        kept.setObject(small, forKey: item.id as NSString)
        return small
    }
    private static func bytes(_ item: LibraryItem, _ client: any EngineClient) async -> Data? {
        if item.kind == "picture", let here = FetchedFiles.at(LibraryModel.key(item)) { return try? Data(contentsOf: here, options: .mappedIfSafe) }
        return item.off ? nil : try? await client.libraryPreview(item.id)
    }
}
