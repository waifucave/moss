import Observation
import QuickLook
import SwiftUI

/// The library's list as the phone shows it, and what is done with a file of it.
@MainActor @Observable
final class LibraryModel {
    @ObservationIgnored private let client: any EngineClient
    let kept: KeptFiles
    var query = ""
    var scope: LibraryScope
    struct Request: Equatable { let query: String; let scope: LibraryScope }
    var request: Request { Request(query: query, scope: scope) }
    private(set) var computers: Set<String> = []
    private(set) var items: [LibraryItem] = []
    private(set) var space: LibrarySpace?
    private(set) var loaded = false
    private(set) var failed = false
    private(set) var errorText: String?
    /// The one the person is asked about before it is deleted.
    var deleting: LibraryItem?
    private var next: String?
    /// The list goes on further back.
    var hasMore: Bool { next != nil }
    @ObservationIgnored private var paging = false
    init(client: any EngineClient, session: String? = nil) {
        self.client = client; kept = KeptFiles(client: client)
        scope = LibraryScope(session: session)
    }
    func canCreate() async -> Bool { (try? await client.phoneControls())?.features.contains("libraryCreate") == true }
    func create(_ name: String, format: String) async throws -> CreatedFile {
        let result = try await client.createFile(name: name, format: format)
        query = ""
        scope = LibraryScope()
        await load()
        return result
    }

    /// How soon it asks again: while the environment is still looking, and otherwise for what is made while the page is open.
    @ObservationIgnored var again: (asking: Duration, open: Duration) = (.seconds(1), .seconds(10))
    /// What the list shown was asked for.
    @ObservationIgnored private var of: Request?
    /// Deleted here: out of the list at once, also while the environment's still has it.
    @ObservationIgnored private var gone: Set<String> = []
    private static let page = 60

    /// Reads the list, and again as long as the page is open.
    func follow() async {
        while !Task.isCancelled {
            let asking = await load()
            guard (try? await Task.sleep(for: asking ? again.asking : again.open)) != nil else { return }
        }
    }
    /// Whether the environment is still looking.
    @discardableResult
    func load() async -> Bool {
        let asked = request
        do {
            let page = try await client.library(asked.query, cursor: nil, scope: asked.scope)
            guard asked == request, !Task.isCancelled else { return false }
            computers.formUnion(page.items.map(\.on))
            let first = page.items.filter { !gone.contains($0.id) }
            if of != asked || items.count <= Self.page { items = first; next = page.next } else {
                // What was scrolled to stays under them, after the last one both know.
                let known = Dictionary(items.enumerated().map { ($1.id, $0) }, uniquingKeysWith: { a, _ in a }), new = Set(first.map(\.id))
                items = first + items.dropFirst(first.last { known[$0.id] != nil }.map { known[$0.id]! + 1 } ?? Self.page).filter { !new.contains($0.id) }
            }
            of = asked; failed = false; loaded = !(items.isEmpty && page.asking)
            if let said = try? await client.librarySpace(), said != space { space = said }
            let unknown = items.compactMap(\.kept.first).filter { kept.states[$0] == nil }
            if !unknown.isEmpty { await kept.ask(unknown) }
            return page.asking
        } catch {
            guard asked == request, !Task.isCancelled else { return false }
            if of != asked { items = []; next = nil; of = asked }
            failed = true; loaded = true
            return false
        }
    }
    /// The last one shown came into view.
    func more(after item: LibraryItem) async { if item.id == items.last?.id { await more() } }
    func more() async {
        guard let from = next, !paging, of == request else { return }
        paging = true
        defer { paging = false }
        let asked = request
        guard let page = try? await client.library(asked.query, cursor: from, scope: asked.scope),
              asked == request, next == from, !Task.isCancelled else { return }
        computers.formUnion(page.items.map(\.on))
        let have = gone.union(items.map(\.id)), new = page.items.filter { !have.contains($0.id) }
        items += new; next = page.next
        await kept.ask(new.compactMap(\.kept.first))
    }
    /// The person stopped it (`KeptFiles.stop`): nothing went wrong.
    @ObservationIgnored private var halted: Set<String> = []
    func stopped(_ item: LibraryItem) -> Bool { halted.remove(Self.key(item)) != nil }
    func stop(_ item: LibraryItem) { halted.insert(Self.key(item)); kept.stop(Self.key(item)) }
    func open(_ item: LibraryItem) async -> URL? { await kept.fetch(Self.key(item), kept: !item.kept.isEmpty, name: item.name, at: .library(id: item.id)) }
    /// What it is told by, as on a message's card: the library's id for one it keeps.
    static func key(_ item: LibraryItem) -> String { item.kept.first ?? item.id }
    func delete(_ item: LibraryItem) async {
        errorText = nil
        do {
            try await client.removeFromLibrary(item.kept)
            for id in item.kept { kept.stop(id); FetchedFiles.drop(id) }
            gone.insert(item.id)
            items.removeAll { $0.id == item.id }
            if let said = try? await client.librarySpace() { space = said }
        } catch { errorText = "It wasn't deleted. Try again." }
    }

