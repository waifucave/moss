import CryptoKit
import UIKit

/// A bot's character in the sample apps: a page of a few lines that draws a round head and does what the app tells it, so the way from the environment to the
/// top of the chat runs whole. For pictures a run may name a real page and a model's folder on the machine that draws them (`-characterPage`, `-characterFolder`).
struct SampleCharacter: Sendable {
    var name: String, format: String, main: String
    var page: Data
    var files: [(path: String, media: String, bytes: Data)]
    /// Its page never says that she stands.
    var fails = false

    init(name: String = "Fox", format: String = "sample", main: String = "fox.json", page: Data = Data(Self.script.utf8),
                files: [(path: String, media: String, bytes: Data)] = [("fox.json", "application/json", Data(#"{"color":"#d98a5b"}"#.utf8))]) {
        self.name = name; self.format = format; self.main = main; self.page = page; self.files = files
    }

    static let script = """
    const say = (m) => webkit.messageHandlers.figure.postMessage(JSON.stringify(m)), canvas = document.createElement("canvas"), at = document.getElementById("moss-root");
    canvas.width = canvas.height = 192; canvas.style.cssText = "display:block;width:100%;height:100%"; at.append(canvas); document.body.style.margin = "0"; at.style.cssText = "height:100vh";
    const g = canvas.getContext("2d"), eye = { working: 5, asleep: 1, asking: 12 }; let color = "#888", mood = "idle";
    const draw = () => { g.clearRect(0, 0, 192, 192); g.fillStyle = color; g.beginPath(); g.arc(96, 104, 66, 0, 7); g.fill(); g.fillStyle = "#222"; for (const x of [72, 120]) { g.beginPath(); g.ellipse(x, 96, 8, eye[mood] ?? 8, 0, 0, 7); g.fill(); } g.fillRect(82, 130, 28, 4); };
    globalThis.mossFigure = async (text) => { const m = JSON.parse(text); if (m.type === "mood") { mood = m.mood; draw(); } if (m.type !== "start") return; mood = m.mood; color = (await (await fetch(m.src)).json()).color; draw(); say({ type: "stands", stands: true }); };
    say({ type: "ready" });
    """

    private static func hash(_ d: Data) -> String { SHA256.hash(data: d).map { String(format: "%02x", $0) }.joined() }

    /// What the environment answers `bot.figure` and `bot.figureRead`, or nil for another call.
    func answer(_ method: String, _ params: String) throws -> String? {
        let p = PageRules.json(params) ?? [:]
        switch method {
        case "bot.figure":
            let list = files.map { ["path": $0.path, "sha256": Self.hash($0.bytes), "size": $0.bytes.count, "media": $0.media] as [String: Any] }
            return PageRules.text(["figure": ["name": name, "page": ["sha256": Self.hash(page), "size": page.count], "files": list, "main": main, "about": ["format": format]] as [String: Any]])
        case "bot.figureRead":
            guard let sha = p["sha256"] as? String, let bytes = ([page] + files.map(\.bytes)).first(where: { Self.hash($0) == sha }) else { throw FigureUnreadable() }
            let from = (p["offset"] as? NSNumber)?.intValue ?? 0, piece = bytes.dropFirst(from).prefix(BotFigure.pieceMax), next = from + piece.count
            return PageRules.text(["dataBase64": Data(piece).base64EncodedString()].merging(next < bytes.count ? ["next": next] : [:]) { a, _ in a })
        default: return nil
        }
    }

    #if DEBUG
    /// By the run's own words: `-character` for the sample, with `-characterPage <file> -characterFolder <folder> -characterMain <file>
    /// -characterFormat <format>` for a real one.
    static func fromProcess(_ d: UserDefaults = .standard, _ args: [String] = ProcessInfo.processInfo.arguments) -> SampleCharacter? {
        guard args.contains("-character") else { return nil }
        guard let page = d.string(forKey: "characterPage"), let folder = d.string(forKey: "characterFolder"), let main = d.string(forKey: "characterMain") else { return SampleCharacter() }
        let root = URL(fileURLWithPath: folder), names = (FileManager.default.enumerator(atPath: folder)?.allObjects as? [String]) ?? []
        let kinds = ["json": "application/json", "moc3": "application/octet-stream", "vrm": "application/octet-stream", "png": "image/png"]
        let files = names.compactMap { name in kinds[(name as NSString).pathExtension].flatMap { kind in (try? Data(contentsOf: root.appending(path: name))).map { (name, kind, $0) } } }
        guard let bytes = try? Data(contentsOf: URL(fileURLWithPath: page)) else { return nil }
        return SampleCharacter(name: "MOSS", format: d.string(forKey: "characterFormat") ?? "live2d", main: main, page: bytes, files: files)
    }
    /// The still picture of a real one, drawn before (`-characterPortrait <file>`).
    static func portraitOfProcess(_ d: UserDefaults = .standard) -> String? {
        d.string(forKey: "characterPortrait").flatMap { try? Data(contentsOf: URL(fileURLWithPath: $0)) }.map { "data:image/png;base64," + $0.base64EncodedString() }
    }
    #endif

    /// Her still picture, as the record brings it.
    @MainActor static let portrait: String = {
        let f = UIGraphicsImageRendererFormat()
        f.scale = 1; f.opaque = false
        let png = UIGraphicsImageRenderer(size: CGSize(width: 128, height: 128), format: f).pngData { c in
            UIColor(red: 0.85, green: 0.54, blue: 0.36, alpha: 1).setFill()
            c.cgContext.fillEllipse(in: CGRect(x: 20, y: 25, width: 88, height: 88))
            UIColor(white: 0.13, alpha: 1).setFill()
            for x in [43.0, 75.0] { c.cgContext.fillEllipse(in: CGRect(x: x, y: 58, width: 10, height: 12)) }
            c.cgContext.fill(CGRect(x: 54, y: 86, width: 20, height: 3))
        }
        return "data:image/png;base64," + png.base64EncodedString()
    }()
}
