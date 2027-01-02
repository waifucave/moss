import OSLog
import SwiftUI
import WebKit

private let steps = Logger(subsystem: Bundle.main.bundleIdentifier ?? "com.waifucave.moss.phone", category: "character")

/// How loud a bot's voice is as this phone plays it: her mouth follows it. Nothing of the sound itself.
struct VoiceLevel: Encodable, Equatable, Sendable { var t: Double, rms: Double, centroid: Double }
@MainActor
final class VoiceLevels {
    static let shared = VoiceLevels()
    private var hearers: [UUID: (String, [VoiceLevel], Bool) -> Void] = [:]
    func hear(_ f: @escaping (String, [VoiceLevel], Bool) -> Void) -> UUID { let id = UUID(); hearers[id] = f; return id }
    func leave(_ id: UUID) { hearers[id] = nil }
    func say(_ session: String, _ levels: [VoiceLevel], cut: Bool = false) { for f in hearers.values { f(session, levels, cut) } }

    /// The loudness and brightness of a stretch of 16-bit sound that begins `ahead` seconds from now, one level each 512 samples (about 21 ms at 24 kHz):
    /// what MOSS Voice's own player measures on a computer.
    nonisolated static func measure(_ pcm: Data, rate: Double, ahead: Double, now: Date = Date()) -> [VoiceLevel] {
        let count = pcm.count / 2, step = 512, start = (now.timeIntervalSince1970 + ahead) * 1000
        return pcm.withUnsafeBytes { raw in
            stride(from: 0, to: count - count % step, by: step).map { at in
                var sum = 0.0, crossings = 0, last = 0.0
                for i in at..<(at + step) {
                    let v = Double(Int16(littleEndian: raw.loadUnaligned(fromByteOffset: i * 2, as: Int16.self))) / 32768
                    sum += v * v
                    if i > at, (v >= 0) != (last >= 0) { crossings += 1 }
                    last = v
                }
                return VoiceLevel(t: (start + Double(at) / rate * 1000).rounded(), rms: min(1, (sum / Double(step)).squareRoot()), centroid: Double(crossings) * rate / Double(2 * step))
            }
        }
    }
}

/// A bot's character at the top of its chat: read from the environment, kept here by its files' hashes, and drawn by the page the environment brings, in a
/// web view with no network that knows nothing but her files. The bot's face stands until she does, and wherever she can't.
@MainActor @Observable
final class BotFigureModel: NSObject {
    enum State: Equatable {
        /// None is known: the bot has none, the environment is older, or it can't be asked now.
        case none
        /// A large download on mobile data waits for the person's word.
        case asks(name: String, size: Int64)
        case coming(Double)
        /// Her files are here and the page begins.
        case begins
        case stands
        /// She can't be drawn here: the face stays.
        case failed
        /// Here, but nothing moves now: her picture stands.
        case rests
    }
    /// What holds her still or away now. `calm`: less motion is asked for, so she stands still, and her expression, a slow blink and her mouth stay.
    /// `still`: nothing at all moves (a test's screen).
    struct Rest: Equatable { var hidden = false, saves = false, still = false, calm = false }
    private(set) var state = State.none
    private(set) var web: WKWebView?
    /// Whether her page draws nothing now.
    private(set) var paused = false

    /// What stands in her circle now, for the bot's row in the side panel: a copy of the one drawing, ten a second while a row asks for them.
    private(set) var small: UIImage?
    @ObservationIgnored private var rows = 0
    @ObservationIgnored private var copied: [(took: Double, bytes: Int)] = []

    /// Whose place it is now, for who can't see her.
    var standing: String? { state == .stands ? figure?.name : nil }

