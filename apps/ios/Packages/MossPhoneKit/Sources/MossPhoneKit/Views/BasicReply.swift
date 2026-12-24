import SwiftUI
import Foundation

/// Data-only bot replies. Code sessions never select this renderer.
enum BasicPart {
    struct Item: Decodable {
        let title: String?
        let caption: String?
        let url: String?
        let file: Int?
        let lat: Double?
        let lon: Double?
        var destination: URL? {
            guard let url, url.utf16.count <= 2048, let safe = VisualLinks.safe(url),
                  safe.scheme?.lowercased() == "https", safe.user == nil, safe.password == nil, safe.host != nil else { return nil }
            return safe
        }
    }

    private struct Header: Decodable { let type: String }
    private struct Choices: Decodable { let items: [String] }
    private struct Rows: Decodable { let items: [Item] }
    /// A coding session the bot points to: its id, and what the bot calls it.
    struct SessionRef: Decodable, Equatable { let title: String; let id: String }
    /// One session, and `more` when there are several: an app from before `more` still shows the first one. A list in `items`, as the
    /// other forms have it, reads the same.
    private struct Sessions: Decodable {
        let all: [SessionRef]
        private enum Keys: String, CodingKey { case id, title, more, items }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: Keys.self)
            all = try (c.contains(.id) || c.contains(.title) ? [SessionRef(from: decoder)] : [])
                + (c.contains(.more) ? c.decode([SessionRef].self, forKey: .more) : []) + (c.contains(.items) ? c.decode([SessionRef].self, forKey: .items) : [])
        }
    }
    case choices([String]), links([Item]), photos([Item]), map([Item]), session([SessionRef])

    static func parse(_ source: String) -> Self? {
        guard source.utf16.count <= 24000 else { return nil }
        let data = Data(source.utf8), decoder = JSONDecoder()
        func words(_ text: String?, _ limit: Int = 120) -> Bool {
            guard let text else { return false }
            return text.utf16.count <= limit && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
                text.rangeOfCharacter(from: .controlCharacters) == nil
        }
        guard let kind = try? decoder.decode(Header.self, from: data).type else { return nil }
        switch kind {
        case "choices":
            guard let items = try? decoder.decode(Choices.self, from: data).items, (1...6).contains(items.count), items.allSatisfy({ words($0, 80) }) else { return nil }
            return .choices(items)
        case "session":
            guard let all = try? decoder.decode(Sessions.self, from: data).all, (1...8).contains(all.count), all.allSatisfy({
                words($0.title) && words($0.id, 128) && $0.id.range(of: "^[A-Za-z0-9._:-]+$", options: .regularExpression) != nil
            }) else { return nil }
            var seen = Set<String>()
            return .session(all.filter { seen.insert($0.id).inserted })
        case "links", "photos", "map":
            guard let rows = try? decoder.decode(Rows.self, from: data).items, (1...8).contains(rows.count),
                  rows.allSatisfy({ ($0.caption == nil || words($0.caption, 240)) && (kind == "photos" && $0.title == nil || words($0.title)) }) else { return nil }
            if kind == "links" { return rows.allSatisfy { $0.destination != nil } ? .links(rows) : nil }
            if kind == "photos" { return rows.allSatisfy { (1...20).contains($0.file ?? 0) } ? .photos(rows) : nil }
            return rows.allSatisfy { abs($0.lat ?? 90) <= 85 && abs($0.lon ?? 181) <= 180 } ? .map(rows) : nil
        default: return nil
        }
    }
}

/// An option of a bot's choice: a rounded rectangle on the choice's own ground, a grey a little off it, its words in the bubble's
/// text colour. Under the finger it is a clear step greyer; the one the person took stays so, with a check.
struct ChoiceStyle: ButtonStyle {
    /// The ground is a bot's bubble; the options stand this far inside it.
    static let inset: CGFloat = 6
    /// A choice in a reply is always this wide; longer words take another line.
    static let width: CGFloat = 260
    /// The corner of each option, and of the card's Next and Done.
    static let radius: CGFloat = 12
    static let fill = 0.08, taken = 0.18
    var chosen = false
    /// Drawn as if a finger were on it (a picture's first option).
    var held = false
    /// The key that picks it, shown at its end.
    var key: String?
    func makeBody(configuration: Configuration) -> some View { Option(chosen: chosen, pressed: held || configuration.isPressed, key: key, label: configuration.label) }

