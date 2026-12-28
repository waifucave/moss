import Foundation

/// The phone's side of the engine's `browser.phone` stream (`packages/core/src/browser/phone.ts`, the messages in
/// `packages/protocol/src/browser.ts`): requests `{id, method, params}` come in, the phone answers `{id, ok, value}` or
/// `{id, ok:false, error:{code, message}}`, and tells `tab.changed`, `tab.closed` and `tab.held`. One JSON message a write;
/// one over 512 KiB is cut into `{part, of, data}` pieces, and what arrives that way is put back together (8 MiB at most).
/// The core says `ready` first on its own (`tab_phone.rs`); this serves what follows.
public actor PhoneBrowserServer {
    public static let frameBytes = 512 * 1024
    public static let messageBytes = 8 * 1024 * 1024

    public nonisolated var unownedExecutor: UnownedSerialExecutor { BrowserLane.shared.asUnownedSerialExecutor() }
    private let backend: PhoneBrowserBackend
    private let send: @Sendable (String) throws -> Void
    private let computer: String
    private var owners: [String: Any] = [:]
    private var parts: [String] = []
    private var partsOf = 0
    private var partChars = 0
    private var eventTask: Task<Void, Never>?
    private var foreground = true
    /// The last request of each tab: the next one waits for it, those of other tabs don't.
    private var turns: [String: Task<Void, Never>] = [:]
    /// Tabs asked for whose opening hasn't begun.
    private var asked: Set<String> = []
    /// Which of the computer's streams this is: what an earlier one asked for is answered to nobody.
    private var stream = 0

    /// The link can outlive the window. Ask the engine to check tab.list again when that changes.
    public func inFront(_ front: Bool) {
        guard foreground != front else { return }
        foreground = front
        reply(["ev": "ready", "v": 1])
    }

    /// `send` writes one message (a JSON object) to the computer; `computer` is the name the tabs carry (the phone's own).
    public init(backend: PhoneBrowserBackend, computer: String = "phone", send: @escaping @Sendable (String) throws -> Void) {
        self.backend = backend; self.computer = Self.computerName(computer); self.send = send
    }

    /// Forwards the tabs' changes and holds to the computer, until `stop`.
    public func start() {
        guard eventTask == nil else { return }
        eventTask = Task(executorPreference: BrowserLane.shared) { [weak self, backend] in
            for await e in await backend.events() {
                guard let self else { return }
                await self.tell(e)
            }
        }
    }
    public func stop() { eventTask?.cancel(); eventTask = nil }

    // MARK: Messages in

    /// One write from the computer, and its answer waited for.
    public func receive(_ text: String) async { await take(text)?.value }

    /// One write from the computer: a request, or a piece of one. It is answered in its own time: a tab's requests one after another, in the order they
    /// came, and none waits for another tab. A close waits for nothing: it ends what its tab is still at.
    @discardableResult
    public func take(_ text: String) -> Task<Void, Never>? {
        guard let msg = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any] else { return nil }
        if let part = (msg["part"] as? NSNumber)?.intValue, let of = (msg["of"] as? NSNumber)?.intValue, let data = msg["data"] as? String {
            if part == 0 { parts = []; partsOf = of; partChars = 0 }
            guard of == partsOf, part == parts.count, of > 0, of <= 64 else { parts = []; return nil }
            partChars += data.count
            guard partChars <= Self.messageBytes else { parts = []; return nil }
            parts.append(data)
            guard parts.count == partsOf else { return nil }
            let whole = parts.joined()
            parts = []
            return take(whole)
        }
        guard let id = (msg["id"] as? NSNumber)?.intValue, let method = msg["method"] as? String else { return nil }
        let params = msg["params"] as? [String: Any] ?? [:], tab = params["id"] as? String ?? "", from = stream
        let closes = method == "tab.command" && (params["command"] as? [String: Any])?["kind"] as? String == "close"
        if method == "tab.open" { asked.insert(tab) }
        let before = closes || tab.isEmpty ? nil : turns[tab]
        let turn = Task(executorPreference: BrowserLane.shared) {
            await before?.value
            await self.answer(id, method, params, from: from)
        }
        if !closes, !tab.isEmpty { turns[tab] = turn }
        return turn
    }

    private func answer(_ id: Int, _ method: String, _ params: [String: Any], from: Int) async {
        guard from == stream else { return }
        defer { if method == "tab.open", from == stream, let tab = params["id"] as? String { asked.remove(tab) } }
        guard foreground else {
            reply(["id": id, "ok": false, "error": ["code": "no_app", "message": "Bring the app to the front on the phone to use its browser."]], id: id)
            return
        }
        do {
            let value = try await serve(method, params)
            guard from == stream else { return }
            reply(["id": id, "ok": true, "value": value], id: id)
        } catch let e as PhoneBrowserError {
            guard from == stream else { return }
            reply(["id": id, "ok": false, "error": ["code": Self.wireCode(e.code), "message": e.message]], id: id)
        } catch {
            guard from == stream else { return }
            reply(["id": id, "ok": false, "error": ["code": "app_failed", "message": "\(error.localizedDescription)"]], id: id)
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

    /// The computer's stream is over, or a newer one replaced it: the engine forgets the tabs its bot opened here, so they
    /// are closed, except one the person is holding, which stays as theirs until they close it.
    public func streamEnded() async {
        parts = []; partsOf = 0; partChars = 0
        stream += 1
        turns = [:]; asked = []
        let ids = Array(owners.keys)
        owners = [:]
        await backend.abandon(tabs: ids)
    }

    private func serve(_ method: String, _ p: [String: Any]) async throws -> Any {
        switch method {
        case "tab.list":
            var tabs: [[String: Any]] = []
            // The tabs this computer's bot opened: not one the person is holding as their own.
            for t in await backend.listTabs() where owners[t.id] != nil { tabs.append(await view(t)) }
            return ["tabs": tabs]
        case "tab.open":
            guard let id = p["id"] as? String, !id.isEmpty else { throw PhoneBrowserError("bad_args", "tab.open needs an id.") }
            // It was closed before its turn came.
            guard asked.remove(id) != nil else { throw PhoneBrowserError.closed }
            // A failed open (a duplicate id among them) leaves what was there as it was.
            let previous = owners[id], from = stream
            owners[id] = p["owner"] ?? ["kind": "user"]
            do {
                let t = try await backend.openTab(id: id, url: p["url"] as? String)
                // Closed, or its stream over, while it was on its way.
                guard from == stream, owners[id] != nil else {
                    await backend.abandon(tabs: [id])
                    throw PhoneBrowserError.closed
                }
                return await view(t)
            } catch { if from == stream { owners[id] = previous }; throw error }
        case "tab.command":
            guard let id = p["id"] as? String, let c = p["command"] as? [String: Any], let kind = c["kind"] as? String else { throw PhoneBrowserError("bad_args", "tab.command needs an id and a command.") }
            return try await command(id, kind, c)
        default:
            throw PhoneBrowserError("method_refused", "\(method) isn't a request the phone's browser serves.")
        }
    }

    private func command(_ id: String, _ kind: String, _ c: [String: Any]) async throws -> Any {
        if kind == "close", owners[id] == nil, asked.remove(id) != nil { return NSNull() }
        // Only a tab this computer's bot opened on this stream: one the person adopted (or opened) is never reachable, even after
        // they give it back.
        guard owners[id] != nil else { throw PhoneBrowserError.noTab(id) }
        switch kind {
        case "close":
            // The answer is all the engine needs of a close it asked for: the tab is let go first, so the backend's own closed
            // event is not echoed back as if the person had closed it.
            let owner = owners[id]
            owners[id] = nil
            do { try await backend.closeTab(id: id) } catch { owners[id] = owner; throw error }
            turns[id] = nil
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
            "id": t.id, "computer": computer, "owner": owners[t.id] ?? ["kind": "user"], "partition": "phone", "url": t.url.isEmpty ? "about:blank" : t.url, "title": t.title,
            "place": "headless", "viewport": ["width": Int(WebKitBrowserBackend.defaultSize.width), "height": Int(WebKitBrowserBackend.defaultSize.height)],
            "loading": t.loading, "heldByUser": held,
        ]
    }

    // MARK: Messages out

    private func tell(_ e: PhoneTabEvent) async {
        switch e {
        // A tab the computer's bot didn't open (the person's own now) is not the computer's to hear of.
        case .changed(let t): if owners[t.id] != nil { reply(["ev": "tab.changed", "tab": await view(t)]) }
        case .closed(let id):
            // Only a tab the computer knows is told of; one it was told to close, or let go, is gone from it already.
            if owners[id] != nil { owners[id] = nil; reply(["ev": "tab.closed", "id": id, "by": "user"]) }
        case .held(let id, let held): if owners[id] != nil { reply(["ev": "tab.held", "id": id, "held": held]) }
        }
    }

    /// Sends a message, in pieces when it is over the frame size. `id` names the request it answers: an answer that is too
    /// large to send, or whose pieces didn't all go, is replaced by a plain error answer, so the bot doesn't wait out its ask.
    func reply(_ object: [String: Any], id: Int? = nil) {
        guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.withoutEscapingSlashes]), let text = String(data: data, encoding: .utf8) else { return }
        guard let pieces = Self.pieces(of: text) else {
            if let id { try? send(Self.errorAnswer(id: id, "The answer was too large for the phone to send.")) }
            return
        }
        for piece in pieces {
            do { try send(piece) } catch {
                // Parts go one after another, never mixed with another message: a failed one ends the answer with an error.
                if pieces.count > 1, let id { try? send(Self.errorAnswer(id: id, "The phone couldn't send the whole answer.")) }
                return
            }
        }
    }

    static func errorAnswer(id: Int, _ message: String) -> String {
        let data = (try? JSONSerialization.data(withJSONObject: ["id": id, "ok": false, "error": ["code": "app_failed", "message": message]] as [String: Any], options: [.withoutEscapingSlashes])) ?? Data()
        return String(decoding: data, as: UTF8.self)
    }

    /// What one scalar costs inside a JSON string: its UTF-8 bytes, or its escape.
    private static func jsonCost(_ s: Unicode.Scalar) -> Int {
        switch s.value {
        case 0x22, 0x5C: return 2
        case 0..<0x20, 0x2028, 0x2029: return 6
        default: return s.utf8.count
        }
    }

    /// One write, or the pieces of a message over the frame size: each piece at most `frameBytes` as written, cut at Unicode
    /// scalars by the bytes they take (never by Characters: a cluster can be many bytes). Nil when the message is over
    /// `messageBytes`, or would need more than 64 pieces.
    static func pieces(of text: String) -> [String]? {
        let size = text.utf8.count
        if size <= frameBytes { return [text] }
        if size > messageBytes { return nil }
        // The envelope `{"part":63,"of":64,"data":""}` is well under this.
        let limit = frameBytes - 128
        var chunks: [String] = []
        var current = String.UnicodeScalarView()
        var cost = 0
        for scalar in text.unicodeScalars {
            let c = jsonCost(scalar)
            if cost + c > limit { chunks.append(String(current)); current = String.UnicodeScalarView(); cost = 0 }
            current.append(scalar)
            cost += c
        }
        if !current.isEmpty { chunks.append(String(current)) }
        guard chunks.count <= 64 else { return nil }
        return chunks.enumerated().map { i, data in
            String(decoding: (try? JSONSerialization.data(withJSONObject: ["part": i, "of": chunks.count, "data": data], options: [.withoutEscapingSlashes])) ?? Data(), as: UTF8.self)
        }
    }
}