    @ObservationIgnored let bot: Bot
    @ObservationIgnored private let client: any EngineClient
    @ObservationIgnored var metered: () async -> Bool = FetchedFiles.metered
    @ObservationIgnored var memory: () -> UInt64 = { ProcessInfo.processInfo.physicalMemory }
    @ObservationIgnored private(set) var figure: BotFigure?
    @ObservationIgnored private var rest = Rest()
    /// What the chat asks for, and whether a page lies over her place.
    @ObservationIgnored private var asked = Rest()
    @ObservationIgnored private var covered = false
    @ObservationIgnored private var places = 0
    @ObservationIgnored private var mood = "idle"
    @ObservationIgnored private var dark = false
    @ObservationIgnored private var job: Task<Void, Never>?
    @ObservationIgnored private var voice: UUID?
    @ObservationIgnored private var late: Task<Void, Never>?
    @ObservationIgnored private var ready = false
    @ObservationIgnored private var server: FigureServer?
    @ObservationIgnored private var turn = 0
    @ObservationIgnored private var warned: (any NSObjectProtocol)?

    /// Past so much on mobile data the person is asked first; under it she comes by herself.
    static let asksFrom: Int64 = 3 * 1024 * 1024
    /// Under so much memory her textures and the page don't fit beside the app: the picture stands. (Her textures are held to 64 MB, see the page.)
    static let leastMemory: UInt64 = 3 * 1024 * 1024 * 1024
    /// How long the page has to show her: a little over the minute it gives a model to load.
    static var patience: Duration = .seconds(65)
    private static let answered = "figureOnMobileData"

    init(bot: Bot, client: any EngineClient) { self.bot = bot; self.client = client; super.init() }

    /// Asks for her and brings what is missing. Again at each opening of the chat, and when her record changed.
    func open() {
        job?.cancel()
        turn += 1
        let now = turn
        job = Task { [weak self] in await self?.bring(now) }
    }

    private func bring(_ now: Int) async {
        // Power is saved: nothing is fetched and nothing moves. Her picture stands, and she comes when that is over.
        if rest.saves { if state != .stands { state = .rests }; return }
        guard memory() >= Self.leastMemory else { state = .rests; return }
        let found: BotFigure?
        do { found = try await client.host(.figure(of: bot.id)) } catch {
            if now == turn, !(error is CancellationError), figure == nil { state = .none }
            return
        }
        guard now == turn, !Task.isCancelled else { return }
        guard let found else { drop(); figure = nil; state = .none; return }
        if found == figure, [.begins, .stands].contains(state) { return }
        if found != figure { drop(); figure = found }
        let parts = Dictionary(found.parts.map { ($0.sha256, $0) }, uniquingKeysWith: { a, _ in a }).values.sorted { $0.size < $1.size }
        let missing = await Task.detached { parts.filter { FigureFiles.at($0.sha256) == nil } }.value
        guard now == turn, !Task.isCancelled else { return }
        let left = missing.reduce(0) { $0 + $1.size }
        if left > Self.asksFrom, await metered() {
            guard now == turn else { return }
            switch Self.word(on: found) {
            case true?: break
            case false?: state = .rests; return
            case nil: state = .asks(name: found.name, size: left); return
            }
        }
        await fetch(found, missing, left, now)
    }

    private static func key(_ f: BotFigure) -> String { f.files.map(\.sha256).sorted().joined().steadyHash }
    /// What the person said of this very character on mobile data: asked once.
    private static func word(on f: BotFigure) -> Bool? { (UserDefaults.standard.dictionary(forKey: answered) as? [String: Bool])?[key(f)] }
    func decide(_ yes: Bool) {
        guard case .asks = state, let figure else { return }
        var all = (UserDefaults.standard.dictionary(forKey: Self.answered) as? [String: Bool]) ?? [:]
        if all.count > 50 { all = [:] }
        all[Self.key(figure)] = yes
        UserDefaults.standard.set(all, forKey: Self.answered)
        if yes { open() } else { state = .rests }
    }

    private func fetch(_ f: BotFigure, _ missing: [BotFigure.File], _ left: Int64, _ now: Int) async {
        if !missing.isEmpty {
            state = .coming(0)
            let client = client, bot = bot.id
            var got: Int64 = 0
            do {
                for file in missing {
                    try await FigureFiles.fetch(file, piece: { try await client.host(.figurePiece(of: bot, sha256: file.sha256, from: $0)) }) { got += Int64($0) }
                    guard now == turn else { return }
                    state = .coming(min(1, Double(got) / Double(max(1, left))))
                }
            } catch {
                guard now == turn, !(error is CancellationError) else { return }
                // What came whole stays: the next opening goes on from there.
                steps.notice("her files didn't come")
                figure = nil
                state = .failed
                return
            }
        }
        guard now == turn, !Task.isCancelled else { return }
        let used = Set(f.parts.map(\.sha256))
        Task.detached { FigureFiles.keep(used) }
        await show(f, now)
    }