    /// It can't be had now: only on an environment that is off, and not on this phone.
    func away(_ item: LibraryItem) -> Bool { item.off && item.kept.first.map(kept.here.contains) != true }
    /// The line under its name.
    func line(_ item: LibraryItem) -> String {
        let key = Self.key(item)
        if kept.coming[key] != nil || kept.refused[key] != nil, let said = kept.line(key, kept: !item.kept.isEmpty, size: item.size) { return said }
        // The main environment's name stands once, under the list.
        let main = space.map { $0.on.lowercased() == item.on.lowercased() } == true
        let place = item.kept.first.map(kept.here.contains) == true ? "On this phone" : item.off ? "On \(item.on), which is off" : main ? nil : "On \(item.on)"
        return [item.attached ? "Sent by you" : item.own ? "Yours" : item.of, place, item.size.map(KeptFiles.words)].compactMap { $0 }.joined(separator: " · ")
    }
    var foot: String? {
        space.map { s in
            "\(KeptFiles.words(s.bytes)) kept on \(s.on)." + (s.waiting == 0 ? "" : s.waiting == 1 ? " 1 file is still being copied there." : " \(s.waiting) files are still being copied there.")
        }
    }
    static func icon(_ kind: String) -> MossIcon {
        switch kind {
        case "page": .globe
        case "sheet": .table
        case "slides": .slides
        case "picture": .image
        case "video": .video
        case "sound": .music
        default: .file
        }
    }
}

/// Every file of the person's: what the bots and agents made and what was sent, wherever it lies. A press gets one and opens it; one the library keeps can be deleted.
struct LibraryScreen: View {
    @State private var model: LibraryModel
    @State private var open: URL?
    @State private var creates = false
    @State private var newFile = false
    @State private var made: CreatedFile?
    @State private var grid = false
    @Environment(\.dynamicTypeSize) private var size
    private let sessions: [SessionRow]
    private let select: ((SessionRow) -> Void)?
    init(client: any EngineClient, session: String? = nil, sessions: [SessionRow] = [], search: String = "", computer: String? = nil, select: ((SessionRow) -> Void)? = nil) {
        let value = LibraryModel(client: client, session: session)
        value.query = search
        value.scope.computer = computer
        _model = State(initialValue: value)
        self.sessions = sessions; self.select = select
    }

