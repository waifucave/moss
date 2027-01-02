import OSLog
import SwiftUI
import WebKit

/// How far a page came, for whoever reads why its place stays empty: the stages only, never whose it is or what it says.
private let steps = Logger(subsystem: Bundle.main.bundleIdentifier ?? "com.waifucave.moss.phone", category: "page")

/// One open page in a web view of its own: a store that keeps nothing, no camera, microphone or place, no way out, and only the hosts it declared. What it
/// says goes to the engine, which judges it. A link or a message of its counts only after the person's touch or key in it, which the app saw.
@MainActor @Observable
final class OpenPageModel: NSObject {
    enum State { case waiting, shown, gone }
    private(set) var state = State.waiting
    private(set) var height: CGFloat
    /// The system's web view is up: it ran our document and asked for the page. What comes after is ours and the page's.
    private(set) var up = false
    /// Whose page it is, once it opened.
    var from: String { page?.from ?? "" }
    private(set) var web: PressedWebView?
    @ObservationIgnored private let id = UUID().uuidString.lowercased()
    @ObservationIgnored private var page: ConnectorPage?
    @ObservationIgnored private var dark = false
    @ObservationIgnored private var started = false
    @ObservationIgnored private var sampling = false
    @ObservationIgnored private var generation = UUID()
    @ObservationIgnored weak var owner: ConnectorPages?
    var canGrow = false
    var larger = false
    var review: PageReview?
    private var size = CGSize.zero
    func resize(_ size: CGSize) { if self.size != size { self.size = size; changed() } }
    func expand(_ value: Bool) {
        guard !value || canGrow else { return }
        larger = value
        owner?.expanded = value ? self : nil
        changed()
    }
    @ObservationIgnored private var begun = false
    @ObservationIgnored private let ask: (String, Bool) async throws -> ConnectorPageReply
    @ObservationIgnored private let read: () async throws -> ConnectorPage
    @ObservationIgnored var open: (URL) -> Void = { _ in }
    /// It stands on the screen now: it isn't put away then.
    @ObservationIgnored var inSight = false

    init(height: CGFloat = 96, read: @escaping () async throws -> ConnectorPage, ask: @escaping (String, Bool) async throws -> ConnectorPageReply) { self.height = height; self.read = read; self.ask = ask }

    /// Its web view goes; its place and height stay.
    func close() { generation = UUID(); review = nil; if larger { expand(false) }; web?.stopLoading(); web = nil; started = false; begun = false; up = false; if state == .shown { state = .waiting } }

    func start(dark: Bool) async {
        themed(dark: dark)
        guard !begun || state == .gone else { return }
        begun = true
        let current = generation
        state = .waiting
        steps.notice("begun")
        do {
            let page = try await read()
            steps.notice("read")
            let rules = try await Self.rules(page.csp)
            steps.notice("its hosts are known")
            guard current == generation else { return }
            self.page = page
            canGrow = page.modes?.contains("fullscreen") == true
            let c = WKWebViewConfiguration()
            c.websiteDataStore = .nonPersistent()
            c.setURLSchemeHandler(self, forURLScheme: PageRules.scheme)
            c.userContentController.add(rules)
            c.userContentController.add(Relay(self), name: "page")
            c.preferences.javaScriptCanOpenWindowsAutomatically = false
            let web = PressedWebView(frame: .zero, configuration: c)
            web.isOpaque = false
            web.backgroundColor = .clear
            web.scrollView.backgroundColor = .clear
            web.scrollView.isScrollEnabled = false
            web.scrollView.contentInsetAdjustmentBehavior = .never
            web.navigationDelegate = self
            web.uiDelegate = self
            self.web = web
            web.load(URLRequest(url: URL(string: "\(PageRules.scheme)://\(id)/")!))
            state = .shown
            steps.notice("shown, its web view asked to load")
        } catch {
            guard current == generation else { return }
            if error is CancellationError { begun = false; steps.notice("cancelled") }
            else { state = .gone; steps.notice("gone") }
        }
    }