    private func show(_ f: BotFigure, _ now: Int) async {
        guard let rules = try? await FigureServer.rules(), now == turn, web == nil else { return }
        let server = FigureServer(f)
        let c = WKWebViewConfiguration()
        c.websiteDataStore = .nonPersistent()
        c.setURLSchemeHandler(server, forURLScheme: FigureServer.scheme)
        c.userContentController.add(rules)
        c.userContentController.add(Relay(self), name: "figure")
        c.preferences.javaScriptCanOpenWindowsAutomatically = false
        let web = WKWebView(frame: CGRect(x: 0, y: 0, width: BotTopBar.faceSize, height: BotTopBar.faceSize), configuration: c)
        web.isOpaque = false
        web.backgroundColor = .clear
        web.scrollView.backgroundColor = .clear
        web.scrollView.isScrollEnabled = false
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.isUserInteractionEnabled = false
        web.isAccessibilityElement = false
        web.accessibilityElementsHidden = true
        web.navigationDelegate = self
        web.uiDelegate = self
        self.server = server
        self.web = web
        ready = false
        state = .begins
        warned = NotificationCenter.default.addObserver(forName: UIApplication.didReceiveMemoryWarningNotification, object: nil, queue: .main) { [weak self] _ in
            // Her picture stands until the chat is opened again.
            MainActor.assumeIsolated { steps.notice("the phone is short of memory: her picture stands"); self?.end(.rests) }
        }
        steps.notice("her page is asked for")
        web.load(URLRequest(url: server.start))
        late = Task { [weak self] in
            // (While nobody sees her the page gets no frames: that time doesn't count against her.)
            repeat { try? await Task.sleep(for: Self.patience) } while !Task.isCancelled && self?.state == .begins && self?.rest.hidden == true
            guard !Task.isCancelled, let self, self.state == .begins else { return }
            steps.notice("the page didn't show her in time")
            self.end(.failed)
        }
    }

    private func end(_ state: State) { drop(); self.state = state }
    /// Her web view goes; her files stay.
    private func drop() {
        late?.cancel(); late = nil
        if let voice { VoiceLevels.shared.leave(voice) }
        if let warned { NotificationCenter.default.removeObserver(warned) }
        voice = nil; warned = nil
        web?.stopLoading()
        web?.configuration.userContentController.removeAllScriptMessageHandlers()
        web = nil; server = nil; ready = false; small = nil
    }
    /// The chat was left.
    func close() { turn += 1; job?.cancel(); job = nil; drop(); figure = nil; if state != .failed { state = .none } }

    func moves(as mood: String) { guard self.mood != mood else { return }; self.mood = mood; say(["type": "mood", "mood": mood]) }
    func themed(dark: Bool) { guard self.dark != dark else { return }; self.dark = dark; say(["type": "dark", "dark": dark]) }
    /// Nobody sees her, or nothing at all is to move: the page stops at the picture she stands in. While power is saved she goes, and her picture stands.
    func rests(_ rest: Rest) { asked = rest; settles() }
    /// A page lies over her place, or doesn't any more. Her place says it here itself: a page over the whole screen takes the chat out of its window, and what is in none
    /// isn't brought up to date, so that a state of the chat's views would tell her too late or not at all.
    /// (The place she stands in now, `placed`: as the chat's top is made anew the older place leaves its window after the newer one has her, and says it is covered.)
    func covers(_ covered: Bool, at place: Int) {
        guard place == places else { return }
        self.covered = covered
        settles()
    }
    /// She stands in another place from now on, and nothing lies over it that is known.
    func placed() -> Int { places += 1; covered = false; settles(); return places }
    private func settles() {
        var rest = asked
        rest.hidden = rest.hidden || covered
        guard self.rest != rest else { return }
        let was = self.rest
        self.rest = rest
        let paused = rest.hidden || rest.saves || rest.still
        if self.paused != paused { self.paused = paused; say(["type": "paused", "paused": paused]) }
        if was.calm != rest.calm { say(["type": "calm", "calm": rest.calm]) }
        // Where nothing is to move, or little, the still picture stands in the panel.
        if rest.still || rest.calm { small = nil }
        if rest.saves, !was.saves { turn += 1; job?.cancel(); if web != nil || state != .none { end(.rests) } }
        if !rest.saves, was.saves { open() }
    }

