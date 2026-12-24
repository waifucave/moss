import QuickLook
import SwiftUI

/// The Library: every file the person's bots and sessions sent, and what they sent, the newest first (`library.list`, `LibraryModel`). The latest
/// stand in a grid at the top, the older ones as rows in a card under it; at the foot the search and, beside it, what to show (a kind of file, one
/// bot's). On an iPhone and in the bar's tab a page, in a wide window's strip one of its pages.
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
    }
    /// So many stand in the grid, two rows of a phone's page.
    private static let latest = 6

    @State private var model: LibraryModel
    @State private var words = ""
    @State private var kind: Kind?
    @State private var from: String?
    @State private var names: [String] = []
    @State private var shown: URL?
    @State private var lost = false
    @FocusState private var typing: Bool

    init(client: any EngineClient, strip: Bool = false, onFile: ((LibraryItem) -> Void)? = nil) {
        self.client = client; self.strip = strip; self.onFile = onFile
        _model = State(initialValue: LibraryModel(client: client))
    }

    private var narrowed: Bool { !model.query.isEmpty || kind != nil || from != nil }
    private var found: [LibraryItem] { model.items.filter { (kind == nil || Kind.of($0) == kind) && (from == nil || $0.of == from) } }
    /// The bots that sent something, of what was read so far.
    private var bots: [String] { let of = Set(model.items.compactMap(\.of)); return names.filter(of.contains).sorted() }
    private var kinds: [Kind] { Kind.allCases.filter { k in model.items.contains { Kind.of($0) == k } } }

    var body: some View {
        // Pictures alone are all a grid; a search or a filter gives rows, so that names can be read.
        let found = self.found, tiles = kind == .pictures ? found : narrowed ? [] : Array(found.prefix(Self.latest)), rows = Array(found.dropFirst(tiles.count))
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                if kind != nil || from != nil { chips.padding(.bottom, 14) }
                if let said = model.errorText { Text(said).font(.footnote).foregroundStyle(Theme.subtle).padding(.leading, strip ? 4 : 18).padding(.bottom, 10) }
                if !tiles.isEmpty {
                    LazyVGrid(columns: strip ? Array(repeating: GridItem(.flexible(), spacing: 10, alignment: .top), count: 3) : [GridItem(.adaptive(minimum: 100, maximum: 170), spacing: 12, alignment: .top)],
                              alignment: .leading, spacing: 16) { ForEach(tiles) { tile($0) } }
                }
                if !rows.isEmpty {
                    if !tiles.isEmpty { Text("Earlier").font(.subheadline).foregroundStyle(Theme.subtle).padding(.leading, strip ? 4 : 18).padding(.top, 24).padding(.bottom, 8) }
                    card(rows)
                }
                if !model.loaded { ProgressView().frame(maxWidth: .infinity).padding(.top, 60) }
                else if found.isEmpty, !model.hasMore { EmptyLine(model.failed ? "Your environment can’t be reached right now." : narrowed ? "Nothing found." : "What your bots send you shows up here.").padding(.top, 40) }
                // What it is narrowed to may lie further back: the list is read on until something is there, and as its end comes into view.
                if model.hasMore { ProgressView().frame(maxWidth: .infinity).padding(.top, 20).id(model.items.count).onScrollVisibilityChange(threshold: 0.01) { if $0 { Task { await model.more() } } } }
                if let foot = model.foot, !model.items.isEmpty, !narrowed, !model.hasMore {
                    Text(foot).font(.footnote).foregroundStyle(Theme.subtle).padding(.leading, strip ? 4 : 18).padding(.top, 14).accessibilityIdentifier("library-space")
                }
            }
            .frame(maxWidth: strip ? .infinity : ReadingColumn.width).frame(maxWidth: .infinity)
            .padding(.leading, strip ? 0 : CardList<EmptyView>.margin).padding(.trailing, strip ? 8 : CardList<EmptyView>.margin).padding(.top, 10).padding(.bottom, 20)
            .animation(.smooth(duration: 0.25), value: narrowed)
        }
        #if DEBUG
        .launchScroll()
        #endif
        .scrollIndicators(.hidden).scrollDismissesKeyboard(.interactively)
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .background(strip ? Color.clear : Color.cardsPage)
        .safeAreaBar(edge: .bottom, spacing: 0) { if strip { bar.padding(.trailing, 8).padding(.bottom, 16) } else { PhoneBar { bar.padding(.horizontal, 22).padding(.vertical, 8).frame(maxWidth: ReadingColumn.width) } } }
        .quickLookPreview($shown)
        .modifier(AsksBeforeLarge(kept: model.kept))
        .alert("Couldn’t open it", isPresented: $lost) { Button("OK") {} } message: { Text("It may have been moved, or your environment can’t be reached.") }
        .alert(model.deleting.map { "Delete \($0.name)?" } ?? "", isPresented: Binding(get: { model.deleting != nil }, set: { if !$0 { model.deleting = nil } }), presenting: model.deleting) { item in
            Button("Delete", role: .destructive) { Task { await model.delete(item) } }
            Button("Keep it", role: .cancel) {}
        } message: { item in Text("It goes from the library on \(model.space?.on ?? item.on), for all your devices. Its messages can't open it any more.") }
        .task { names = ((try? await client.bots()) ?? []).map(\.name) }
        .task(id: words) {
            if model.loaded { try? await Task.sleep(for: .milliseconds(250)) }
            guard !Task.isCancelled else { return }
            model.query = words.trimmingCharacters(in: .whitespacesAndNewlines)
            await model.follow()
        }
        .refreshable { await model.load() }
    }

    // MARK: The foot

    private var bar: some View {
        GlassEffectContainer(spacing: 8) {
            HStack(spacing: 8) {
                HStack(spacing: 10) {
                    MossGlyph(.search, size: 22).foregroundStyle(Color.primary)
                    TextField("", text: $words, prompt: Text("Search files").foregroundStyle(Theme.subtle)).focused($typing).submitLabel(.search).autocorrectionDisabled()
                        .accessibilityIdentifier("library-search")
                    if !words.isEmpty {
                        Button { words = "" } label: { MossGlyph(.close, size: 18).foregroundStyle(Theme.subtle).frame(width: 30, height: 44).contentShape(.rect) }.buttonStyle(.plain).accessibilityLabel("Clear")
                    }
                }
                .padding(.leading, 14).padding(.trailing, 8).frame(height: 46).contentShape(.capsule).onTapGesture { typing = true }
                .glassEffect(.regular.interactive(), in: .capsule)
                Menu {
                    Picker("Kind", selection: $kind) {
                        Text("All kinds").tag(Kind?.none)
                        ForEach(kinds) { Text($0.rawValue).tag(Kind?.some($0)) }
                    }.pickerStyle(.inline)
                    Picker("Bot", selection: $from) {
                        Text("All bots").tag(String?.none)
                        ForEach(bots, id: \.self) { Text($0).tag(String?.some($0)) }
                    }.pickerStyle(.inline)
                } label: {
                    MossGlyph(.filterLines, size: 22).foregroundStyle(kind == nil && from == nil ? Color.primary : Color(uiColor: .systemBackground))
                        .frame(width: 46, height: 46).background(kind == nil && from == nil ? Color.clear : Theme.inverse, in: .circle).contentShape(.circle)
                }
                .menuOrder(.fixed).glassEffect(.regular.interactive(), in: .circle)
                .accessibilityLabel("Filter").accessibilityIdentifier("library-filter")
            }
        }
    }
    /// What it is narrowed to, each taken off by a press.
    private var chips: some View {
        HStack(spacing: 8) {
            if let kind { chip(kind.rawValue) { self.kind = nil } }
            if let from { chip(from) { self.from = nil } }
        }
    }
    private func chip(_ name: String, off: @escaping () -> Void) -> some View {
        Button(action: off) {
            HStack(spacing: 6) { Text(name).font(.subheadline); MossGlyph(.close, size: 14).foregroundStyle(Theme.subtle) }
                .padding(.leading, 14).padding(.trailing, 10).frame(height: 34).background(Theme.softButton, in: .capsule).contentShape(.capsule)
        }
        .buttonStyle(.plain).accessibilityLabel("\(name), remove")
    }

    // MARK: The files

    /// Pressed while it comes, it is stopped; one that lies only on an environment that is off can't be opened now.
    private func press(_ item: LibraryItem) {
        typing = false
        let key = LibraryModel.key(item)
        if model.kept.coming[key] != nil { return model.stop(item) }
        guard !model.away(item) else { return }
        if let onFile { return onFile(item) }
        Task {
            if let url = await model.open(item) { shown = url }
            // (Why it didn't come stands on it; stopped, it says nothing.)
            else if model.kept.refused[key] == nil, !model.stopped(item) { lost = true }
        }
    }
    private func more(_ item: LibraryItem) -> some View {
        Group { if !item.kept.isEmpty { Button("Delete", role: .destructive) { model.deleting = item } } }
    }

    private func tile(_ item: LibraryItem) -> some View {
        let away = model.away(item), coming = model.kept.coming[LibraryModel.key(item)]
        return Button { press(item) } label: {
            VStack(alignment: .leading, spacing: 2) {
                let shape = RoundedRectangle(cornerRadius: strip ? 16 : 20, style: .continuous)
                Color.clear.aspectRatio(1, contentMode: .fit)
                    .overlay { Preview(item: item, client: client, sign: strip ? 28 : 34) }
                    .overlay { if let coming { FetchRing(coming: coming).foregroundStyle(.white).frame(maxWidth: .infinity, maxHeight: .infinity).background(.black.opacity(0.35)).environment(\.colorScheme, .dark) } }
                    .clipShape(shape).cardRim(strip ? 16 : 20).padding(.bottom, 5)
                Text(verbatim: FileSign.short(item.name)).font(.footnote).foregroundStyle(Color.primary).lineLimit(1)
                Text(verbatim: away || coming != nil ? model.line(item) : whose(item)).font(.caption).foregroundStyle(Theme.subtle).lineLimit(1)
            }
            .opacity(away ? 0.5 : 1)
            .contentShape(.rect)
        }
        .buttonStyle(.plain).hoverEffect(.lift).contextMenu { more(item) }
        .accessibilityLabel((coming == nil ? "" : "Stop getting ") + "\(item.name), \(model.line(item))").accessibilityIdentifier("library-" + item.name)
    }

    private func card(_ rows: [LibraryItem]) -> some View {
        let shape = RoundedRectangle(cornerRadius: 24, style: .continuous)
        return LazyVStack(spacing: 0) {
            ForEach(rows) { item in
                let away = model.away(item), coming = model.kept.coming[LibraryModel.key(item)]
                Button { press(item) } label: {
                    HStack(spacing: 12) {
                        Color.clear.frame(width: 40, height: 40).overlay { Preview(item: item, client: client, sign: 22) }
                            .clipShape(.rect(cornerRadius: 11, style: .continuous))
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: FileSign.short(item.name)).font(strip ? .subheadline : .body).fadesWhenLong(wrapLines: 1)
                            Text(verbatim: line(item)).font(.footnote).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true)
                        }
                        Spacer(minLength: 0)
                        if let coming { FetchRing(coming: coming) }
                    }
                    .opacity(away ? 0.5 : 1)
                    .padding(.horizontal, 14).padding(.vertical, 9).frame(minHeight: 60).contentShape(.rect).hoverEffect(.highlight)
                }
                .buttonStyle(.plain).contextMenu { more(item) }
                .accessibilityLabel((coming == nil ? "" : "Stop getting ") + "\(item.name), \(line(item))").accessibilityIdentifier("library-" + item.name)
                if item.id != rows.last?.id { BubbleRim.colour.frame(height: 0.5).padding(.leading, 66) }
            }
        }
        .background(strip ? Color(uiColor: .secondarySystemGroupedBackground) : Theme.botBubble, in: shape).clipShape(shape).cardRim(24)
    }
    private func whose(_ item: LibraryItem) -> String { item.attached ? "Sent by you" : item.own ? "Yours" : item.of ?? item.on }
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
        let sign: CGFloat
        @State private var image: UIImage?
        var body: some View {
            ZStack {
                if let image { Image(uiImage: image).resizable().scaledToFill() }
                else { Theme.fileGround; MossGlyph(AttachmentSymbol.forName(item.name), size: sign).foregroundStyle(Theme.fileInk) }
            }
            .task(id: item.id) { image = await LibraryPreviews.of(item, client: client) }
        }
    }
}