    /// The system's block list for this page. Its files lie in a folder of their own only while it is made.
    private static func rules(_ csp: String) async throws -> WKContentRuleList {
        let folder = FileManager.default.temporaryDirectory.appending(path: "page-rules-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        guard let store = WKContentRuleListStore(url: folder), let list = try await store.compileContentRuleList(forIdentifier: "page", encodedContentRuleList: PageRules.blockList(csp)) else { throw CocoaError(.featureUnsupported) }
        return list
    }

    func themed(dark: Bool) {
        guard self.dark != dark else { return }
        self.dark = dark
        changed()
    }
    private func changed() {
        if started { say(PageRules.text(["jsonrpc": "2.0", "method": "ui/notifications/host-context-changed", "params": context])) }
    }
    private var context: [String: Any] {
        ["theme": dark ? "dark" : "light", "platform": "mobile", "styles": ["variables": PagePalette.variables(dark)],
         "displayMode": larger ? "fullscreen" : "inline", "availableDisplayModes": canGrow ? ["inline", "fullscreen"] : ["inline"], "locale": Locale.current.identifier(.bcp47), "timeZone": TimeZone.current.identifier,
         "containerDimensions": ["width": Int(size.width), (larger ? "height" : "maxHeight"): Int(larger ? size.height : page?.maxHeight ?? 1_200)]]
    }

    private func say(_ message: String) { web?.callAsyncJavaScript("mossSay(m)", arguments: ["m": message], in: nil, in: .page) { _ in } }

    fileprivate func heard(_ message: String) {
        guard var m = PageRules.json(message), let method = m["method"] as? String else { return }
        var params = m["params"] as? [String: Any] ?? [:]
        let wantsLarge = method == "ui/request-display-mode" && params["mode"] as? String == "fullscreen" && !larger
        let needsPress = wantsLarge || ["ui/message", "ui/open-link", "ui/download-file", "sampling/createMessage"].contains(method)
        let pressed = needsPress && web?.takePress() == true
        if method == "ui/initialize" {
            generation = UUID()
            started = false; sampling = false; review = nil
            let caps = params["appCapabilities"] as? [String: Any]
            canGrow = (page?.modes ?? caps?["availableDisplayModes"] as? [String] ?? []).contains("fullscreen")
            if !canGrow && larger { expand(false) }
            params["mossConfirmsSampling"] = !from.isEmpty
            m["params"] = params
        }
        let current = generation
        let id = m["id"]
        if method == "ui/download-file" || method == "sampling/createMessage" || method == "ui/request-display-mode" {
            guard let id, PageRules.key(id) != nil else { return }
            if method == "ui/request-display-mode" {
                if wantsLarge && pressed && started { expand(true) }
                if params["mode"] as? String == "inline" && larger { expand(false) }
                say(PageRules.text(["jsonrpc": "2.0", "id": id, "result": ["mode": larger ? "fullscreen" : "inline"]]))
                return
            }
            let allowed = pressed && started && review == nil && (inSight || larger)
            if method == "ui/download-file" {
                guard allowed, let file = PageFile(params) else { saved(id, false); return }
                review = PageReview(from: from, file: file) { [weak self] yes in
                    guard let self, self.generation == current else { return }
                    self.review = nil; self.saved(id, yes)
                }
            } else {
                guard allowed, sampling, !from.isEmpty, let question = PageRules.question(params) else { refused(id); return }
                review = PageReview(from: from, question: question) { [weak self] yes in
                    guard let self, self.generation == current else { return }
                    self.review = nil
                    if yes && (self.inSight || self.larger) { self.forward(message, method, id, true) }
                    else { self.refused(id) }
                }
            }
            return
        }
        forward(method == "ui/initialize" ? PageRules.text(m) : message, method, id, pressed)
    }

    private func saved(_ id: Any, _ success: Bool) {
        say(PageRules.text(["jsonrpc": "2.0", "id": id, "result": success ? [:] : ["isError": true]]))
    }
    private func refused(_ id: Any) {
        say(PageRules.text(["jsonrpc": "2.0", "id": id, "error": ["code": -32000, "message": "The request wasn't completed."]]))
    }

    private func forward(_ message: String, _ method: String, _ id: Any?, _ pressed: Bool) {
        let current = generation
        Task {
            let reply = try? await ask(message, pressed)
            guard current == generation else { return }
            guard let r = reply else { if let id { refused(id) }; return }
            for x in r.messages {
                let key = method == "ui/initialize" ? PageRules.key(id) : nil
                if let key, let answer = PageRules.json(x), PageRules.key(answer["id"]) == key,
                   let result = answer["result"] as? [String: Any], let caps = result["hostCapabilities"] as? [String: Any] {
                    sampling = caps["sampling"] is [String: Any]
                }
                say(PageRules.placed(x, startedBy: key, context))
            }
            if method == "ui/notifications/initialized" { started = true; changed(); steps.notice("the page has started") }
            if !larger, let h = r.height, h > 0 { height = max(48, min(h, page?.maxHeight ?? 1_200)) }
            if pressed, method == "ui/open-link", let link = r.openLink { open(link) }
        }
    }

    /// Only our own outer document is heard: the page in it has a handler of this name too, and what it sends there goes nowhere.
    private final class Relay: NSObject, WKScriptMessageHandler {
        weak var model: OpenPageModel?
        init(_ model: OpenPageModel) { self.model = model }
        func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
            guard m.frameInfo.isMainFrame, let text = m.body as? String else { return }
            guard m.webView === model?.web else { return }
            model?.heard(text)
        }
    }
}

