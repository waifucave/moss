import SwiftUI

/// What a bot remembers, in its settings: its files as rows of a card, each opening to its text in place. Read only.
struct BotMemoryPage: View {
    let bot: String, name: String
    let client: any EngineClient
    @State private var files: [BotMemoryFile]?
    @State private var open: Set<String> = []
    @State private var texts: [String: String] = [:]
    @State private var failed = false
    var body: some View {
        Group {
            if let files, !files.isEmpty {
                CardList {
                    Section {
                        ForEach(files) { file in
                            let on = open.contains(file.id)
                            Button { press(file) } label: {
                                VStack(alignment: .leading, spacing: 6) {
                                    HStack(spacing: 8) {
                                        Text(verbatim: file.name).frame(maxWidth: .infinity, alignment: .leading)
                                        Text(Date(timeIntervalSince1970: Double(file.at) / 1000).formatted(.dateTime.day().month(.abbreviated))).font(.subheadline).foregroundStyle(Theme.subtle)
                                        MossGlyph(.chevronDown, size: 16).foregroundStyle(Theme.subtle).rotationEffect(.degrees(on ? 180 : 0))
                                    }
                                    if on { Text(verbatim: texts[file.id] ?? "").font(.subheadline).foregroundStyle(Theme.subtle).multilineTextAlignment(.leading).padding(.bottom, 6) }
                                }
                                .foregroundStyle(Color.primary).contentShape(.rect)
                            }
                            .buttonStyle(.plain).accessibilityIdentifier("memory-file")
                        }
                    } footer: { Text(phoneText("{0} keeps this itself. Tell it in the chat what to forget or change.", name)).foregroundStyle(Theme.subtle).cardNote() }
                }
                .contentMargins(.top, 12, for: .scrollContent)
            } else if files != nil { EmptyLine(failed ? phoneText("Your environment can’t be reached right now.") : phoneText("What {0} remembers about you and your work shows up here.", name)).frame(maxHeight: .infinity) }
            else { Color.clear }
        }
        .task(id: bot) {
            do { files = try await client.memory(bot: bot); failed = false } catch { files = []; failed = true }
        }
    }
    /// Opened, its words are read; it opens once they are there.
    private func press(_ file: BotMemoryFile) {
        if open.contains(file.id) { withAnimation(.smooth(duration: 0.25)) { _ = open.remove(file.id) }; return }
        Task {
            let words = (try? await client.memoryText(bot: bot, path: file.path)) ?? phoneText("It can’t be read right now.")
            texts[file.id] = words
            withAnimation(.smooth(duration: 0.25)) { _ = open.insert(file.id) }
        }
    }
}

/// What a bot works on now: an app or the screen, in the pictures it takes itself, with "Take over"; else the tab it works in, live, as a phone may watch it
/// (`browser.watchable`, `browser.stream`); or the line that says when something will be here.
struct BotScreenPage: View {
    let bot: Bot
    let client: any EngineClient
    /// The coding session whose it is, in the bot's place.
    let session: SessionRow?
    /// The environment the card that opened it is about.
    private let at: String?
    /// The browser's tab the card is about.
    private let tab: String?
    var strip = false
    /// It has the window: the picture runs from edge to edge, and what it shows is told in the strip's head.
    var full = false
    var onLooks: ((Looks?) -> Void)?
    /// What stands on it, in the head's words.
    struct Looks: Equatable { let title, address: String; var live = true }
    @State private var screen: BotScreenModel
    @State private var watched: TabWatchModel?
    @State private var askedTab = false
    @State private var taken: Taken?
    private struct Taken: Identifiable { let id = UUID(); let displays: ScreenDisplaysModel }

    init(bot: Bot, client: any EngineClient, strip: Bool = false, full: Bool = false, onLooks: ((Looks?) -> Void)? = nil) {
        self.init(.bot(bot), client: client, strip: strip, full: full, onLooks: onLooks)
    }
    init(_ source: ConversationModel.Source, at: String? = nil, tab: String? = nil, client: any EngineClient, strip: Bool = false, full: Bool = false, onLooks: ((Looks?) -> Void)? = nil) {
        let screen = BotScreenModel(source: source, at: at, client: client)
        self.at = at; self.tab = tab; bot = screen.bot; self.client = client; self.strip = strip; self.full = full; self.onLooks = onLooks
        if case .session(let row) = source { session = row } else { session = nil }
        _screen = State(initialValue: screen)
    }