/// A picture's small preview, drawn from the picture itself (the engine gives a phone no ready-made one): of one that is here already, or that isn't
/// large, each once while the app runs.
@MainActor enum LibraryPreviews {
    /// A larger one shows its sign until it was opened.
    static let most: Int64 = 3_000_000
    private static let had = NSCache<NSString, UIImage>()
    static func of(_ item: LibraryItem, client: any EngineClient) async -> UIImage? {
        guard item.kind == "picture" else { return nil }
        if let image = had.object(forKey: item.id as NSString) { return image }
        guard let data = await bytes(item, client), let whole = UIImage(data: data), whole.size.width > 0, whole.size.height > 0 else { return nil }
        let by = min(1, 400 / min(whole.size.width, whole.size.height))
        guard let small = await whole.byPreparingThumbnail(ofSize: CGSize(width: whole.size.width * by, height: whole.size.height * by)) else { return nil }
        had.setObject(small, forKey: item.id as NSString)
        return small
    }
    private static func bytes(_ item: LibraryItem, _ client: any EngineClient) async -> Data? {
        if let here = FetchedFiles.at(LibraryModel.key(item)) { return try? Data(contentsOf: here) }
        guard !item.off, let size = item.size, size <= most else { return nil }
        var data = Data(), at: Int64 = 0
        while true {
            guard !Task.isCancelled, let piece = try? await client.filePiece(.library(id: item.id), offset: at), piece.size <= most else { return nil }
            data += piece.bytes
            guard let next = piece.next else { return data }
            guard next > at else { return nil }
            at = next
        }
    }
}