extension OpenPageModel: WKURLSchemeHandler {
    func webView(_ w: WKWebView, start task: any WKURLSchemeTask) {
        guard let url = task.request.url, url.host == id, let page, url.path == "/" || url.path == "/view" else { return task.didFailWithError(URLError(.fileDoesNotExist)) }
        let outer = url.path == "/"
        if !outer { up = true }
        steps.notice("the web view asks for \(outer ? "our document" : "the page", privacy: .public)")
        var headers = PageRules.headers
        headers["Content-Type"] = "text/html; charset=utf-8"
        headers["Content-Security-Policy"] = outer ? PageRules.outerPolicy : page.csp
        task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!)
        task.didReceive(Data((outer ? PageRules.outer(id) : page.html).utf8))
        task.didFinish()
    }
    func webView(_ w: WKWebView, stop task: any WKURLSchemeTask) {}
}

extension OpenPageModel: WKNavigationDelegate, WKUIDelegate {
    func webView(_ w: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let frame = action.targetFrame, !action.shouldPerformDownload else { return .cancel }
        return PageRules.mayGo(to: action.request.url, id: id, main: frame.isMainFrame, from: frame.request.url) ? .allow : .cancel
    }
    func webViewWebContentProcessDidTerminate(_ w: WKWebView) { started = false; steps.notice("the web view's program ended"); w.reload() }
    func webView(_ w: WKWebView, decideMediaCapturePermissionsFor origin: WKSecurityOrigin, initiatedBy frame: WKFrameInfo, type: WKMediaCaptureType) async -> WKPermissionDecision { .deny }
}

/// A web view that knows when the person touched it or pressed a key in it. One press pays for one message.
final class PressedWebView: WKWebView, UIGestureRecognizerDelegate {
    private var pressedAt: TimeInterval?
    override init(frame: CGRect, configuration: WKWebViewConfiguration) {
        super.init(frame: frame, configuration: configuration)
        let touch = UILongPressGestureRecognizer(target: self, action: #selector(touched))
        touch.minimumPressDuration = 0
        touch.cancelsTouchesInView = false
        touch.delaysTouchesEnded = false
        touch.delegate = self
        addGestureRecognizer(touch)
    }
    @available(*, unavailable) required init?(coder: NSCoder) { fatalError("not from a file") }
    @objc private func touched(_ g: UIGestureRecognizer) { if g.state == .began { pressedAt = ProcessInfo.processInfo.systemUptime } }
    func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) { if presses.contains(where: { $0.key != nil }) { pressedAt = ProcessInfo.processInfo.systemUptime }; super.pressesBegan(presses, with: event) }
    func takePress() -> Bool { defer { pressedAt = nil }; return pressedAt.map { ProcessInfo.processInfo.systemUptime - $0 <= 1.5 } ?? false }
}

/// The pages of a conversation. One opens as it comes into sight, and the last few stay open, so one that is scrolled back to is as the person left it.
@MainActor @Observable
final class ConnectorPages {
    var expanded: OpenPageModel?
    static let kept = 4
    private let client: any EngineClient
    private let session: String
    @ObservationIgnored private var models: [(call: String, model: OpenPageModel)] = []
    @ObservationIgnored private var heights: [String: CGFloat] = [:]
    init(client: any EngineClient, session: String) { self.client = client; self.session = session }
    func page(_ call: String) -> OpenPageModel {
        if let i = models.firstIndex(where: { $0.call == call }) { let m = models.remove(at: i); models.append(m); return m.model }
        let client = client, session = session
        let model = OpenPageModel(height: heights[call] ?? 96, read: { try await client.openPage(session: session, call: call) }, ask: { try await client.pageMessage(session: session, call: call, message: $0, pressed: $1) })
        model.owner = self
        models.append((call, model))
        if models.count > Self.kept, let i = models.firstIndex(where: { !$0.model.inSight && !$0.model.larger && $0.call != call }) { let old = models.remove(at: i); heights[old.call] = old.model.height; old.model.close() }
        return model
    }
}
extension EnvironmentValues {
    @Entry var connectorPages: ConnectorPages? = nil
}

