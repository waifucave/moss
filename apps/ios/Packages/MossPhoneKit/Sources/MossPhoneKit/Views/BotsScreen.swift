import SwiftUI

extension View {
    /// A list row with no background, no separator and the screen's 20 pt side margins.
    func listRow(top: CGFloat = 0, bottom: CGFloat = 0) -> some View {
        self.listRowInsets(EdgeInsets(top: top, leading: 20, bottom: bottom, trailing: 20))
            .listRowSeparator(.hidden)
            .listRowBackground(Color.clear)
    }
}

/// The search over every bot: its tabs stand in the top row beside Done, the field under them (on an iPhone at the foot, over the keyboard), all on one ground. "All" finds bots by
/// name and what was said; the others list what the conversations hold, newest first, and the words typed narrow it.
struct BotSearch: View {
    let rows: [BotRow]
    let client: any EngineClient
    /// Over a wide page: its top stays, and it grows downwards with what is found.
    var floats = false
    let pick: (Bot, String?) -> Void
    /// As tall as what is found; nil until the list has been measured.
    @State private var tall: CGFloat?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var query = ""
    @State private var searching = true
    @State private var kind = Kind.all
    /// A pressed tab takes the keyboard from the field for a moment, as Escape does for good.
    @State private var tabPressed: ContinuousClock.Instant?
    @State private var said: [Hit] = []
    /// The conversations are read once, when something first needs them.
    @State private var reads = false
    @State private var running = false
    @State private var failed = false

    private static let phone = UIDevice.current.userInterfaceIdiom == .phone

    enum Kind: String, CaseIterable {
        case all = "All", messages = "Chats", images = "Images", files = "Files", links = "Links"
        var prompt: String {
            switch self {
            case .all: phoneText("Search bots and what was said")
            case .messages: phoneText("Search what was said")
            case .images: phoneText("Search images")
            case .files: phoneText("Search files")
            case .links: phoneText("Search links")
            }
        }
    }

    struct Hit: Identifiable {
        let bot: Bot
        let message: ChatMessage
        /// Its words on one line, without Markdown's signs.
        let words: String
        /// The same as the search compares them.
        let plain: String
        let links: [URL]
        var id: String { bot.id + "/" + message.id }
    }
    /// One picture, file or link of a message.
    private struct Piece: Identifiable {
        let id: String
        let hit: Hit
        let name: String
        var detail: String?
        var preview: String?
        var url: URL?
    }

    @State private var leaving = false
    private func leave() {
        guard floats else { return dismiss() }
        leaving = true
        Task { try? await Task.sleep(for: .milliseconds(160)); dismiss() }
    }

    private var words: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var wanted: [String] { SearchWords.typed(query) }
    private var bots: [BotRow] { let wanted = self.wanted; return kind == .all ? rows.filter { SearchWords.fits($0.bot.name, wanted) } : [] }
    private var messages: [Hit] {
        guard kind == .messages || (kind == .all && !words.isEmpty) else { return [] }
        let wanted = self.wanted
        return said.filter { !$0.words.isEmpty && SearchWords.fits(plain: $0.plain, wanted) }
    }
    private var pieces: [Piece] {
        let wanted = self.wanted
        switch kind {
        case .all, .messages: return []
        case .images, .files:
            return said.flatMap { hit -> [Piece] in
                var all = hit.message.files.filter { $0.picture == (kind == .images) }.map { f in
                    Piece(id: "\(hit.id)/\(f.n)", hit: hit, name: f.name, detail: f.size.map { $0.formatted(.byteCount(style: .file)) }, preview: f.preview)
                }
                if kind == .files, let f = hit.message.file { all.append(Piece(id: hit.id + "/file", hit: hit, name: f.name, detail: f.detail)) }
                return all
            }.filter { SearchWords.fits($0.name + " " + $0.hit.bot.name, wanted) }
        case .links:
            return said.flatMap { hit in
                hit.links.enumerated().map { i, url in Piece(id: "\(hit.id)/\(i)", hit: hit, name: url.host() ?? url.absoluteString, url: url) }
            }.filter { SearchWords.fits(($0.url?.absoluteString ?? "") + " " + $0.hit.bot.name, wanted) }
        }
    }