    var body: some View {
        Group {
            if screen.now != nil { atWork }
            else if let watched {
                ScrollView {
                    TabWatchScreen(model: watched, within: true, filled: full).id(ObjectIdentifier(watched))
                        .frame(maxWidth: strip ? .infinity : ReadingColumn.width).frame(maxWidth: .infinity).padding(.top, full ? 0 : 2)
                }
                .scrollIndicators(full ? .hidden : .automatic)
            } else if screen.read, askedTab {
                let line = screen.away ? phoneText("Your environment can’t be reached right now.") : phoneText("When {0} uses a tool that shows its work, like the browser, you can watch it here.", bot.name)
                if strip { SideNone(more: line) } else { EmptyLine(line).frame(maxHeight: .infinity) }
            } else { Color.clear }
        }
        .background(strip ? Color.clear : Color.cardsPage)
        // Whose it is; in the iPad's strip its head says it. (Its block and the strip's entry are called "Screen".)
        .toolbar { if !strip { ToolbarItem(placement: .principal) { Text(verbatim: Self.title(bot)).font(.headline).fadesWhenLong(wrapLines: 1).accessibilityAddTraits(.isHeader) } } }
        // Where the message box stands on the chat's page, and as large; the page scrolls free of it.
        .safeAreaBar(edge: .bottom, spacing: 0) {
            if screen.canTakeOver, !strip { PhoneBar { takeOver.padding(.horizontal, ComposerMetrics.side).padding(.vertical, 8) } }
        }
        .task(id: bot.id) { await screen.follow() }
        .task(id: bot.id) {
            // Looked at again while the page is open: the bot may begin or end with a tab.
            while !Task.isCancelled {
                let found = await ConversationModel.browserTab(of: session.map { .session($0) } ?? .bot(bot), at: at, tab: tab, client: client)
                guard !Task.isCancelled else { return }
                if found?.tab.id != watched?.tab.id { watched = found.map { TabWatchModel(tab: $0.tab, client: client, on: $0.on) } }
                askedTab = true
                try? await Task.sleep(for: .seconds(4))
            }
        }
        .onChange(of: looks, initial: true) { onLooks?(looks) }
        // The bot goes on however the page is left; the environment gives it back by itself if this phone is gone.
        .fullScreenCover(item: $taken) { t in
            NavigationStack { ScreenDisplaysScreen(model: t.displays, computerName: bot.name, leave: phoneText("Give back")) }
                .onDisappear { Task { await t.displays.giveBack(); await screen.look() } }
        }
    }

    static func title(_ bot: Bot) -> String { phoneText("{0}’s screen", bot.name) }

    private var looks: Looks? {
        if screen.now != nil { return Looks(title: screen.title, address: "", live: false) }
        return watched.map { Looks(title: $0.tab.name, address: URL(string: $0.tab.url)?.host ?? "") }
    }

    @ViewBuilder private var atWork: some View {
        if full {
            // The whole picture and the button under it, both in sight whatever the window's shape.
            VStack(spacing: 0) {
                picture(radius: 12).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                if screen.canTakeOver { takeOver.frame(maxWidth: 420).padding(.horizontal, 20).padding(.vertical, 12) }
            }
        } else {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    picture(radius: 12)
                    HStack(spacing: 12) {
                        BotScreenLine(words: screen.title).font(strip ? .subheadline : .body).frame(maxWidth: .infinity, alignment: .leading).accessibilityIdentifier("bot-screen-line")
                        // What it works the screen with.
                        Image("opensky", bundle: .module).resizable().scaledToFit().frame(width: strip ? 24 : 28, height: strip ? 24 : 28).accessibilityLabel(Text(phoneText("OpenSky")))
                    }
                    .padding(.top, 12).padding(.horizontal, 4)
                    // In the iPad's strip it stays under the picture.
                    if strip, screen.canTakeOver { takeOver.padding(.top, 18) }
                }
                .frame(maxWidth: strip ? .infinity : ReadingColumn.width, alignment: .leading).frame(maxWidth: .infinity)
                .padding(.leading, strip ? 0 : CardList<EmptyView>.margin).padding(.trailing, strip ? 8 : CardList<EmptyView>.margin).padding(.top, 10)
            }
        }
    }

    private var takeOver: some View {
        Button { taken = Taken(displays: screen.takeOver()) } label: {
            Text(phoneText("Take over")).foregroundStyle(Color(uiColor: .systemBackground)).frame(maxWidth: .infinity, minHeight: 46).contentShape(.capsule)
        }
        // White glass with black words; on a light page the other way round, where white would not be seen.
        .buttonStyle(.plain).glassEffect(.regular.tint(Color.primary.opacity(0.92)).interactive(), in: .capsule).accessibilityIdentifier("screen-take-over")
    }

    /// The bot's own picture with its pointer; before there is one, its room.
    @ViewBuilder private func picture(radius: CGFloat) -> some View {
        Group {
            if let image = screen.image {
                Image(uiImage: image).resizable().scaledToFit()
                    .overlay { if let at = screen.now?.pointer { BotPointer(name: bot.name, tint: tint, at: at) } }
            } else {
                Theme.softButton.aspectRatio(1.6, contentMode: .fit).overlay { MossGlyph(.monitor, size: 40).foregroundStyle(Theme.subtle) }
            }
        }
        .clipShape(.rect(cornerRadius: radius, style: .continuous)).cardRim(radius)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: phoneText("{0}'s screen: {1}", bot.name, screen.title))).accessibilityAddTraits(.isImage)
        .accessibilityIdentifier("bot-screen-picture")
    }

    private var tint: Color { CardPalette.botAccent(name: bot.name, face: bot.face).map { CardPalette.bubble($0) } ?? .black }
}