/// A page in its place in the conversation: as wide as the bubbles may be, as high as it asks, with the rim of a reply's other parts and whose it is under it.
struct ConnectorPageView: View {
    let page: SentPage
    @Environment(\.connectorPages) private var pages
    /// The bot or agent can be asked for a page that can't be shown any more; nil where nothing can be sent.
    @Environment(\.shownConversation) private var conversation
    @Environment(\.colorScheme) private var scheme
    @Environment(\.openURL) private var openURL
    @State private var model: OpenPageModel?
    @State private var asked = false
    private var from: String { page.from.isEmpty ? model?.from ?? "" : page.from }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if model?.state == .gone {
                HStack(spacing: 12) {
                    Text("The page can’t be shown now.").foregroundStyle(.secondary)
                    if let conversation, !asked { Button("Ask for it again") { asked = true; Task { [from] in await conversation.sendPress(from.isEmpty ? "Show me that page again." : "Show me the page from \(from) again.") } }.fontWeight(.medium).foregroundStyle(.primary).buttonStyle(.plain) }
                }
                .font(.subheadline).padding(.horizontal, 15).padding(.vertical, 11).bubbleRim()
            } else {
                Group { if let model, !model.larger, let web = model.web { PageWeb(view: web).onGeometryChange(for: CGSize.self) { $0.size } action: { model.resize($0) } } else { Color(uiColor: UIColor(Theme.botBubble)) } }
                    .frame(maxWidth: .infinity).frame(height: model?.height ?? 96).clipShape(BubbleRim.shape).bubbleRim()
                    .accessibilityElement(children: .contain).accessibilityLabel(phoneText("Page from {0}", from)).accessibilityIdentifier(model?.up == true ? "connector-page-up" : "connector-page")
            }
            HStack {
                if !from.isEmpty { Text(from).font(.caption).foregroundStyle(.secondary).fadesWhenLong().padding(.leading, 6).accessibilityIdentifier("connector-page-from") }
                if let model, model.canGrow {
                    Spacer()
                    Button("Larger") { model.expand(true) }.font(.subheadline).frame(minHeight: 44).tint(.primary).accessibilityIdentifier("page-larger")
                }
            }
        }
        .sheet(item: Binding(get: { model?.review }, set: { if $0 == nil { model?.review?.finish(false) } })) { PageReviewSheet(review: $0) }
        .onScrollVisibilityChange(threshold: 0.01) { seen in
            steps.notice("in sight: \(seen), known here: \(pages != nil)")
            guard seen, let m = pages?.page(page.call) else { model?.inSight = false; return }
            model = m
            m.inSight = true
            m.open = { openURL($0) }
            Task { await m.start(dark: scheme == .dark) }
        }
        .onChange(of: scheme) { model?.themed(dark: scheme == .dark) }
        .onAppear { steps.notice("laid out") }
    }

}

struct PageWeb: UIViewRepresentable {
    let view: PressedWebView
    func makeUIView(context: Context) -> PagePlace { let p = PagePlace(); p.page = view; return p }
    func updateUIView(_ p: PagePlace, context: Context) { p.page = view }
}

/// Where a page's web view stands. It takes the web view in once it is in the window itself, never while SwiftUI makes or updates it: that is in the
/// middle of the layout, and a web view the person typed or pressed in gives up the focus when it is moved. The system then asks SwiftUI who takes the
/// focus next, and with a `ViewThatFits` in the conversation that waits for the layout it is asked in: the app stood still for good.
final class PagePlace: UIView {
    var page: PressedWebView? { didSet { if page !== oldValue { due = true; setNeedsLayout() } } }
    /// Taken in once each time it comes into the window: the place the page went to since doesn't lose it to this one.
    private var due = false

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil { due = true; take() }
    }
    override func layoutSubviews() {
        super.layoutSubviews()
        take()
    }
    private func take() {
        guard due, window != nil, let page else { return }
        due = false
        guard page.superview !== self else { return }
        page.frame = bounds
        page.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        addSubview(page)
    }
}
