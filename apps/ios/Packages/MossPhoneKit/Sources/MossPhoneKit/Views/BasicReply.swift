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

struct BasicReplyView: View {
    // Hierarchical secondary inside a button would dim the bot tint as well.
    static var detailColor: Color { Color(uiColor: .label).opacity(0.74) }

    let part: BasicPart
    let context: ReplyInterfaceContext
    let files: [ChatReplyFile]
    let openFile: ((ChatReplyFile) -> Void)?
    /// The message it is in.
    var message: String? = nil
    /// That message's row, which its pictures grow out of.
    var row: String = ""
    @Environment(\.repeatedSessions) private var repeated
    @Environment(\.botControls) private var bot
    @Environment(\.openURL) private var openURL
    private var accent: String? { CardPalette.customPin(bot?.bot.face?.color) ?? context.accent }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            switch part {
            case .choices(let labels):
                // From before questions had a card of their own: its words.
                VStack(alignment: .leading, spacing: 4) { ForEach(labels.indices, id: \.self) { Text(verbatim: "• " + labels[$0]).font(.body) } }
                    .replyBubble(style: .bubbles, wide: false)
            case .links(let rows):
                BlockColumn {
                    ForEach(rows.indices, id: \.self) { i in
                        if let url = rows[i].destination { LinkBlock(title: rows[i].title ?? "", caption: rows[i].caption, url: url) }
                    }
                }
            case .session(let all):
                // One whose start is shown right here doesn't stand twice.
                SessionBlocks(sessions: all.filter { s in !(message.map { repeated.contains(.init(message: $0, session: s.id)) } ?? false) }, open: context.openSession)
            case .photos(let rows):
                BasicPhotos(rows: rows, message: row, files: files, openFile: openFile)
            case .map(let rows):
                BasicPlaces(rows: rows, accent: accent)
            }
        }.tint(CardPalette.reply(accent, .text))
    }
}

/// Photos side by side to swipe through, each a card on a bubble's ground: the photo in its own shape, and its words right under it. The
/// row runs on past the conversation's column, so a card is only cut where the page ends.
private struct BasicPhotos: View {
    typealias Row = BasicPart.Item
    let rows: [Row], message: String, files: [ChatReplyFile], openFile: ((ChatReplyFile) -> Void)?
    private static let high: CGFloat = 214, gap: CGFloat = 8

    private func picture(_ row: Row) -> (file: ChatReplyFile, image: UIImage)? {
        guard let file = files.first(where: { $0.n == row.file && $0.picture }), let bytes = file.preview.flatMap({ Data(base64Encoded: $0) }), let image = UIImage(data: bytes) else { return nil }
        return (file, image)
    }
    private nonisolated static func width(_ shape: CGFloat, in room: CGFloat) -> CGFloat { max(min(140, room), min(high * shape, room * 0.88)) }

    var body: some View {
        ScrollView(.horizontal) {
            HStack(alignment: .top, spacing: Self.gap) { ForEach(rows.indices, id: \.self) { i in card(rows[i], picture(rows[i])) } }
                .fixedSize(horizontal: false, vertical: true)
                .scrollTargetLayout()
        }
        .scrollTargetBehavior(.viewAligned(limitBehavior: .never))
        .scrollIndicators(.hidden)
        .scrollClipDisabled()
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func card(_ row: Row, _ shown: (file: ChatReplyFile, image: UIImage)?) -> some View {
        let shape = shown.map { $0.image.size.width / max(1, $0.image.size.height) } ?? 1
        return Button { if let file = shown?.file { openFile?(file) } } label: {
            VStack(alignment: .leading, spacing: 0) {
                Group {
                    if let image = shown?.image { Color.clear.overlay { Image(uiImage: image).resizable().scaledToFill() }.clipped() }
                    else { Text("Photo unavailable").foregroundStyle(BasicReplyView.detailColor).frame(maxWidth: .infinity, maxHeight: .infinity) }
                }
                .frame(height: Self.high)
                if row.title != nil || row.caption != nil {
                    VStack(alignment: .leading, spacing: 2) {
                        if let title = row.title { Text(verbatim: title).font(.body) }
                        if let caption = row.caption { Text(verbatim: caption).font(.footnote).foregroundStyle(Theme.subtle) }
                    }
                    .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, ChatRhythm.horizontal).padding(.top, 10).padding(.bottom, ChatRhythm.vertical)
                }
            }
            .containerRelativeFrame(.horizontal, alignment: .leading) { room, _ in Self.width(shape, in: room) }
            .frame(maxHeight: .infinity, alignment: .top)
            .background(Theme.botBubble)
            .clipShape(.rect(cornerRadius: ChatRhythm.radius, style: .continuous))
            .cardRim(ChatRhythm.radius)
            .contentShape(.rect(cornerRadius: ChatRhythm.radius))
            .zoomSource(ZoomedFile.place(shown?.file.n ?? -1, in: message), radius: ChatRhythm.radius)
        }
        .buttonStyle(.plain).disabled(shown == nil)
        .accessibilityLabel([row.title ?? shown?.file.name ?? "Photo", row.caption].compactMap { $0 }.joined(separator: ", "))
    }
}