    /// A row shows her too, or doesn't any more.
    func row(shows: Bool) {
        let was = rows > 0
        rows = max(0, rows + (shows ? 1 : -1))
        if was != (rows > 0) { say(["type": "small", "on": rows > 0]) }
    }

    private func say(_ message: [String: Any]) {
        guard ready else { return }
        web?.callAsyncJavaScript("mossFigure(m)", arguments: ["m": PageRules.text(message)], in: nil, in: .page) { _ in }
    }

    fileprivate func heard(_ text: String) {
        guard let m = PageRules.json(text), let type = m["type"] as? String, let figure else { return }
        switch type {
        case "ready":
            guard !ready, let server else { return }
            ready = true
            say(["type": "start", "bot": bot.id, "name": figure.name, "src": server.address(of: figure.main), "about": PageRules.json(figure.about) ?? [:],
                 "language": Locale.current.language.languageCode?.identifier ?? "en", "dark": dark, "mood": mood, "paused": paused, "calm": rest.calm])
            if rows > 0 { say(["type": "small", "on": true]) }
            voice = VoiceLevels.shared.hear { [weak self] session, levels, cut in
                guard let self, session == self.bot.mainSession, self.state == .stands else { return }
                self.say(["type": "speech", "frames": levels.map { ["t": $0.t, "rms": $0.rms, "centroid": $0.centroid] }, "cut": cut])
            }
        case "stands":
            guard ready else { return }
            late?.cancel()
            if m["stands"] as? Bool == true { state = .stands; steps.notice("she stands") } else { steps.notice("the page can't draw her"); end(.failed) }
        case "note": steps.notice("note \(m["note"] as? String ?? "", privacy: .public) heard \(String(format: "%.2f", Date().timeIntervalSince1970.truncatingRemainder(dividingBy: 1000)), privacy: .public)")
        case "small":
            guard state == .stands, rows > 0, !rest.still, !rest.calm, let text = m["picture"] as? String, let picture = BotPortraits.read(text) else { return }
            small = picture
            // (What a copy costs, once for each character shown.)
            if copied.count < 30, let took = m["took"] as? Double {
                copied.append((took, text.utf8.count))
                if copied.count == 30 {
                    let ms = copied.reduce(0) { $0 + $1.took } / 30, bytes = copied.reduce(0) { $0 + $1.bytes } / 30
                    steps.notice("a copy for the panel: \(ms, format: .fixed(precision: 2)) ms, \(bytes) bytes")
                }
            }
        default: break
        }
    }

    private final class Relay: NSObject, WKScriptMessageHandler {
        weak var model: BotFigureModel?
        init(_ model: BotFigureModel) { self.model = model }
        func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
            guard m.frameInfo.isMainFrame, m.webView === model?.web, let text = m.body as? String, text.utf8.count < 2 * BotPortraits.most else { return }
            model?.heard(text)
        }
    }
}

private extension String {
    /// The same at each start, which `hashValue` is not.
    var steadyHash: String { String(utf8.reduce(UInt64(14_695_981_039_346_656_037)) { ($0 ^ UInt64($1)) &* 1_099_511_628_211 }, radix: 16) }
}

extension BotFigureModel: WKNavigationDelegate, WKUIDelegate {
    func webView(_ w: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        action.targetFrame?.isMainFrame == true && !action.shouldPerformDownload && action.request.url == server?.start ? .allow : .cancel
    }
    /// The system ended the page (memory, mostly): the face stays until the chat is opened again.
    func webViewWebContentProcessDidTerminate(_ w: WKWebView) { steps.notice("the web view's program ended"); end(.failed) }
    func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError error: any Error) { steps.notice("her page didn't load"); end(.failed) }
    func webView(_ w: WKWebView, decideMediaCapturePermissionsFor origin: WKSecurityOrigin, initiatedBy frame: WKFrameInfo, type: WKMediaCaptureType) async -> WKPermissionDecision { .deny }
}

