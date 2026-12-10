import Foundation

/// The phone's side of the engine's `browser.phone` stream (`packages/core/src/browser/phone.ts`, the messages in
/// `packages/protocol/src/browser.ts`): requests `{id, method, params}` come in, the phone answers `{id, ok, value}` or
/// `{id, ok:false, error:{code, message}}`, and tells `tab.changed`, `tab.closed` and `tab.held`. One JSON message a write;
/// one over 512 KiB is cut into `{part, of, data}` pieces, and what arrives that way is put back together (8 MiB at most).
/// The core says `ready` first on its own (`tab_phone.rs`); this serves what follows.
public actor PhoneBrowserServer {
    public static let frameBytes = 512 * 1024
    public static let messageBytes = 8 * 1024 * 1024

    private let backend: PhoneBrowserBackend
    private let send: @Sendable (String) throws -> Void
    private let computer: String
    private var owners: [String: Any] = [:]
    private var parts: [String] = []
    private var partsOf = 0
    private var partChars = 0
    private var eventTask: Task<Void, Never>?

    /// `send` writes one message (a JSON object) to the computer; `computer` is the name the tabs carry (the phone's own).
    public init(backend: PhoneBrowserBackend, computer: String = "phone", send: @escaping @Sendable (String) throws -> Void) {
        self.backend = backend; self.computer = Self.computerName(computer); self.send = send
    }

    /// Forwards the tabs' changes and holds to the computer, until `stop`.
    public func start() {
        guard eventTask == nil else { return }
        eventTask = Task { [weak self, backend] in
            for await e in await backend.events() {
                guard let self else { return }
                await self.tell(e)
            }
        }
    }
    public func stop() { eventTask?.cancel(); eventTask = nil }

    // MARK: Messages in

    /// One write from the computer: a request, or a piece of one.
    public func receive(_ text: String) async {
        guard let msg = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any] else { return }
        if let part = (msg["part"] as? NSNumber)?.intValue, let of = (msg["of"] as? NSNumber)?.intValue, let data = msg["data"] as? String {
            if part == 0 { parts = []; partsOf = of; partChars = 0 }
            guard of == partsOf, part == parts.count, of > 0, of <= 64 else { parts = []; return }
            partChars += data.count
            guard partChars <= Self.messageBytes else { parts = []; return }
            parts.append(data)
            guard parts.count == partsOf else { return }
            let whole = parts.joined()
            parts = []
            await receive(whole)
            return
        }
        guard let id = (msg["id"] as? NSNumber)?.intValue, let method = msg["method"] as? String else { return }
        let params = msg["params"] as? [String: Any] ?? [:]
        do {
            let value = try await serve(method, params)
            reply(["id": id, "ok": true, "value": value])
        } catch let e as PhoneBrowserError {
            reply(["id": id, "ok": false, "error": ["code": Self.wireCode(e.code), "message": e.message]])
        } catch {
            reply(["id": id, "ok": false, "error": ["code": "app_failed", "message": "\(error.localizedDescription)"]])
        }
    }

    /// A computer's name as the engine takes it: letters, digits and single hyphens, at most 63.
    static func computerName(_ raw: String) -> String {
        var out = ""
        for ch in raw.unicodeScalars {
            if ch.isASCII, CharacterSet.alphanumerics.contains(ch) { out.unicodeScalars.append(ch) }
            else if !out.hasSuffix("-") { out += "-" }
        }
        let trimmed = String(out.drop(while: { $0 == "-" }).prefix(63)).trimmingCharacters(in: CharacterSet(charactersIn: "-"))
        return trimmed.isEmpty ? "phone" : trimmed
    }

    /// The engine knows a fixed set of error codes.
    static func wireCode(_ code: String) -> String {
        switch code {
        case "held", "no_tab", "tab_closed": return code
        case "bad_url": return "url_refused"
        case "secure", "method_refused": return "method_refused"
        default: return "app_failed"
        }
    }

    private func serve(_ method: String, _ p: [String: Any]) async throws -> Any {
        switch method {
        case "tab.list":
            var tabs: [[String: Any]] = []
            for t in await backend.listTabs() { tabs.append(await view(t)) }
            return ["tabs": tabs]
        case "tab.open":
            guard let id = p["id"] as? String, !id.isEmpty else { throw PhoneBrowserError("bad_args", "tab.open needs an id.") }
            owners[id] = p["owner"] ?? ["kind": "user"]
            do {
                let t = try await backend.openTab(id: id, url: p["url"] as? String)
                return await view(t)
            } catch { owners[id] = nil; throw error }
        case "tab.command":
            guard let id = p["id"] as? String, let c = p["command"] as? [String: Any], let kind = c["kind"] as? String else { throw PhoneBrowserError("bad_args", "tab.command needs an id and a command.") }
            return try await command(id, kind, c)
        default:
            throw PhoneBrowserError("method_refused", "\(method) isn't a request the phone's browser serves.")
        }
    }

    private func command(_ id: String, _ kind: String, _ c: [String: Any]) async throws -> Any {
        switch kind {
        case "close":
            try await backend.closeTab(id: id)
            owners[id] = nil
            return NSNull()
        case "navigate":
            guard let url = c["url"] as? String else { throw PhoneBrowserError("bad_args", "navigate needs a url.") }
            _ = try await backend.run(.navigate(url: url), in: id)
            return NSNull()
        case "place":
            // A tab on the phone is shown on the phone's own sheet: nothing to place.
            return NSNull()
        case "screenshot":
            let format = c["format"] as? String ?? "jpeg"
            let png = format == "png"
            guard case .screenshot(let data, let mime, let w, let h) = try await backend.run(.screenshot(png: png, quality: (c["quality"] as? NSNumber)?.intValue), in: id) else { throw PhoneBrowserError("app_failed", "The page could not be photographed.") }
            return ["format": mime == "image/png" ? "png" : "jpeg", "data": data.base64EncodedString(), "width": w, "height": h, "takenAt": Int64(Date().timeIntervalSince1970 * 1000)]
        case "cdp":
            guard let method = c["method"] as? String else { throw PhoneBrowserError("bad_args", "cdp needs a method.") }
            let params = c["params"] as? [String: Any] ?? [:]
            let json = String(decoding: try JSONSerialization.data(withJSONObject: params), as: UTF8.self)
            guard case .json(let out) = try await backend.run(.devtools(method: method, paramsJSON: json), in: id) else { return NSNull() }
            return (try? JSONSerialization.jsonObject(with: Data(out.utf8), options: [.fragmentsAllowed])) ?? NSNull()
        default:
            throw PhoneBrowserError("method_refused", "A tab on the phone can't do \(kind).")
        }
    }

    /// A tab as the engine's `TabView` (`packages/protocol/src/browser.ts`).
    private func view(_ t: PhoneTab) async -> [String: Any] {
        let held = await backend.isHeld(tab: t.id)
        return [
            "id": t.id, "computer": computer, "owner": owners[t.id] ?? ["kind": "user"], "partition": "phone", "url": t.url, "title": t.title,
            "place": "headless", "viewport": ["width": Int(WebKitBrowserBackend.defaultSize.width), "height": Int(WebKitBrowserBackend.defaultSize.height)],
            "loading": t.loading, "heldByUser": held,
        ]
    }

    // MARK: Messages out

    private func tell(_ e: PhoneTabEvent) async {
        switch e {
        case .changed(let t): reply(["ev": "tab.changed", "tab": await view(t)])
        case .closed(let id): owners[id] = nil; reply(["ev": "tab.closed", "id": id, "by": "user"])
        case .held(let id, let held): reply(["ev": "tab.held", "id": id, "held": held])
        }
    }

    private func reply(_ object: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.withoutEscapingSlashes]), let text = String(data: data, encoding: .utf8) else { return }
        for piece in Self.pieces(of: text) { try? send(piece) }
    }

    /// One write, or the pieces of a message over the frame size, cut on character boundaries.
    static func pieces(of text: String) -> [String] {
        guard text.utf8.count > frameBytes else { return [text] }
        let step = frameBytes / 4 - 64
        var chunks: [String] = []
        var from = text.startIndex
        while from < text.endIndex {
            let to = text.index(from, offsetBy: step, limitedBy: text.endIndex) ?? text.endIndex
            chunks.append(String(text[from..<to]))
            from = to
        }
        return chunks.enumerated().map { i, data in
            String(decoding: (try? JSONSerialization.data(withJSONObject: ["part": i, "of": chunks.count, "data": data], options: [.withoutEscapingSlashes])) ?? Data(), as: UTF8.self)
        }
    }
}
