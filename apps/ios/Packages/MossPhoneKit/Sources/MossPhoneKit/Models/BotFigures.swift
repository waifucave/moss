import Foundation

/// A bot's character (`bot.figure`): the one page that draws it and its files, each by its size and hash. The phone asks for a file by its hash alone.
public struct BotFigure: Hashable, Sendable {
    public struct File: Hashable, Sendable {
        public var path: String, sha256: String, size: Int64, media: String
        public init(path: String, sha256: String, size: Int64, media: String) { self.path = path; self.sha256 = sha256; self.size = size; self.media = media }
    }
    public var name: String
    public var page: File
    public var files: [File]
    /// Which of the files the page begins with.
    public var main: String
    /// What the plugin tells its own page, as JSON.
    public var about: String

    /// All that is fetched, the page first.
    var parts: [File] { [page] + files }
    var size: Int64 { Set(parts).reduce(0) { $0 + $1.size } }

    /// The engine's own bounds (`packages/protocol/src/bots.ts`), held here again.
    static let filesMax = 512, sizeMax: Int64 = 256 * 1024 * 1024, pageMax: Int64 = 16 * 1024 * 1024, pieceMax = 512 * 1024
    /// Data alone: nothing her files are served as can be a document, a script or a style.
    static let media: Set<String> = ["application/json", "application/octet-stream", "text/plain", "audio/mpeg", "audio/ogg", "audio/wav",
                                     "image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"]
    static func isHash(_ s: String) -> Bool { s.utf8.count == 64 && s.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) } }
}

/// One piece of a character's file.
public struct FigurePiece: Sendable { public var bytes: Data, next: Int64? }

private struct FigureWire: Decodable {
    struct Page: Decodable { var sha256: String, size: Int64 }
    struct File: Decodable { var path: String, sha256: String, size: Int64, media: String }
    struct Figure: Decodable { var name: String, page: Page, files: [File], main: String }
    var figure: Figure?
}
private struct FigurePieceWire: Decodable { var dataBase64: String, next: Int64? }
struct FigureUnreadable: Error {}

public extension HostRequest where Answer == BotFigure? {
    /// The character a bot has now, or nil. An engine from before this has no such call.
    static func figure(of bot: String) -> Self {
        make("bot.figure", ["bot": bot]) { data, visible in
            guard let f = try JSONDecoder().decode(FigureWire.self, from: data).figure else { return nil }
            let files = f.files.map { BotFigure.File(path: $0.path, sha256: $0.sha256, size: $0.size, media: $0.media) }
            guard BotFigure.isHash(f.page.sha256), (1...BotFigure.pageMax).contains(f.page.size), (1...BotFigure.filesMax).contains(files.count),
                  files.allSatisfy({ BotFigure.isHash($0.sha256) && $0.size >= 0 && BotFigure.media.contains($0.media) && !$0.path.isEmpty }),
                  files.reduce(0, { $0.addingReportingOverflow($1.size).partialValue }) <= BotFigure.sizeMax, files.allSatisfy({ $0.size <= BotFigure.sizeMax }),
                  files.contains(where: { $0.path == f.main }) else { throw FigureUnreadable() }
            let raw = (try JSONSerialization.jsonObject(with: data) as? [String: Any])?["figure"] as? [String: Any]
            let about = (raw?["about"] as? [String: Any]) ?? [:]
            return BotFigure(name: visible(f.name), page: .init(path: "page.js", sha256: f.page.sha256, size: f.page.size, media: "text/javascript"),
                             files: files, main: f.main, about: PageRules.text(about))
        }
    }
}

public extension HostRequest where Answer == FigurePiece {
    /// One piece of a file on the list `figure(of:)` gave last, by its hash.
    static func figurePiece(of bot: String, sha256: String, from offset: Int64) -> Self {
        make("bot.figureRead", ["bot": bot, "sha256": sha256, "offset": offset]) { data, _ in
            let r = try JSONDecoder().decode(FigurePieceWire.self, from: data)
            guard r.dataBase64.utf8.count <= BotFigure.pieceMax * 4 / 3 + 8, let bytes = Data(base64Encoded: r.dataBase64) else { throw FigureUnreadable() }
            guard r.next == nil || r.next == offset + Int64(bytes.count), r.next == nil || !bytes.isEmpty else { throw FigureUnreadable() }
            return FigurePiece(bytes: bytes, next: r.next)
        }
    }
}