    var body: some View {
        PhoneList {
            if let e = model.errorText { Text(e).font(.footnote).foregroundStyle(Theme.subtle) }
            if grid && !size.isAccessibilitySize {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 135), spacing: 14)], spacing: 18) {
                    ForEach(model.items) { item in
                        row(item, tile: true).contextMenu { actions(item) }
                    }
                }
            } else {
                ForEach(model.items) { item in
                    row(item, tile: false)
                        .swipeActions(allowsFullSwipe: false) { actions(item) }
                        .contextMenu { actions(item) }
                }
            }
            if model.hasMore {
                Button("Show more files") { Task { await model.more() } }
                    .task(id: model.items.last?.id) { if !grid { await model.more() } }
            }
            if let foot = model.foot, !model.items.isEmpty { Text(foot).font(.footnote).foregroundStyle(Theme.subtle).accessibilityIdentifier("library-space") }
        }
        .overlay {
            if !model.loaded { DaybreakConnecting(loading: "Opening the library", retry: { await model.load() }) }
            else if model.items.isEmpty {
                if model.failed { ContentUnavailableView { Label("The library can't be read now", moss: .library, size: 48) } actions: { Button("Try again") { Task { await model.load() } } } }
                else if !model.query.isEmpty { ContentUnavailableView.search(text: model.query) }
                else if model.scope != LibraryScope(session: model.scope.session) {
                    ContentUnavailableView { Label("No matching files", moss: .filter, size: 44) } actions: {
                        Button("Clear filters") { model.scope = LibraryScope(session: model.scope.session) }
                    }
                }
                else if model.scope.session != nil { Text("No files for this session") }
                else { ContentUnavailableView { Label("What your bots and agents make shows here", moss: .library, size: 48) }.allowsHitTesting(false) }
            }
        }
        #if DEBUG
        .launchScroll()
        #endif
        .safeAreaBar(edge: .top) { LibrarySearch(text: $model.query) }
        .fadesUnderTabs()
        .task(id: model.request) {
            if model.loaded { try? await Task.sleep(for: .milliseconds(250)) }
            guard !Task.isCancelled else { return }
            await model.follow()
        }
        .refreshable { await model.load() }
        .navigationTitle(model.scope.session == nil ? "All files" : "Session files").navigationBarTitleDisplayMode(.inline)
        .task { if model.scope.session == nil { creates = await model.canCreate() } }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                LibraryChoices(model: model, grid: $grid, places: Set(sessions.map(\.computer)).union(model.computers))
            }
            if creates {
                ToolbarItem(placement: .primaryAction) {
                    Button("New file", moss: .plus) { newFile = true }.accessibilityIdentifier("library-new-file")
                }
            }
        }
        .sheet(isPresented: $newFile, onDismiss: {
            guard let file = made else { return }
            made = nil
            Task { open = await model.kept.fetch(file.id, kept: false, name: file.name, at: .library(id: file.id)) }
        }) {
            NewLibraryDocument(model: model) { made = $0; newFile = false }
        }
        .modifier(MadeFilePreview(file: $open))
        .modifier(AsksBeforeLarge(kept: model.kept))
        .alert(model.deleting.map { "Delete \($0.name)?" } ?? "", isPresented: Binding(get: { model.deleting != nil }, set: { if !$0 { model.deleting = nil } }), presenting: model.deleting) { item in
            Button("Delete", role: .destructive) { Task { await model.delete(item) } }
            Button("Keep it", role: .cancel) {}
        } message: { item in Text("It goes from the library on \(model.space?.on ?? item.on), for all your devices. Its messages can't open it any more.") }
    }

    @ViewBuilder private func actions(_ item: LibraryItem) -> some View {
        if let source = item.session, let select, let row = sessions.first(where: { $0.id == source && $0.archived != true && $0.isListed }) {
            Button("Open session", menu: .chat) { select(row) }
        }
        if !item.kept.isEmpty { Button("Delete", role: .destructive) { model.deleting = item } }
    }

    private func row(_ item: LibraryItem, tile: Bool) -> some View {
        let away = model.away(item), key = LibraryModel.key(item), coming = model.kept.coming[key]
        return Button {
            if coming != nil { model.kept.stop(key) } else if !away { Task { open = await model.open(item) } }
        } label: {
            let layout = tile ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: 12))
            layout {
                if tile {
                    MossGlyph(LibraryModel.icon(item.kind), size: 32)
                        .frame(maxWidth: .infinity, minHeight: 85)
                        .background(.secondary.opacity(0.08), in: .rect(cornerRadius: 16))
                } else { MossGlyph(LibraryModel.icon(item.kind), size: 22).foregroundStyle(.secondary) }
                VStack(alignment: .leading, spacing: 2) {
                    Text(item.name).font(.subheadline).fadesWhenLong(wrapLines: 2)
                    Text(model.line(item)).font(.footnote).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true)
                }
                if !tile { Spacer(minLength: 8) }
                if let coming { FetchRing(coming: coming) }
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain).accessibilityActions { actions(item) }
        .accessibilityLabel((coming == nil ? "" : "Stop getting ") + "\(item.name), \(model.line(item))").accessibilityRemoveTraits(away ? .isButton : [])
        .accessibilityIdentifier("library-" + item.name)
    }
}

