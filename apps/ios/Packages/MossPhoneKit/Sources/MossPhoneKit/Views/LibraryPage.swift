import QuickLook
import SwiftUI

/// The Library: every file that was sent, by any bot, the newest first. The latest stand in a grid at the top, the older ones as
/// blocks under it; at the foot the search and, beside it, what to show (a kind of file, one bot's). On an iPhone and in the bar's tab a page,
/// in a wide window's strip one of its pages.
struct LibraryPage: View {
    let client: any EngineClient
    /// In the strip: its own ground, narrower, and a file opens there.
    var strip = false
    var onFile: ((BotSideStrip.File) -> Void)?

    enum Kind: String, CaseIterable, Identifiable {
        case pictures = "Pictures", documents = "Documents", tables = "Tables", other = "Other"
        var id: String { rawValue }
        static func of(_ file: ChatReplyFile) -> Kind {
            if file.picture { return .pictures }
            switch (file.name as NSString).pathExtension.lowercased() {
            case "jpg", "jpeg", "png", "gif", "heic", "webp", "svg": return .pictures
            case "pdf", "doc", "docx", "pages", "md", "txt", "rtf", "html", "ppt", "pptx", "key": return .documents
            case "csv", "xls", "xlsx", "numbers", "tsv": return .tables
            default: return .other
            }
        }
    }
    private struct Item: Identifiable {
        let bot: Bot, file: ChatReplyFile, message: ChatMessage
        var id: String { "\(bot.id)/\(message.id)#\(file.n)" }
        var kind: Kind { Kind.of(file) }
    }
    /// So many stand beside each other in the grid; it has two full rows of the latest.
    @State private var columns = 3
    private var gap: CGFloat { strip ? 10 : 12 }
    /// How many pages of each conversation are read for it.
    private static let pages = 6

    @State private var items: [Item]?
    @State private var failed = false
    @State private var words = ""
    @State private var kind: Kind?
    @State private var from: String?
    @State private var shown: URL?
    @State private var fetching: String?
    @State private var lost = false
    @FocusState private var typing: Bool

