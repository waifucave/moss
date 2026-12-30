import Foundation

/// A connector's page (MCP Apps) a bot sent with its message: the call it was drawn for, and whose it is.
public struct SentPage: Hashable, Sendable {
    public var call: String
    public var from: String
    public init(call: String, from: String) { self.call = call; self.from = from }
}

/// The page's document and the policy it is served with, built by the engine from what its server declared.
public struct ConnectorPage: Sendable {
    public var html: String
    public var csp: String
    public var maxHeight: CGFloat
    /// Whose page it is, as the engine says; empty from an older one.
    public var from: String
    public var modes: [String]?
    public init(html: String, csp: String, maxHeight: CGFloat, from: String = "", modes: [String]? = nil) {
        self.html = html; self.csp = csp; self.maxHeight = maxHeight; self.from = from; self.modes = modes
    }
}

/// What the engine answers one message of a page: what goes back into it (JSON, in order), its height, an address to open.
public struct ConnectorPageReply: Sendable {
    public var messages: [String]
    public var height: CGFloat?
    public var openLink: URL?
    public init(messages: [String], height: CGFloat? = nil, openLink: URL? = nil) { self.messages = messages; self.height = height; self.openLink = openLink }
}

/// The rules a page's web view is held to, apart from the view so that they are tested.
enum PageRules {
    static let scheme = "moss-page"

    /// The https origins a policy names: all the network a page has.
    static func origins(_ csp: String) -> [String] {
        var seen = Set<String>()
        return csp.split(whereSeparator: { $0 == " " || $0 == ";" }).map(String.init).filter { $0.hasPrefix("https://") && seen.insert($0).inserted }
    }

    /// The system's own list for the web view: everything is blocked but the page's own documents and those origins.
    static func blockList(_ csp: String) -> String {
        let open = origins(csp).map { origin -> String in
            let host = String(origin.dropFirst("https://".count)), wide = host.hasPrefix("*.")
            let name = NSRegularExpression.escapedPattern(for: wide ? String(host.dropFirst(2)) : host)
            return "^https://" + (wide ? "[^/:]*\\." : "") + name + (host.contains(":") ? "/" : "[:/]")
        }
        return blocks(but: ["^\(scheme):", "^data:", "^blob:"] + open)
    }
    /// A block list for a web view: everything but the addresses that begin so.
    static func blocks(but open: [String]) -> String {
        func rule(_ type: String, _ filter: String) -> [String: Any] { ["trigger": ["url-filter": filter], "action": ["type": type]] }
        let rules = [rule("block", ".*")] + open.map { rule("ignore-previous-rules", $0) }
        return String(decoding: (try? JSONSerialization.data(withJSONObject: rules)) ?? Data("[]".utf8), as: UTF8.self)
    }

    /// Whether a frame may go to `url`: our own document and the page's at their places, and a frame inside the page to where the policy lets it. The page itself goes nowhere.
    static func mayGo(to url: URL?, id: String, main: Bool, from now: URL?) -> Bool {
        guard let url else { return false }
        if url.scheme == scheme { return url.host == id && url.path == (main ? "/" : "/view") }
        return !main && now?.scheme != scheme && (url.scheme == "https" || url.absoluteString == "about:blank" || url.absoluteString == "about:srcdoc")
    }

    /// Our own document around the page: it holds the page in a frame with no origin and passes messages on, nothing else.
    static func outer(_ id: String) -> String {
        """
        <!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
        <style>html,body{margin:0;height:100%;overflow:hidden;background:transparent}iframe{border:0;display:block;width:100%;height:100%;color-scheme:light dark}</style>
        <script>addEventListener("message",(e)=>{const f=document.getElementById("v");if(!f||e.source!==f.contentWindow)return;const d=e.data;if(d===null||typeof d!=="object"||d.jsonrpc!=="2.0")return;let s;try{s=JSON.stringify(d)}catch{return}if(s.length<=1000000)webkit.messageHandlers.page.postMessage(s)});
        const mossSay=(s)=>{const f=document.getElementById("v");if(f&&f.contentWindow)f.contentWindow.postMessage(JSON.parse(s),"*")};</script>
        <iframe id="v" sandbox="allow-scripts" referrerpolicy="no-referrer" src="\(scheme)://\(id)/view"></iframe>
        """
    }
    static let outerPolicy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-src \(scheme):; form-action 'none'; base-uri 'none'; object-src 'none'"
    static let headers = ["Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Permissions-Policy": "camera=(), microphone=(), geolocation=(), clipboard-read=(), clipboard-write=()"]

    /// The engine's answer to the page's start, with what this phone knows of its place; any other message as it is.
    static func placed(_ message: String, startedBy id: String?, _ context: [String: Any]) -> String {
        guard let id, var m = json(message), key(m["id"]) == id, var result = m["result"] as? [String: Any] else { return message }
        result["hostContext"] = ((result["hostContext"] as? [String: Any]) ?? [:]).merging(context) { $1 }
        var capabilities = result["hostCapabilities"] as? [String: Any] ?? [:]
        capabilities["downloadFile"] = [String: Any]()
        result["hostCapabilities"] = capabilities
        m["result"] = result
        return text(m)
    }
    static func json(_ s: String) -> [String: Any]? { (try? JSONSerialization.jsonObject(with: Data(s.utf8))) as? [String: Any] }
    static func text(_ o: [String: Any]) -> String { String(decoding: (try? JSONSerialization.data(withJSONObject: o)) ?? Data("{}".utf8), as: UTF8.self) }
    static func key(_ id: Any?) -> String? { (id as? String).map { "s" + $0 } ?? (id as? NSNumber).map { "n\($0)" } }
}
