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

/// Rows one under the other, all as wide as the widest needs, or as there is room.
struct OneWidth: Layout {
    var spacing: CGFloat = 6
    private func width(_ proposal: ProposedViewSize, _ rows: Subviews) -> CGFloat {
        min(proposal.width ?? .infinity, rows.map { $0.sizeThatFits(.unspecified).width }.max() ?? 0)
    }
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let w = width(proposal, subviews)
        let h = subviews.reduce(0) { $0 + $1.sizeThatFits(ProposedViewSize(width: w, height: nil)).height }
        return CGSize(width: w, height: h + spacing * CGFloat(max(0, subviews.count - 1)))
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for row in subviews {
            let size = ProposedViewSize(width: bounds.width, height: nil)
            row.place(at: CGPoint(x: bounds.minX, y: y), proposal: size)
            y += row.sizeThatFits(size).height + spacing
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
    @State private var page: Int? = 0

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
                OneWidth {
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
                .modifier(ReplyBubble(style: .bubbles, wide: false, horizontal: ChoiceStyle.inset, vertical: ChoiceStyle.inset, rim: true))
            case .links(let rows):
                ForEach(rows.indices, id: \.self) { i in
                    if i > 0 { Divider() }
                    let row = rows[i]
                    if let url = row.destination {
                        Button { openURL(url) } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(verbatim: row.title ?? "").font(.body.weight(.medium)).foregroundStyle(Color(uiColor: .label))
                                    if let caption = row.caption { Text(verbatim: caption).font(.subheadline).foregroundStyle(BasicReplyView.detailColor) }
                                    Text(verbatim: url.host ?? "").font(.footnote).foregroundStyle(BasicReplyView.detailColor).environment(\.layoutDirection, .leftToRight)
                                }
                                Spacer()
                                MossGlyph(.open, size: 16).accessibilityHidden(true)
                            }.frame(minHeight: 44).contentShape(Rectangle())
                        }.multilineTextAlignment(.leading).accessibilityHint("Opens the website")
                    }
                }
            case .session(let all):
                SessionBlocks(sessions: all, open: context.openSession)
            case .photos(let rows):
                let selected = min(page ?? 0, rows.count - 1)
                ScrollView(.horizontal) {
                    HStack(spacing: 12) {
                        ForEach(rows.indices, id: \.self) { i in
                            let row = rows[i]
                            Group {
                                if let file = files.first(where: { $0.n == row.file && $0.picture }),
                                   let bytes = file.preview.flatMap({ Data(base64Encoded: $0) }), let image = UIImage(data: bytes) {
                                    Button { openFile?(file) } label: {
                                        Image(uiImage: image).resizable().scaledToFit().accessibilityLabel(row.title ?? file.name)
                                    }.buttonStyle(.plain)
                                } else { Text("Photo unavailable").foregroundStyle(BasicReplyView.detailColor) }
                            }
                            .frame(height: 214)
                            .containerRelativeFrame(.horizontal) { width, _ in rows.count == 1 ? width : width * 0.76 }
                            .background(Theme.softButton, in: RoundedRectangle(cornerRadius: 20))
                            .clipShape(RoundedRectangle(cornerRadius: 20))
                            .id(i)
                        }
                    }.scrollTargetLayout()
                }
                .scrollTargetBehavior(.viewAligned(limitBehavior: .always, anchor: .center))
                .scrollIndicators(.hidden)
                .scrollPosition(id: $page, anchor: .center)
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        if let title = rows[selected].title { Text(verbatim: title).font(.headline) }
                        if let caption = rows[selected].caption { Text(verbatim: caption).font(.subheadline).foregroundStyle(BasicReplyView.detailColor) }
                    }
                    Spacer()
                    if rows.count > 1 {
                        Button { page = (selected + rows.count - 1) % rows.count } label: { MossGlyph(.chevronLeft, size: 20) }.accessibilityLabel("Previous photo")
                        Text("\(selected + 1) / \(rows.count)").font(.caption.monospacedDigit())
                        Button { page = (selected + 1) % rows.count } label: { MossGlyph(.chevronRight, size: 20) }.accessibilityLabel("Next photo")
                    }
                }.buttonStyle(.bordered)
            case .map(let rows):
                BasicPlaces(rows: rows, accent: accent)
            }
            if failed { Text("That didn’t work. Try again.").font(.footnote).foregroundStyle(BasicReplyView.detailColor) }
        }.tint(CardPalette.reply(accent, .text))
    }
}