private struct LibraryChoices: View {
    @Bindable var model: LibraryModel
    @Binding var grid: Bool
    let places: Set<String>
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        Menu {
            if !size.isAccessibilitySize {
                Picker("View", selection: $grid) {
                    Label("List", moss: .list).tag(false)
                    Label("Grid", moss: .grid).tag(true)
                }.pickerStyle(.inline)
            }
            Picker("Sort", selection: $model.scope.sort) {
                Text("Newest first").tag(String?.none)
                Text("Oldest first").tag(String?.some("oldest"))
                Text("Name").tag(String?.some("name"))
            }
            Picker("File type", selection: $model.scope.kind) {
                Text("All types").tag(String?.none)
                ForEach(["page", "document", "sheet", "slides", "picture", "video", "sound", "file"], id: \.self) { value in
                    Label(value == "file" ? "Other files" : value.capitalized, moss: LibraryModel.icon(value)).tag(String?.some(value))
                }
            }
            if model.scope.session == nil {
                Picker("Source", selection: $model.scope.origin) {
                    Text("All sources").tag(String?.none)
                    Text("My files").tag(String?.some("own"))
                    Text("Sessions").tag(String?.some("sessions"))
                }
            }
            if places.count > 1 {
                Picker("Environment", selection: $model.scope.computer) {
                    Text("All environments").tag(String?.none)
                    ForEach(places.sorted(), id: \.self) { on in Text(verbatim: Sealed.visible(on)).tag(String?.some(on)) }
                }
            }
            if model.scope != LibraryScope(session: model.scope.session) {
                Button("Clear filters") { model.scope = LibraryScope(session: model.scope.session) }
            }
        } label: { MossGlyph(.filterLines, size: 22).frame(minWidth: 44, minHeight: 44) }
        .accessibilityLabel("View, sort and filter files")
    }
}

/// The field over the list: as tall as its text and a little around it, at every text size (the system's own grows to several rows).
private struct LibrarySearch: View {
    @Binding var text: String
    @FocusState private var typing: Bool
    var body: some View {
        HStack(spacing: 10) {
            MossGlyph(.search, size: 20)
            TextField("Search", text: $text).focused($typing).submitLabel(.search).autocorrectionDisabled().accessibilityIdentifier("library-search")
            if !text.isEmpty {
                Button { text = "" } label: { MossGlyph(.close, size: 18).foregroundStyle(.secondary).contentShape(.rect) }
                    .buttonStyle(.plain).accessibilityLabel("Clear")
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 11)
        .contentShape(Capsule()).onTapGesture { typing = true }
        .glassEffect(.regular.interactive(), in: Capsule())
        .padding(.horizontal, 16).padding(.bottom, 8)
    }
}

/// How far a file is that is on its way, with the mark that stops it.
struct FetchRing: View {
    let coming: Fetches.Coming
    private var part: Double { coming.size.map { $0 == 0 ? 1 : Double(coming.got) / Double($0) } ?? 0 }
    var body: some View {
        ZStack {
            Circle().stroke(Color.primary.opacity(0.15), lineWidth: 2)
            Circle().trim(from: 0, to: max(0.03, part)).stroke(Color.primary, style: StrokeStyle(lineWidth: 2, lineCap: .round)).rotationEffect(.degrees(-90))
            RoundedRectangle(cornerRadius: 1.5).fill(Color.primary).frame(width: 8, height: 8)
        }
        .frame(width: 23, height: 23).accessibilityHidden(true)
    }
}

/// Before a very large file comes over mobile data, the person is asked once.
struct AsksBeforeLarge: ViewModifier {
    let kept: KeptFiles
    func body(content: Content) -> some View {
        content.alert("Get it on mobile data?", isPresented: Binding(get: { kept.asks != nil }, set: { _ in }), presenting: kept.asks) { _ in
            Button("Get it") { kept.decide(true) }
            Button("Not now", role: .cancel) { kept.decide(false) }
        } message: { Text("\($0.name) is \(KeptFiles.words($0.size)).") }
    }
}
