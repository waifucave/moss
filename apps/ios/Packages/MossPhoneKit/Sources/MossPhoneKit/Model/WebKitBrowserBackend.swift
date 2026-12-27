import Foundation
import os
import UIKit
import WebKit

/// How far a tab came, by its id: never an address, a title or anything of the page.
private let steps = Logger(subsystem: Bundle.main.bundleIdentifier ?? "com.waifucave.moss.phone", category: "browser")

/// The phone's own tabs, each a WKWebView. The computer drives them (`tab.command`); the person watches the tab on the
/// sheet and taps it, which holds it: the bot's commands wait until they give it back.
///
/// Reading and clicking use the Browser plugin's page script (`Resources/tab-page-script.js`, generated from
/// `plugins/moss/plugins/browser/src/page.ts`) in an isolated content world: it shares the page's DOM and not its
/// JavaScript, so the page can't see or change it. Tabs keep their own data (nothing is shared with Safari or between tabs).
@MainActor
public final class WebKitBrowserBackend: PhoneBrowserBackend {
    /// One tab: its web view, its navigation, and the ref counter its page script continues from.
    final class Tab: NSObject, WKNavigationDelegate {
        let id: String
        let web: WKWebView
        var nextRef = 1
        /// Which document the tab shows: a new one at every commit (`Page.getFrameTree`'s loader id).
        var loader = 0
        var held = false
        var loaded: CheckedContinuation<Void, Error>?
        var onChange: (Tab) -> Void = { _ in }
        private var titleObservation: NSKeyValueObservation?
        init(id: String, web: WKWebView) {
            self.id = id; self.web = web; super.init()
            web.navigationDelegate = self
            // WebKit can deliver the title after didFinish, and a page can change it without navigating.
            titleObservation = web.observe(\.title) { [weak self] _, _ in
                Task { @MainActor [weak self] in
                    if let self { self.onChange(self) }
                }
            }
        }