    private struct Option<Label: View>: View {
        let chosen: Bool, pressed: Bool, key: String?, label: Label
        var body: some View {
            let shape = RoundedRectangle(cornerRadius: ChoiceStyle.radius, style: .continuous), ink = Color(uiColor: .label)
            HStack(spacing: 10) {
                label.font(.body).multilineTextAlignment(.leading).foregroundStyle(ink)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if chosen { MossGlyph(.check, size: 18).foregroundStyle(ink).accessibilityHidden(true) }
                if let key { KeyCap(ink: Theme.subtle, word: key) }
            }
            .padding(.horizontal, 14).padding(.vertical, 11)
            .frame(minHeight: 44)
            .background(ink.opacity(pressed || chosen ? ChoiceStyle.taken : ChoiceStyle.fill), in: shape)
            .contentShape(shape)
        }
    }
}

struct BasicReplyView: View {
    // Hierarchical secondary inside a button would dim the bot tint as well.
    static var detailColor: Color { Color(uiColor: .label).opacity(0.74) }

    let part: BasicPart
    let context: ReplyInterfaceContext
    let files: [ChatReplyFile]
    /// What the person said next: the option they took stays marked.
    var replied: String? = nil
    let openFile: ((ChatReplyFile) -> Void)?
    @Environment(\.botControls) private var bot
    @Environment(\.openURL) private var openURL
    @State private var waiting = false
    @State private var failed = false

    #if DEBUG
    private static let holdsFirst = ProcessInfo.processInfo.arguments.contains("basic-options-held")
    #else
    private static let holdsFirst = false
    #endif
    private var accent: String? { CardPalette.customPin(bot?.bot.face?.color) ?? context.accent }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            switch part {
            case .choices(let labels):
                let taken = labels.firstIndex { $0 == replied }
                VStack(spacing: ChoiceStyle.inset) {
                    ForEach(labels.indices, id: \.self) { i in
                        Button {
                            waiting = true
                            Task {
                                let accepted = await context.send(labels[i])
                                waiting = false
                                failed = !accepted
                            }
                        } label: { Text(verbatim: labels[i]).fixedSize(horizontal: false, vertical: true) }
                        .buttonStyle(ChoiceStyle(chosen: i == taken, held: i == 0 && Self.holdsFirst))
                        .disabled(context.running || !context.canPress || waiting)
                        .contentShape(.hoverEffect, .rect(cornerRadius: ChoiceStyle.radius)).hoverEffect(.highlight)
                        .accessibilityAddTraits(i == taken ? .isSelected : [])
                    }
                }
                .frame(width: ChoiceStyle.width - 2 * ChoiceStyle.inset)
                .modifier(ReplyBubble(style: .bubbles, wide: false, horizontal: ChoiceStyle.inset, vertical: ChoiceStyle.inset, rim: true))
            case .links(let rows):
                BlockColumn {
                    ForEach(rows.indices, id: \.self) { i in
                        if let url = rows[i].destination { LinkBlock(title: rows[i].title ?? "", caption: rows[i].caption, url: url) }
                    }
                }
            case .session(let all):
                SessionBlocks(sessions: all, open: context.openSession)
            case .photos(let rows):
                BasicPhotos(rows: rows, files: files, openFile: openFile)
            case .map(let rows):
                BasicPlaces(rows: rows, accent: accent)
            }
            if failed { Text("That didn’t work. Try again.").font(.footnote).foregroundStyle(BasicReplyView.detailColor) }
        }.tint(CardPalette.reply(accent, .text))
    }
}