    var body: some View {
        let bots = self.bots, messages = self.messages, pieces = self.pieces, wanted = self.wanted
        // With keys attached the first thing found is what Return opens.
        let top: String? = !AttachedKeyboard.shared.here || words.isEmpty || kind == .images ? nil : bots.first?.id ?? messages.first?.id ?? pieces.first?.id
        // No line over the first thing found on an iPhone, right under the tabs.
        let first = Self.phone ? bots.first?.id ?? messages.first?.id ?? pieces.first?.id : nil
        NavigationStack {
            List {
                ForEach(bots) { row in
                    Button { pick(row.bot, nil) } label: {
                        HStack {
                            BotFaceView(name: row.bot.name, face: row.bot.face, mood: (row.bot.state ?? .idle).faceMood, size: 32)
                            Text(row.bot.name).fadesWhenLong(wrapLines: 1)
                            if top == row.id { Spacer(minLength: 8); ReturnSign() }
                        }.frame(minHeight: 44)
                    }
                    .listRowBackground(ChosenGround(on: top == row.id))
                    .listRowSeparator(first == row.id ? .hidden : .automatic, edges: .top)
                }
                ForEach(messages) { hit in
                    Button { pick(hit.bot, hit.message.id) } label: { HStack { SaidRow(hit: hit, words: wanted); if top == hit.id { ReturnSign() } } }
                        .accessibilityIdentifier("match-" + hit.message.id)
                        .listRowBackground(ChosenGround(on: top == hit.id))
                        .listRowSeparator(first == hit.id ? .hidden : .automatic, edges: .top)
                }
                if kind == .images, !pieces.isEmpty {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 104), spacing: 10, alignment: .top)], alignment: .leading, spacing: 14) {
                        ForEach(pieces) { piece in
                            Button { pick(piece.hit.bot, piece.hit.message.id) } label: { FoundPicture(name: piece.name, from: piece.hit.bot.name, preview: piece.preview) }
                                .buttonStyle(.plain)
                        }
                    }
                    .padding(.vertical, 6)
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
                } else {
                    ForEach(pieces) { piece in row(piece, chosen: top == piece.id).listRowBackground(ChosenGround(on: top == piece.id)).listRowSeparator(first == piece.id ? .hidden : .automatic, edges: .top) }
                }
                if running { ProgressView("Searching messages").listRowSeparator(.hidden).listRowBackground(Color.clear) }
                if failed { Text("Some messages couldn’t be searched.").listRowBackground(Color.clear) }
            }
            .listStyle(.plain)
            .scrollEdgeEffectStyle(Self.phone ? .soft : .automatic, for: .all)
            .scrollContentBackground(.hidden)
            .contentMargins(.bottom, 8, for: .scrollContent)
            .onScrollGeometryChange(for: CGFloat.self) { $0.contentSize.height + $0.contentInsets.top + $0.contentInsets.bottom } action: { _, all in tall = all }
            .overlay {
                if !running, !failed, bots.isEmpty, messages.isEmpty, pieces.isEmpty {
                    if words.isEmpty { ContentUnavailableView { Label(phoneText("No {0} yet", phoneText(kind.rawValue).lowercased()), moss: .search, size: 48) }.allowsHitTesting(false) }
                    else { ContentUnavailableView.search(text: words).allowsHitTesting(false) }
                }
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackgroundVisibility(.hidden, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    // The bottom tab bar's own strip, with words.
                    WordTabRow(selection: $kind, items: Kind.allCases.map { ($0, phoneText($0.rawValue)) }, pressed: { tabPressed = .now })
                        .frame(idealWidth: 440, maxWidth: .infinity)
                        .accessibilityIdentifier("search-tabs")
                }
                .sharedBackgroundVisibility(.hidden)
                // On an iPhone the tabs need the whole row, and the cross beside the field closes the search.
                if !Self.phone {
                    ToolbarItem(placement: .confirmationAction) {
                        Button { leave() } label: {
                            HStack(spacing: 5) {
                                Text("Done").font(.body.weight(.semibold)).foregroundStyle(Color(uiColor: .systemBackground))
                                // With keys attached Return presses it, until a result is chosen.
                                if AttachedKeyboard.shared.here, top == nil { KeyCap(ink: Color(uiColor: .systemBackground)) }
                            }
                            // As wide without the sign, so the tabs beside it stay where they are.
                            .frame(minWidth: AttachedKeyboard.shared.here ? 72 : nil)
                        }
                            .buttonStyle(.glassProminent).tint(Theme.inverse)
                            .accessibilityLabel("Done")
                    }
                }
            }
            // On an iPhone the field stands where the message box does, just over the keyboard: the system's own place for it.
            .searchable(text: $query, isPresented: $searching, placement: Self.phone ? .automatic : .navigationBarDrawer(displayMode: .always), prompt: Text(kind.prompt))
            // The system's search field takes no Return while it is empty, unless it is told to.
            .onReceive(NotificationCenter.default.publisher(for: UITextField.textDidBeginEditingNotification)) { note in
                guard AttachedKeyboard.shared.here, let field = note.object as? UISearchTextField else { return }
                field.enablesReturnKeyAutomatically = false
                field.reloadInputViews()
            }
            .onSubmit(of: .search) {
                guard AttachedKeyboard.shared.here else { return }
                guard top != nil else { return leave() }
                if let bot = bots.first { pick(bot.bot, nil) }
                else if let hit = messages.first ?? pieces.first?.hit { pick(hit.bot, hit.message.id) }
            }
            // The tabs stay while the field has the keyboard.
            .searchPresentationToolbarBehavior(.avoidHidingContent)
            // Escape on an attached keyboard leaves the field first: with nothing typed that is leaving the search.
            // A pressed tab leaves the field too, and then the field gets the keyboard back.
            .onChange(of: searching) { _, on in
                if !on, Self.phone { return leave() }
                guard !on, query.isEmpty, AttachedKeyboard.shared.here else { return }
                Task {
                    try? await Task.sleep(for: .milliseconds(150))
                    // No tab was pressed: it was Escape.
                    if tabPressed.map({ ContinuousClock.now - $0 < .seconds(0.8) }) ?? false { searching = true } else { leave() }
                }
            }
            .onChange(of: kind) { tabPressed = .now; if AttachedKeyboard.shared.here { searching = true } }
            .onChange(of: kind != .all || !words.isEmpty) { _, needed in if needed { reads = true } }
            .task(id: reads) { if reads { await read() } }
        }
        .modifier(FoundGround(floats: floats, tall: tall, empty: !running && bots.isEmpty && messages.isEmpty && pieces.isEmpty, leaving: leaving, away: leave))
    }

    private func row(_ piece: Piece, chosen: Bool) -> some View {
        Button { pick(piece.hit.bot, piece.hit.message.id) } label: {
            HStack(spacing: 12) {
                MossGlyph(piece.url == nil ? .file : .link, size: 20).foregroundStyle(Theme.subtle)
                    .frame(width: 36, height: 36).background(Theme.softButton, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                VStack(alignment: .leading, spacing: 2) {
                    Text(piece.name).fadesWhenLong(wrapLines: 1)
                    if let url = piece.url { Text(url.absoluteString).font(.footnote).foregroundStyle(Theme.subtle).fadesWhenLong(wrapLines: 1) }
                    Text([piece.hit.bot.name, piece.detail, SaidRow.day(piece.hit.message.at)].compactMap { $0 }.joined(separator: " · "))
                        .font(.footnote).foregroundStyle(Theme.subtle).fadesWhenLong(wrapLines: 1)
                }
                if chosen { Spacer(minLength: 8); ReturnSign() }
            }.frame(minHeight: 44)
        }
        .contextMenu {
            if let url = piece.url {
                Button("Open link") { openURL(url) }
                Button("Copy link") { UIPasteboard.general.url = url }
            }
        }
    }

    private func read() async {
        guard !running else { return }
        running = true
        // Read the newest page of every bot before going back through history.
        var pages = rows.map { ($0.bot, Optional<Int64>.none) }
        while !pages.isEmpty && !Task.isCancelled {
            var next: [(Bot, Int64?)] = []
            for (bot, before) in pages {
                guard !Task.isCancelled else { return }
                do {
                    let page = try await client.searchPage(bot: bot.id, cursor: before)
                    guard !Task.isCancelled else { return }
                    said += page.messages.filter { $0.role != .note }.map { m in
                        let words = Self.plain(m.text)
                        return Hit(bot: bot, message: m, words: words, plain: SearchWords.plain(words), links: Self.links(m.text))
                    }
                    if let at = page.next, at < (before ?? Int64.max) { next.append((bot, at)) }
                } catch { if !Task.isCancelled { failed = true } }
            }
            said.sort { $0.message.at > $1.message.at }
            pages = next
        }
        if !Task.isCancelled { running = false }
    }

    private static func plain(_ text: String) -> String {
        text.split(whereSeparator: \.isNewline)
            .map { $0.replacing(#/^\s*(#{1,6}\s+|>\s?|[-*+]\s+|```.*$)/#, with: "") }
            .joined(separator: " ")
            .replacing(#/\[([^\]]+)\]\([^)]*\)/#) { $0.output.1 }
            .replacing(#/\*\*|__|`/#, with: "")
            .replacing(#/\*(\S[^*]*?)\*/#) { $0.output.1 }
            .trimmingCharacters(in: .whitespaces)
    }

    /// The web addresses in a message's words, each once.
    private static func links(_ text: String) -> [URL] {
        guard text.contains("http"), let find = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue) else { return [] }
        var seen = Set<URL>()
        return find.matches(in: text, range: NSRange(text.startIndex..., in: text)).compactMap(\.url)
            .filter { ($0.scheme == "https" || $0.scheme == "http") && seen.insert($0).inserted }
    }
}

/// One ground behind the bar and the list. Floating, it is a layer of its own over the page, where the system's sheet would stand: that one keeps
/// its height or moves its top. This one's top stays, and its foot follows what is found, up to the sheet's height; a press beside it closes it.
private struct FoundGround: ViewModifier {
    static let size = CGSize(width: 580, height: 660)
    let floats: Bool
    let tall: CGFloat?
    let empty: Bool
    let leaving: Bool
    let away: () -> Void
    @State private var up = false
    /// The page's height without the keys on the screen: they never move the top.
    @State private var page: CGFloat = 0
    @Environment(\.accessibilityReduceMotion) private var still

    func body(content: Content) -> some View {
        if floats {
            GeometryReader { room in
                let edges = room.safeAreaInsets, whole = max(page, room.size.height + edges.top + edges.bottom)
                let top = max(24, (whole - Self.size.height) / 2 - edges.top)
                let limit = min(Self.size.height, room.size.height - top - 24)
                let height = min(limit, max(tall ?? limit, empty ? 330 : 0)), shown = up && !leaving
                ZStack(alignment: .top) {
                    Color.black.opacity(shown ? 0.2 : 0).ignoresSafeArea().contentShape(.rect).onTapGesture(perform: away).accessibilityHidden(true)
                    content.frame(width: min(Self.size.width, room.size.width - 48), height: height)
                        .background(Color(uiColor: .secondarySystemGroupedBackground))
                        .clipShape(RoundedRectangle(cornerRadius: 38, style: .continuous))
                        .shadow(color: .black.opacity(0.16), radius: 30, y: 10)
                        .animation(still ? nil : .smooth(duration: 0.28), value: height)
                        .padding(.top, top).offset(y: shown || still ? 0 : 18).opacity(shown ? 1 : 0)
                }
                .frame(maxWidth: .infinity)
                .onChange(of: room.size, initial: true) { old, new in
                    let all = new.height + edges.top + edges.bottom
                    page = old.width == new.width ? max(page, all) : all
                }
            }
            .animation(.smooth(duration: leaving ? 0.16 : 0.24), value: up && !leaving)
            .onAppear { up = true }
            .presentationBackground(.clear).modifier(SeenThrough())
        } else {
            content.presentationBackground(Color(uiColor: .systemBackground))
        }
    }
}

/// The ground of the row that Return opens.
private struct ChosenGround: View {
    let on: Bool
    var body: some View { RoundedRectangle(cornerRadius: 14, style: .continuous).fill(on ? Theme.softButton : .clear).padding(.horizontal, 8).padding(.vertical, 2) }
}

/// One message found: who, when, and its words from just before what was typed, which stands out.
private struct SaidRow: View {
    let hit: BotSearch.Hit
    let words: [String]

    static func day(_ at: Int64) -> String {
        Date(timeIntervalSince1970: Double(at) / 1000).formatted(.dateTime.day().month(.abbreviated))
    }
    private var excerpt: AttributedString {
        let plain = hit.words
        guard let found = SearchWords.place(of: words, in: plain) else { return AttributedString(plain) }
        let near = plain.index(found.lowerBound, offsetBy: -40, limitedBy: plain.startIndex) ?? plain.startIndex
        // From a whole word on.
        let from = near == plain.startIndex ? near : plain[near..<found.lowerBound].firstIndex(of: " ").map { plain.index(after: $0) } ?? found.lowerBound
        var match = AttributedString(plain[found]); match.foregroundColor = .primary; match.inlinePresentationIntent = .stronglyEmphasized
        return AttributedString(String(plain[from..<found.lowerBound])) + match + AttributedString(plain[found.upperBound...])
    }

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            BotFaceView(name: hit.bot.name, face: hit.bot.face, mood: .idle, size: 32)
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline) {
                    Text(hit.message.role == .user ? phoneText("You to {0}", hit.bot.name) : hit.bot.name).fontWeight(.semibold).fadesWhenLong(wrapLines: 1)
                    Spacer(minLength: 8)
                    Text(Self.day(hit.message.at)).font(.footnote).foregroundStyle(Theme.subtle)
                }
                Text(excerpt).foregroundStyle(Theme.subtle).modifier(FadingLines(lines: 2))
            }
        }.frame(minHeight: 44)
    }
}

/// One picture found: a square of it, its name and whose it is.
private struct FoundPicture: View {
    let name: String
    let from: String
    let preview: String?
    @State private var image: UIImage?

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Color.clear.aspectRatio(1, contentMode: .fit)
                .overlay {
                    if let image { Image(uiImage: image).resizable().scaledToFill() }
                    else { Theme.softButton.overlay { MossGlyph(.image, size: 24).foregroundStyle(Theme.subtle) } }
                }
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            Text(name).font(.footnote).fadesWhenLong(alwaysFade: true)
            Text(from).font(.caption).foregroundStyle(Theme.subtle).fadesWhenLong(alwaysFade: true)
        }
        .contentShape(.rect)
        .task { if image == nil, let preview, let data = Data(base64Encoded: preview) { image = UIImage(data: data) } }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(phoneText("Picture: {0}, from {1}", name, from))
    }
}