    private var looked: String { words.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var narrowed: Bool { !looked.isEmpty || kind != nil || from != nil }
    private var found: [Item] {
        (items ?? []).filter { i in
            (kind == nil || i.kind == kind) && (from == nil || i.bot.id == from)
                && (looked.isEmpty || i.file.name.localizedStandardContains(looked) || i.bot.name.localizedStandardContains(looked))
        }
    }
    private var bots: [Bot] { var seen = Set<String>(); return (items ?? []).map(\.bot).filter { seen.insert($0.id).inserted }.sorted { $0.name < $1.name } }
    private var kinds: [Kind] { Kind.allCases.filter { k in (items ?? []).contains { $0.kind == k } } }

    var body: some View {
        // Pictures alone are all a grid; a search or a filter gives rows, so that names can be read.
        let found = self.found, tiles = kind == .pictures ? found : narrowed ? [] : Array(found.prefix(2 * columns)), rows = Array(found.dropFirst(tiles.count))
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                if kind != nil || from != nil { chips.padding(.bottom, 14) }
                if !tiles.isEmpty {
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: gap, alignment: .top), count: columns),
                              alignment: .leading, spacing: 16) { ForEach(tiles) { tile($0) } }
                }
                if !rows.isEmpty {
                    if !tiles.isEmpty { Text("Earlier").font(.subheadline).foregroundStyle(Theme.subtle).padding(.leading, strip ? 4 : 18).padding(.top, 24).padding(.bottom, 8) }
                    blocks(rows)
                }
                if items == nil, !failed { ProgressView().frame(maxWidth: .infinity).padding(.top, 60) }
                else if found.isEmpty { EmptyLine(failed ? "Your computer can’t be reached right now." : narrowed ? "Nothing found." : "What your bots send you shows up here.").padding(.top, 40) }
            }
            .frame(maxWidth: strip ? .infinity : ReadingColumn.width)
            .onGeometryChange(for: Int.self, of: { max(3, Int(($0.size.width + 12) / 126)) }) { columns = $0 }
            .frame(maxWidth: .infinity)
            .padding(.leading, strip ? 0 : CardList<EmptyView>.margin).padding(.trailing, strip ? 8 : CardList<EmptyView>.margin).padding(.top, 10).padding(.bottom, 20)
            .animation(.smooth(duration: 0.25), value: narrowed)
        }
        .scrollIndicators(.hidden).scrollDismissesKeyboard(.interactively)
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .background(strip ? Color.clear : Color.cardsPage)
        .safeAreaBar(edge: .bottom, spacing: 0) { if strip { bar.padding(.trailing, 8).padding(.bottom, 16) } else { PhoneBar { bar.padding(.horizontal, 22).padding(.vertical, 8).frame(maxWidth: ReadingColumn.width) } } }
        .quickLookPreview($shown)
        .alert("Couldn’t open it", isPresented: $lost) { Button("OK") {} } message: { Text("It may have been moved, or your computer can’t be reached.") }
        .task { await read() }
    }

    // MARK: The foot

    private var bar: some View {
        GlassEffectContainer(spacing: 8) {
            HStack(spacing: 8) {
                PageSearch(words: $words, prompt: "Search files", id: "library-search", typing: $typing)
                Menu {
                    Picker("Kind", selection: $kind) {
                        Text("All kinds").tag(Kind?.none)
                        ForEach(kinds) { Text($0.rawValue).tag(Kind?.some($0)) }
                    }.pickerStyle(.inline)
                    Picker("Bot", selection: $from) {
                        Text("All bots").tag(String?.none)
                        ForEach(bots) { Text($0.name).tag(String?.some($0.id)) }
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
            if let from, let bot = bots.first(where: { $0.id == from }) { chip(bot.name) { self.from = nil } }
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

    private func tile(_ item: Item) -> some View {
        Button { open(item) } label: {
            VStack(alignment: .leading, spacing: 2) {
                let shape = RoundedRectangle(cornerRadius: strip ? 16 : 20, style: .continuous)
                Color.clear.aspectRatio(1, contentMode: .fit)
                    .overlay { Preview(item: item.file, sign: strip ? 28 : 34) }
                    .overlay { if fetching == item.id { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity).background(.black.opacity(0.25)) } }
                    .clipShape(shape).cardRim(strip ? 16 : 20).padding(.bottom, 5)
                Text(verbatim: FileSign.short(item.file.name)).font(.footnote).foregroundStyle(Color.primary).lineLimit(1)
                Text(verbatim: item.bot.name).font(.caption).foregroundStyle(Theme.subtle).lineLimit(1)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain).hoverEffect(.lift)
        .accessibilityLabel("\(item.file.name), from \(item.bot.name)").accessibilityIdentifier("library-file")
    }

    /// The older ones, each a block of its own: two beside each other, one on a phone's page and in the narrow strip.
    private func blocks(_ rows: [Item]) -> some View {
        let shape = RoundedRectangle(cornerRadius: 20, style: .continuous), many = columns > 3 ? 2 : 1
        return LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: gap), count: many), spacing: strip ? 8 : 10) {
            ForEach(rows) { item in
                Button { open(item) } label: {
                    HStack(spacing: strip ? 10 : 12) {
                        Color.clear.frame(width: 40, height: 40).overlay { Preview(item: item.file, sign: 22) }
                            .clipShape(.rect(cornerRadius: 11, style: .continuous))
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: FileSign.short(item.file.name)).font(strip ? .subheadline : .body).fadesWhenLong(wrapLines: 1)
                            Text(verbatim: line(item)).font(.footnote).foregroundStyle(Theme.subtle).lineLimit(1)
                        }
                        Spacer(minLength: 0)
                        if fetching == item.id { ProgressView() }
                    }
                    .padding(.horizontal, strip ? 10 : 12).padding(.vertical, 9).frame(minHeight: 60)
                    .background(strip ? Color(uiColor: .secondarySystemGroupedBackground) : Theme.botBubble, in: shape).cardRim(20).contentShape(shape)
                    .contentShape(.hoverEffect, shape).hoverEffect(.highlight)
                }
                .buttonStyle(.plain).accessibilityIdentifier("library-file")
            }
        }
    }
    private func line(_ item: Item) -> String {
        let day = Date(timeIntervalSince1970: Double(item.message.at) / 1000).formatted(.dateTime.day().month(.abbreviated))
        return [item.bot.name, FileSign.kind(item.file.name), strip ? nil : item.file.size.map { $0.formatted(.byteCount(style: .file)) }, day].compactMap { $0 }.joined(separator: " · ")
    }

    /// The picture itself, or the sign of the file's kind on its red ground.
    private struct Preview: View {
        let item: ChatReplyFile
        let sign: CGFloat
        @State private var image: UIImage?
        var body: some View {
            ZStack {
                if let image { Image(uiImage: image).resizable().scaledToFill() }
                else { Theme.fileGround; MossGlyph(AttachmentSymbol.forName(item.name), size: sign).foregroundStyle(Theme.fileInk) }
            }
            .task(id: item.name) { if let data = item.preview.flatMap({ Data(base64Encoded: $0) }) { image = UIImage(data: data) } }
        }
    }

    // MARK: Reading

    private func open(_ item: Item) {
        typing = false
        if let onFile { return onFile(BotSideStrip.File(file: item.file, message: item.message, bot: item.bot)) }
        guard fetching == nil else { return }
        fetching = item.id
        Task {
            defer { fetching = nil }
            if let url = await ConversationModel.fetch(item.file, in: item.message, session: item.bot.mainSession, client: client) { shown = url } else { lost = true }
        }
    }

    private func read() async {
        guard let bots = try? await client.bots() else { failed = items == nil; return }
        let client = self.client
        var all: [Item] = []
        // The newest page of every bot first, then further back.
        var pages = bots.map { ($0, Int64?.none) }
        for _ in 0..<Self.pages where !pages.isEmpty {
            var next: [(Bot, Int64?)] = []
            for (bot, before) in pages {
                guard !Task.isCancelled else { return }
                guard let page = try? await client.searchPage(bot: bot.id, cursor: before) else { continue }
                all += page.messages.flatMap { m in m.files.map { Item(bot: bot, file: $0, message: m) } }
                if let at = page.next, at < (before ?? .max) { next.append((bot, at)) }
            }
            all.sort { $0.message.at > $1.message.at }
            items = all; failed = false
            pages = next
        }
    }
}

/// The search at a page's foot, in glass: what is typed narrows the page.
struct PageSearch: View {
    @Binding var words: String
    let prompt: String, id: String
    @FocusState.Binding var typing: Bool
    var body: some View {
        HStack(spacing: 10) {
            MossGlyph(.search, size: 22).foregroundStyle(Color.primary)
            TextField("", text: $words, prompt: Text(prompt).foregroundStyle(Theme.subtle)).focused($typing).submitLabel(.search).autocorrectionDisabled()
                .accessibilityIdentifier(id)
            if !words.isEmpty {
                Button { words = "" } label: { MossGlyph(.close, size: 18).foregroundStyle(Theme.subtle).frame(width: 30, height: 44).contentShape(.rect) }.buttonStyle(.plain).accessibilityLabel("Clear")
            }
        }
        .padding(.leading, 14).padding(.trailing, 8).frame(height: 46).contentShape(.capsule).onTapGesture { typing = true }
        .glassEffect(.regular.interactive(), in: .capsule)
    }
}
