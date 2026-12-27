import SwiftUI
import Foundation

/// Data-only bot replies. Code sessions never select this renderer.
enum BasicPart {
    struct Item: Decodable, Equatable {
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
    /// The message it is in, and what a press on one of its photos does.
    let message: ChatMessage
    let openFile: ((ChatReplyFile) -> Void)?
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
                SessionBlocks(sessions: all.filter { s in !repeated.contains(.init(message: message.id, session: s.id)) }, open: context.openSession)
            case .photos(let rows):
                // Until 2026-12-27 a bot named its pictures so.
                let blocks = PhotoRows.blocks(message.text), at = blocks.lastIndex { $0 == rows }
                PhotoRow(message: message, files: PhotoRows.row(at == nil ? [rows] : blocks, at: at ?? 0, message.files), onOpen: openFile)
            case .map(let rows):
                BasicPlaces(rows: rows, accent: accent)
            }
        }.tint(CardPalette.reply(accent, .text))
    }
}