/// What the bot does: one line, and two at the largest letters. What doesn't fit fades at its end; there is no "…".
struct BotScreenLine: View {
    let words: String
    @Environment(\.dynamicTypeSize) private var letters
    @State private var room: CGFloat = 0
    @State private var whole: CGFloat = 0
    var body: some View {
        if letters.isAccessibilitySize {
            // As high as its first two lines; over that the whole of it, of which only those two show.
            Text(verbatim: words).lineLimit(2).hidden()
                .onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { room = $0 }
                .overlay(alignment: .topLeading) {
                    Text(verbatim: words).fixedSize(horizontal: false, vertical: true)
                        .onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { whole = $0 }
                }
                .mask {
                    VStack(spacing: 0) {
                        Color.black
                        LinearGradient(colors: [.black, .black, .black.opacity(whole > room + 1 ? 0 : 1)], startPoint: .leading, endPoint: .trailing)
                    }
                }
                .accessibilityElement(children: .ignore).accessibilityLabel(Text(verbatim: words))
        } else {
            Text(verbatim: words).fadesWhenLong(wrapLines: 1)
        }
    }
}

/// A bot's pointer over its picture: in its colour, with its name, at a place given as parts of the picture. It grows with the picture, and stays readable on a phone.
struct BotPointer: View {
    let name: String, tint: Color, at: CGPoint
    var body: some View {
        GeometryReader { room in
            let size = room.size, scale = min(1.6, max(0.75, size.width / 640)), tip = CGPoint(x: size.width * at.x, y: size.height * at.y)
            ZStack(alignment: .topLeading) {
                Arrow().fill(tint).stroke(.white, style: StrokeStyle(lineWidth: 1.4, lineJoin: .round)).frame(width: 14, height: 21).scaleEffect(scale, anchor: .topLeading)
                    .position(x: tip.x + 7, y: tip.y + 10.5)
                Text(verbatim: name).font(.system(size: 9.5 * scale, weight: .semibold)).lineLimit(1).foregroundStyle(.white)
                    .padding(.horizontal, 6 * scale).padding(.vertical, 2.5 * scale).background(tint, in: .capsule).fixedSize()
                    .alignmentGuide(.leading) { d in -max(4, min(tip.x + 13 * scale, size.width - d.width - 4)) }
                    .alignmentGuide(.top) { d in -max(4, min(tip.y + 17 * scale, size.height - d.height - 4)) }
            }
            .frame(width: size.width, height: size.height, alignment: .topLeading)
        }
        .allowsHitTesting(false)
    }
    private struct Arrow: Shape {
        func path(in r: CGRect) -> Path {
            var p = Path()
            p.addLines([(0.0, 0.0), (0, 16.2), (3.9, 12.6), (6.4, 18.4), (9, 17.3), (6.6, 11.6), (11.8, 11.4)].map { CGPoint(x: r.minX + $0.0, y: r.minY + $0.1) })
            p.closeSubpath()
            return p
        }
    }
}