/// Answers the page: our own document, the one module that draws, and her files, each from this phone's copy. Nothing else has an address.
final class FigureServer: NSObject, WKURLSchemeHandler, @unchecked Sendable {
    static let scheme = "moss-figure"
    private let id = UUID().uuidString.lowercased(), nonce = UUID().uuidString
    private let page: String, files: [String: BotFigure.File]
    @MainActor private var live: Set<ObjectIdentifier> = []
    var start: URL { URL(string: "\(Self.scheme)://\(id)/")! }

    init(_ f: BotFigure) { page = f.page.sha256; files = Dictionary(f.files.map { ($0.path, $0) }, uniquingKeysWith: { a, _ in a }) }

    /// Where the page asks for one of her files.
    func address(of path: String) -> String {
        "/c/" + path.split(separator: "/").map { $0.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(.init(charactersIn: "-._~"))) ?? "" }.joined(separator: "/")
    }
    /// Only the module with this document's nonce runs; her files are data whatever they say they are. No address but this scheme's is reached.
    var policy: String {
        "default-src 'none'; script-src 'nonce-\(nonce)' 'wasm-unsafe-eval'; worker-src blob:; style-src 'unsafe-inline'; connect-src \(Self.scheme): blob: data:; "
            + "img-src \(Self.scheme): blob: data:; base-uri 'none'; form-action 'none'; object-src 'none'"
    }
    var document: String {
        """
        <!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark">
        <div id="moss-root"></div><script type="module" nonce="\(nonce)" src="/page.js"></script>
        """
    }

    /// What an address answers: nil, nothing is there.
    func answer(_ path: String) -> (media: String, bytes: Data)? {
        if path == "/" { return ("text/html; charset=utf-8", Data(document.utf8)) }
        if path == "/page.js" { return FigureFiles.at(page).flatMap { try? Data(contentsOf: $0, options: .mappedIfSafe) }.map { ("text/javascript; charset=utf-8", $0) } }
        guard path.hasPrefix("/c/"), let file = files[String(path.dropFirst(3))], let url = FigureFiles.at(file.sha256),
              let bytes = try? Data(contentsOf: url, options: .mappedIfSafe) else { return nil }
        return (file.media, bytes)
    }

    @MainActor func webView(_ w: WKWebView, start task: any WKURLSchemeTask) {
        guard let url = task.request.url, url.host() == id else { return task.didFailWithError(URLError(.fileDoesNotExist)) }
        let key = ObjectIdentifier(task), path = url.path(percentEncoded: false), first = path == "/"
        live.insert(key)
        Task {
            let got = await Task.detached { self.answer(path) }.value
            guard self.live.remove(key) != nil else { return }
            var headers = PageRules.headers
            headers["Content-Type"] = got?.media ?? "text/plain"
            headers["Content-Length"] = String(got?.bytes.count ?? 0)
            if first { headers["Content-Security-Policy"] = self.policy }
            task.didReceive(HTTPURLResponse(url: url, statusCode: got == nil ? 404 : 200, httpVersion: "HTTP/1.1", headerFields: headers)!)
            task.didReceive(got?.bytes ?? Data())
            task.didFinish()
        }
    }
    @MainActor func webView(_ w: WKWebView, stop task: any WKURLSchemeTask) { live.remove(ObjectIdentifier(task)) }

    /// The system's own block list beside the page's policy: this scheme, and what the page makes itself.
    @MainActor static func rules() async throws -> WKContentRuleList {
        let folder = FileManager.default.temporaryDirectory.appending(path: "figure-rules-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        guard let store = WKContentRuleListStore(url: folder), let list = try await store.compileContentRuleList(forIdentifier: "figure", encodedContentRuleList: blockList) else { throw CocoaError(.featureUnsupported) }
        return list
    }
    static let blockList = PageRules.blocks(but: ["^\(scheme):", "^data:", "^blob:"])
}