        var view: PhoneTab {
            PhoneTab(id: id, url: web.url?.absoluteString ?? "", title: web.title ?? "", loading: web.isLoading, canGoBack: web.canGoBack, canGoForward: web.canGoForward)
        }
        func settle(_ error: Error?) {
            guard let k = loaded else { return }
            loaded = nil
            if let error { k.resume(throwing: error) } else { k.resume() }
        }
        private func step(_ what: String) { steps.notice("\(self.id, privacy: .public): \(what, privacy: .public)") }
        func webView(_ w: WKWebView, didStartProvisionalNavigation n: WKNavigation!) { step("asks for the page"); onChange(self) }
        func webView(_ w: WKWebView, didCommit n: WKNavigation!) { step("the page came"); loader += 1 }
        func webView(_ w: WKWebView, didFinish n: WKNavigation!) { step("the page is there"); settle(nil); onChange(self) }
        func webView(_ w: WKWebView, didFail n: WKNavigation!, withError e: Error) { step("the page broke off (\((e as NSError).code))"); settle(e); onChange(self) }
        func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) { step("no page (\((e as NSError).code))"); settle(e); onChange(self) }
        func webViewWebContentProcessDidTerminate(_ w: WKWebView) { step("its program ended") }
        // Only web pages: a link or a redirect to anything else is not followed.
        func webView(_ w: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            guard let url = action.request.url?.absoluteString else { return .cancel }
            return url == "about:blank" || PhoneBrowserRules.allowed(url: url) ? .allow : .cancel
        }
    }

    var tabs: [String: Tab] = [:]
    private var order: [String] = []
    private var subscribers: [UUID: AsyncStream<PhoneTabEvent>.Continuation] = [:]
    let world = WKContentWorld.world(name: "moss-browser-tool")
    let pageSource: String
    private var counter = 0
    /// The size a tab is laid out at when no sheet shows it (an iPhone's).
    public static let defaultSize = CGSize(width: 390, height: 700)
    private static let loadTimeout: Duration = .seconds(30)
    private static let waitMax = 15_000

    public init() {
        let url = Bundle.module.url(forResource: "tab-page-script", withExtension: "js")
        pageSource = (url.flatMap { try? String(contentsOf: $0, encoding: .utf8) }) ?? ""
    }

    // MARK: Tabs

    public func openTab(id: String?, url: String?) async throws -> PhoneTab {
        if let url, !PhoneBrowserRules.allowed(url: url) { throw PhoneBrowserError("bad_url", "Only http and https pages can be opened.") }
        if let id, tabs[id] != nil { throw PhoneBrowserError("bad_args", "A tab \(id) is already open.") }
        let tab = makeTab(id: id)
        if let url {
            do { try await load(tab) { $0.load(URLRequest(url: URL(string: url)!)) } }
            catch { await abandon(tabs: [tab.id]); throw error }
        }
        return tab.view
    }

    /// A tab showing HTML (for tests of the page script, which have no server).
    func openTab(html: String) async throws -> PhoneTab {
        let tab = makeTab(id: nil)
        try await load(tab) { $0.loadHTMLString(html, baseURL: URL(string: "https://example.com/")) }
        return tab.view
    }

    private func makeTab(id: String?) -> Tab {
        counter += 1
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let web = WKWebView(frame: CGRect(origin: .zero, size: Self.defaultSize), configuration: config)
        let tab = Tab(id: id ?? "pt_\(counter)", web: web)
        tab.onChange = { [weak self] t in self?.emit(.changed(t.view)) }
        tabs[tab.id] = tab
        order.append(tab.id)
        steps.notice("\(tab.id, privacy: .public): made")
        emit(.changed(tab.view))
        return tab
    }

    /// The web view of a tab, for the sheet that shows it.
    public func webView(for id: String) -> WKWebView? { tabs[id]?.web }

    public func listTabs() async -> [PhoneTab] { order.compactMap { tabs[$0]?.view } }

    public func closeTab(id: String) async throws {
        guard let tab = tabs[id] else { throw PhoneBrowserError.noTab(id) }
        // The person is using it: it isn't closed under them (they give it back first, or leave the sheet).
        if tab.held { throw PhoneBrowserError.held }
        adopted.remove(id)
        tabs[id] = nil
        order.removeAll { $0 == id }
        tab.settle(CancellationError())
        tab.web.stopLoading()
        emit(.closed(id: id))
    }

    public func setHeld(_ held: Bool, tab id: String) async {
        guard let tab = tabs[id], tab.held != held else { return }
        tab.held = held
        emit(.held(id: id, held))
    }
    public func isHeld(tab id: String) async -> Bool { tabs[id]?.held ?? false }

    /// Tabs the computer let go of that the person was holding: theirs now.
    private var adopted: Set<String> = []

    public func abandon(tabs ids: [String]) async {
        for id in ids {
            guard let tab = tabs[id] else { continue }
            if tab.held { adopted.insert(id); continue }
            adopted.remove(id)
            tabs[id] = nil
            order.removeAll { $0 == id }
            tab.settle(CancellationError())
            tab.web.stopLoading()
            emit(.closed(id: id))
        }
    }

    public func closeIfAdopted(tab id: String) async {
        guard adopted.contains(id), let tab = tabs[id], !tab.held else { return }
        adopted.remove(id)
        tabs[id] = nil
        order.removeAll { $0 == id }
        tab.settle(CancellationError())
        tab.web.stopLoading()
        emit(.closed(id: id))
    }

    public func events() async -> AsyncStream<PhoneTabEvent> {
        let id = UUID()
        let (stream, c) = AsyncStream<PhoneTabEvent>.makeStream()
        subscribers[id] = c
        c.onTermination = { [weak self] _ in Task { @MainActor in self?.subscribers[id] = nil } }
        return stream
    }
    private func emit(_ e: PhoneTabEvent) { for c in subscribers.values { c.yield(e) } }

    // MARK: Commands

    public func run(_ command: PhoneTabCommand, in id: String) async throws -> PhoneTabResult {
        guard let tab = tabs[id] else { throw PhoneBrowserError.noTab(id) }
        if tab.held { throw PhoneBrowserError.held }
        steps.notice("\(id, privacy: .public): asked for \(command.name, privacy: .public)")
        defer { steps.notice("\(id, privacy: .public): \(command.name, privacy: .public) is done") }
        switch command {
        case .navigate(let url):
            guard PhoneBrowserRules.allowed(url: url), let u = URL(string: url) else { throw PhoneBrowserError("bad_url", "Only http and https pages can be opened.") }
            try await load(tab) { $0.load(URLRequest(url: u)) }
            return .ok
        case .back:
            guard tab.web.canGoBack else { throw PhoneBrowserError("no_history", "There is no page to go back to.") }
            try await load(tab) { $0.goBack() }
            return .ok
        case .forward:
            guard tab.web.canGoForward else { throw PhoneBrowserError("no_history", "There is no page to go forward to.") }
            try await load(tab) { $0.goForward() }
            return .ok
        case .reload:
            try await load(tab) { $0.reload() }
            return .ok
        case .screenshot(let png, let quality):
            return try await screenshot(tab, png: png, quality: quality)
        case .devtools(let method, let paramsJSON):
            return .json(try await devtools(tab, method: method, paramsJSON: paramsJSON))
        case .read(let maxText, let maxElements):
            var args: [String: Any] = [:]
            if let maxText { args["maxText"] = maxText }
            if let maxElements { args["maxElements"] = maxElements }
            return .json(try Self.json(try await page(tab, "read", args)))
        case .click(let ref, let x, let y):
            return try await click(tab, ref: ref, x: x, y: y)
        case .type(let ref, let text, let submit):
            return try await type(tab, ref: ref, text: text, submit: submit)
        case .key(let key):
            try await sendKey(tab, key)
            return .ok
        case .scroll(let ref, let dx, let dy):
            if let ref {
                _ = try await page(tab, "scrollTo", ["ref": ref])
            } else {
                _ = try await tab.web.callAsyncJavaScript("window.scrollBy(dx, dy); return true;", arguments: ["dx": dx, "dy": dy], in: nil, contentWorld: world)
            }
            return .ok
        case .wait(let ms, let text, let selector, let timeoutMs):
            try await wait(tab, ms: ms, text: text, selector: selector, timeoutMs: timeoutMs)
            return .ok
        }
    }

    /// Starts a navigation and waits for it to finish (30 s at most).
    func load(_ tab: Tab, _ start: (WKWebView) -> Void) async throws {
        tab.settle(CancellationError())
        let timeout = Task { [weak tab] in
            do { try await Task.sleep(for: Self.loadTimeout) } catch { return }
            tab?.settle(PhoneBrowserError("timeout", "The page took too long to load."))
        }
        defer { timeout.cancel() }
        try await withCheckedThrowingContinuation { (k: CheckedContinuation<Void, Error>) in
            tab.loaded = k
            start(tab.web)
        }
    }

    private func screenshot(_ tab: Tab, png: Bool, quality: Int?) async throws -> PhoneTabResult {
        let config = WKSnapshotConfiguration()
        config.afterScreenUpdates = true
        let image: UIImage = try await tab.web.takeSnapshot(configuration: config)
        let data = png ? image.pngData() : image.jpegData(compressionQuality: CGFloat(min(max(quality ?? 70, 1), 100)) / 100)
        guard let data else { throw PhoneBrowserError("screenshot", "The page could not be photographed.") }
        return .screenshot(data: data, mime: png ? "image/png" : "image/jpeg", width: Int(image.size.width), height: Int(image.size.height))
    }

    /// One call of the page script (`op`) in the tab's isolated world.
    func page(_ tab: Tab, _ op: String, _ args: [String: Any]) async throws -> Any? {
        guard !pageSource.isEmpty else { throw PhoneBrowserError("script", "The page script is missing from this build.") }
        let raw: Any?
        do {
            raw = try await tab.web.callAsyncJavaScript("return (\(pageSource))(op, base, args);", arguments: ["op": op, "base": tab.nextRef, "args": args], in: nil, contentWorld: world)
        } catch {
            throw PhoneBrowserError("script", "The page's script failed: \(error.localizedDescription)")
        }
        guard let reply = raw as? [String: Any] else { throw PhoneBrowserError("script", "The page didn't answer the browser tool's script.") }
        if let next = (reply["next"] as? NSNumber)?.intValue { tab.nextRef = max(tab.nextRef, next) }
        if let e = reply["error"] as? String { throw PhoneBrowserError("script", "The page's script failed: \(e)") }
        return reply["value"]
    }

    static func json(_ v: Any?) throws -> String {
        guard let v, !(v is NSNull), JSONSerialization.isValidJSONObject(v) || v is String || v is NSNumber else { return "null" }
        return String(decoding: try JSONSerialization.data(withJSONObject: v, options: [.fragmentsAllowed]), as: UTF8.self)
    }

    func facts(_ reply: Any?) -> (type: String?, autocomplete: String?) {
        let f = (reply as? [String: Any])?["facts"] as? [String: Any]
        return (f?["type"] as? String, f?["autocomplete"] as? String)
    }

    private func click(_ tab: Tab, ref: String?, x: Double?, y: Double?) async throws -> PhoneTabResult {
        var px = x, py = y
        var label = ""
        if let ref {
            let r = try await page(tab, "point", ["ref": ref]) as? [String: Any] ?? [:]
            if r["gone"] != nil { throw PhoneBrowserError("gone", "That element is no longer on the page; read the page again.") }
            if r["hidden"] != nil { throw PhoneBrowserError("hidden", "That element isn't visible.") }
            if let covered = r["covered"] as? String { throw PhoneBrowserError("covered", "Something else (\(covered)) covers that element.") }
            px = (r["x"] as? NSNumber)?.doubleValue; py = (r["y"] as? NSNumber)?.doubleValue
            label = r["label"] as? String ?? ""
        }
        guard let px, let py else { throw PhoneBrowserError("bad_args", "A click needs an element or a point.") }
        let hit = try await tab.web.callAsyncJavaScript(Self.clickScript, arguments: ["x": px, "y": py], in: nil, contentWorld: world) as? [String: Any] ?? [:]
        if hit["none"] != nil { throw PhoneBrowserError("nothing", "There is nothing at that point.") }
        return .json(try Self.json(["clicked": label.isEmpty ? (hit["label"] as? String ?? "") : label]))
    }

    /// The press at a point: the pointer and mouse events a page listens for, then the click, on the topmost element there.
    private static let clickScript = """
    let el = document.elementFromPoint(x, y);
    while (el && el.shadowRoot) { const inner = el.shadowRoot.elementFromPoint(x, y); if (!inner || inner === el) break; el = inner; }
    if (!el) return { none: true };
    const init = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: 0, view: window };
    for (const t of ["pointerdown", "mousedown"]) el.dispatchEvent(new (t.startsWith("pointer") ? PointerEvent : MouseEvent)(t, init));
    if (typeof el.focus === "function") el.focus({ preventScroll: true });
    for (const t of ["pointerup", "mouseup"]) el.dispatchEvent(new (t.startsWith("pointer") ? PointerEvent : MouseEvent)(t, init));
    el.click();
    return { label: (el.getAttribute("aria-label") || el.innerText || el.tagName || "").toString().trim().slice(0, 80) };
    """

    private func type(_ tab: Tab, ref: String?, text: String, submit: Bool) async throws -> PhoneTabResult {
        if let ref {
            // Focus it (selecting what is there, so the typing replaces it), and check what it is first.
            let f = try await page(tab, "focus", ["ref": ref, "select": true])
            if (f as? [String: Any])?["gone"] != nil { throw PhoneBrowserError("gone", "That element is no longer on the page; read the page again.") }
            let k = facts(f)
            if PhoneBrowserRules.isSecure(type: k.type, autocomplete: k.autocomplete) { throw PhoneBrowserError("secure", "That is a password or secret field; the person types it themselves.") }
        } else {
            let a = try await page(tab, "active", [:]) as? [String: Any]
            let k = facts(a)
            if PhoneBrowserRules.isSecure(type: k.type, autocomplete: k.autocomplete) { throw PhoneBrowserError("secure", "That is a password or secret field; the person types it themselves.") }
        }
        let ok = try await tab.web.callAsyncJavaScript("return document.execCommand('insertText', false, text);", arguments: ["text": text], in: nil, contentWorld: world) as? Bool ?? false
        if !ok { throw PhoneBrowserError("not_typable", "Nothing there takes typed text.") }
        if submit { try await sendKey(tab, "Enter") }
        return .ok
    }

    private func sendKey(_ tab: Tab, _ key: String) async throws {
        guard !key.isEmpty, key.utf16.count <= 32 else { throw PhoneBrowserError("bad_args", "A key is 1 to 32 characters.") }
        let js = """
        const el = document.activeElement || document.body;
        const init = { key, bubbles: true, cancelable: true, composed: true };
        const go = el.dispatchEvent(new KeyboardEvent("keydown", init));
        el.dispatchEvent(new KeyboardEvent("keyup", init));
        if (go && key === "Enter") {
          const form = el.form || el.closest?.("form");
          if (form && el.tagName !== "TEXTAREA") { if (form.requestSubmit) form.requestSubmit(); else form.submit(); }
        }
        return true;
        """
        _ = try await tab.web.callAsyncJavaScript(js, arguments: ["key": key], in: nil, contentWorld: world)
    }

    private func wait(_ tab: Tab, ms: Int?, text: String?, selector: String?, timeoutMs: Int?) async throws {
        if text == nil, selector == nil {
            try await Task.sleep(for: .milliseconds(min(max(ms ?? 0, 0), Self.waitMax)))
            return
        }
        let end = ContinuousClock.now + .milliseconds(min(max(timeoutMs ?? 10_000, 0), Self.waitMax))
        while ContinuousClock.now < end {
            var args: [String: Any] = [:]
            if let text { args["text"] = text }
            if let selector { args["selector"] = selector }
            let p = try await page(tab, "probe", args) as? [String: Any] ?? [:]
            if let bad = p["badSelector"] as? String { throw PhoneBrowserError("bad_selector", "That selector isn't valid: \(bad)") }
            if (text == nil || (p["hasText"] as? Bool) == true) && (selector == nil || (p["matches"] as? Bool) == true) { return }
            try await Task.sleep(for: .milliseconds(250))
        }
        throw PhoneBrowserError("timeout", "What was waited for didn't show up in time.")
    }
}