/// Photos side by side, each of its own shape at one height with a message's corner and the rim; only a very wide or a very narrow one is
/// cut. Under them the name of the one that is looked at, and the way to the others.
private struct BasicPhotos: View {
    typealias Row = BasicPart.Item
    let rows: [Row], files: [ChatReplyFile], openFile: ((ChatReplyFile) -> Void)?
    @State private var position = ScrollPosition(idType: Int.self)
    @State private var at = 0
    /// The strip moves to a photo the buttons chose: what passes on the way isn't chosen.
    @State private var going = false
    private static let high: CGFloat = 214, gap: CGFloat = 12, widest: CGFloat = 540

    private func picture(_ row: Row) -> (file: ChatReplyFile, image: UIImage)? {
        guard let file = files.first(where: { $0.n == row.file && $0.picture }), let bytes = file.preview.flatMap({ Data(base64Encoded: $0) }), let image = UIImage(data: bytes) else { return nil }
        return (file, image)
    }
    private nonisolated static func width(_ shape: CGFloat, of all: Int, in room: CGFloat) -> CGFloat { max(min(140, room), min(high * shape, all == 1 ? room : room * 0.88)) }

    var body: some View {
        let shown = rows.map(picture), shapes = shown.map { p in p.map { $0.image.size.width / max(1, $0.image.size.height) } ?? 1 }, count = rows.count
        VStack(alignment: .leading, spacing: 10) {
            ScrollView(.horizontal) {
                HStack(spacing: Self.gap) {
                    ForEach(rows.indices, id: \.self) { i in
                        Group {
                            if let (file, image) = shown[i] {
                                Button { openFile?(file) } label: {
                                    Color.clear.overlay { Image(uiImage: image).resizable().scaledToFill() }.clipped().contentShape(.rect)
                                }
                                .buttonStyle(.plain).accessibilityLabel(rows[i].title ?? file.name)
                            } else { Text("Photo unavailable").foregroundStyle(BasicReplyView.detailColor).frame(maxHeight: .infinity) }
                        }
                        .frame(height: Self.high)
                        .containerRelativeFrame(.horizontal) { room, _ in Self.width(shapes[i], of: count, in: room) }
                        .background(Theme.softButton, in: BubbleRim.shape).clipShape(BubbleRim.shape).bubbleRim()
                        .id(i)
                    }
                }.scrollTargetLayout()
            }
            .scrollTargetBehavior(.viewAligned(limitBehavior: .always, anchor: .center))
            .scrollIndicators(.hidden)
            .scrollPosition($position, anchor: .center)
            .onScrollGeometryChange(for: Int.self) { g in
                // The photos have widths of their own: the point that is looked at runs from the strip's start to its end as it is scrolled.
                let room = g.contentSize.width - g.containerSize.width, x = g.contentOffset.x
                guard room > 0 else { return 0 }
                let point = x + g.containerSize.width * min(1, max(0, x / room))
                var left: CGFloat = 0, found = 0
                for i in 0..<count { if left <= point { found = i }; left += Self.width(shapes[i], of: count, in: g.containerSize.width) + Self.gap }
                return found
            } action: { _, now in if !going { at = now } }
            .onScrollPhaseChange { _, phase in if phase == .idle || phase == .interacting { going = false } }
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    if let title = rows[at].title { Text(verbatim: title).font(.headline) }
                    if let caption = rows[at].caption { Text(verbatim: caption).font(.subheadline).foregroundStyle(BasicReplyView.detailColor) }
                }
                Spacer()
                if count > 1 {
                    Button { go((at + count - 1) % count) } label: { MossGlyph(.chevronLeft, size: 20) }.accessibilityLabel("Previous photo")
                    Text("\(at + 1) / \(count)").font(.caption.monospacedDigit())
                    Button { go((at + 1) % count) } label: { MossGlyph(.chevronRight, size: 20) }.accessibilityLabel("Next photo")
                }
            }.buttonStyle(.bordered)
        }
        .frame(maxWidth: Self.widest, alignment: .leading)
    }
    private func go(_ to: Int) {
        going = true
        at = to
        withAnimation { position.scrollTo(id: to, anchor: .center) }
    }
}
