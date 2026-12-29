import Foundation
import UIKit
import WebKit

// The Browser tool's nine DevTools methods (`browser.cdp`'s allowlist), carried out on a WKWebView: the engine's tool drives
// a tab on the phone exactly as it drives one on a computer, and this is the part of "exactly" the web view can do. Clicks,
// keys and typing are JavaScript events (a page sees them as untrusted), run in the isolated content world.

extension WebKitBrowserBackend {
    /// The isolated world's id as `Page.createIsolatedWorld` answers it, and the page's own.
    static let isolatedContext = 2
    static let methods: Set<String> = [
        "Input.dispatchKeyEvent", "Input.dispatchMouseEvent", "Input.insertText", "Page.createIsolatedWorld", "Page.getFrameTree",
        "Page.getNavigationHistory", "Page.navigateToHistoryEntry", "Page.reload", "Runtime.evaluate",
    ]

    func devtools(_ tab: Tab, method: String, paramsJSON: String) async throws -> String {
        guard Self.methods.contains(method) else { throw PhoneBrowserError("method_refused", "\(method) isn't a DevTools method the phone's browser does.") }
        let p = (try? JSONSerialization.jsonObject(with: Data(paramsJSON.utf8))) as? [String: Any] ?? [:]
        func num(_ k: String) -> Double { (p[k] as? NSNumber)?.doubleValue ?? 0 }
        switch method {
        case "Page.getFrameTree":
            return try Self.json(["frameTree": ["frame": ["id": "main", "loaderId": "L\(tab.loader)", "url": tab.web.url?.absoluteString ?? ""]]])
        case "Page.createIsolatedWorld":
            return try Self.json(["executionContextId": Self.isolatedContext])
        case "Runtime.evaluate":
            return try await evaluate(tab, expression: p["expression"] as? String ?? "", isolated: (p["contextId"] as? NSNumber)?.intValue == Self.isolatedContext)
        case "Page.reload":
            try await load(tab) { $0.reload() }
            return "{}"
        case "Page.getNavigationHistory":
            let h = history(of: tab)
            let entries = h.entries.enumerated().map { ["id": $0.offset, "url": $0.element.url, "title": $0.element.title] as [String: Any] }
            return try Self.json(["currentIndex": h.current, "entries": entries])
        case "Page.navigateToHistoryEntry":
            let h = history(of: tab)
            // The numbers are the caller's: one no `Int` can hold ends the app if it is converted as it comes.
            let at = Int(exactly: num("entryId")) ?? -1
            guard h.entries.indices.contains(at) else { throw PhoneBrowserError("app_failed", "There is no such history entry.") }
            // The page the view shows without a back-forward item of its own (see `history(of:)`) is the page already shown.
            if let item = h.entries[at].item { try await load(tab) { $0.go(to: item) } }
            return "{}"
        case "Input.dispatchMouseEvent":
            try await mouse(tab, type: p["type"] as? String ?? "", x: num("x"), y: num("y"), clicks: Int(max(0, min(3, num("clickCount")))), dx: num("deltaX"), dy: num("deltaY"))
            return "{}"
        case "Input.insertText":
            try await insert(tab, text: p["text"] as? String ?? "")
            return "{}"
        default:
            try await key(tab, p)
            return "{}"
        }
    }

    /// The tab's history as DevTools has it: the back list, the current page, the forward list. A page the view was given as a
    /// string (or `about:blank`) has no back-forward item, but it is still the one entry the page is at.
    private func history(of tab: Tab) -> (entries: [(url: String, title: String, item: WKBackForwardListItem?)], current: Int) {
        let list = tab.web.backForwardList
        func entry(_ i: WKBackForwardListItem) -> (url: String, title: String, item: WKBackForwardListItem?) { (i.url.absoluteString, i.title ?? "", i) }
        var entries = list.backList.map(entry)
        let current = entries.count
        if let c = list.currentItem { entries.append(entry(c)) } else { entries.append((tab.web.url?.absoluteString ?? "about:blank", tab.web.title ?? "", nil)) }
        entries += list.forwardList.map(entry)
        return (entries, current)
    }

    /// `Runtime.evaluate`: the expression, in the isolated world when asked, its value by value.
    private func evaluate(_ tab: Tab, expression: String, isolated: Bool) async throws -> String {
        do {
            let value = try await tab.js("return (\(expression)\n);", [:], in: isolated ? world : .page)
            let type: String
            switch value {
            case nil, is NSNull: type = "undefined"
            case is String: type = "string"
            case let n as NSNumber: type = CFGetTypeID(n) == CFBooleanGetTypeID() ? "boolean" : "number"
            default: type = "object"
            }
            var result: [String: Any] = ["type": type]
            if let value, !(value is NSNull) { result["value"] = value }
            return try Self.json(["result": result])
        } catch let e as PhoneBrowserError {
            throw e
        } catch {
            return try Self.json(["exceptionDetails": ["text": "Uncaught", "exception": ["description": error.localizedDescription]]])
        }
    }

    private func mouse(_ tab: Tab, type: String, x: Double, y: Double, clicks: Int, dx: Double, dy: Double) async throws {
        guard ["mouseMoved", "mousePressed", "mouseReleased", "mouseWheel"].contains(type) else { throw PhoneBrowserError("method_refused", "That mouse event isn't one the phone does.") }
        let js = """
        const at = (x, y) => { let el = document.elementFromPoint(x, y); while (el && el.shadowRoot) { const i = el.shadowRoot.elementFromPoint(x, y); if (!i || i === el) break; el = i; } return el; };
        const el = at(x, y);
        if (!el) return false;
        const init = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, view: window, button: 0, buttons: 0 };
        const fire = (t, extra) => el.dispatchEvent(new (t.startsWith("pointer") ? PointerEvent : MouseEvent)(t, { ...init, ...extra }));
        const S = (window.__mossPress ??= { el: null });
        if (type === "mouseMoved") { fire("pointermove", {}); fire("mousemove", {}); }
        else if (type === "mousePressed") { S.el = el; fire("pointerdown", { buttons: 1 }); fire("mousedown", { buttons: 1 }); if (typeof el.focus === "function") el.focus({ preventScroll: true }); }
        else if (type === "mouseReleased") {
          fire("pointerup", {}); fire("mouseup", {});
          const down = S.el; S.el = null;
          if (down && (down === el || down.contains(el) || el.contains(down))) { el.click(); if (clicks >= 2) fire("dblclick", { detail: 2 }); }
        } else {
          let s = el; while (s && s !== document.documentElement && !(s.scrollHeight > s.clientHeight && getComputedStyle(s).overflowY !== "hidden") && !(s.scrollWidth > s.clientWidth && getComputedStyle(s).overflowX !== "hidden")) s = s.parentElement;
          const w = new WheelEvent("wheel", { ...init, deltaX: dx, deltaY: dy, cancelable: true });
          if (el.dispatchEvent(w)) { if (s && s !== document.documentElement && s !== document.body) s.scrollBy(dx, dy); else window.scrollBy(dx, dy); }
        }
        return true;
        """
        _ = try await tab.js(js, ["type": type, "x": x, "y": y, "clicks": clicks, "dx": dx, "dy": dy], in: world)
    }

    /// Text into the focused element, never into a password or a secret field.
    private func insert(_ tab: Tab, text: String) async throws {
        let a = try await page(tab, "active", [:]) as? [String: Any]
        let k = facts(a)
        if PhoneBrowserRules.isSecure(type: k.type, autocomplete: k.autocomplete) { throw PhoneBrowserError("secure", "That is a password or secret field; the person types it themselves.") }
        let ok = try await tab.js("return document.execCommand('insertText', false, text);", ["text": text], in: world) as? Bool ?? false
        if !ok { throw PhoneBrowserError("not_typable", "Nothing there takes typed text.") }
    }

    /// A key press: the page's key events, and what the key does in a text field (a character, Backspace, Delete, Enter).
    private func key(_ tab: Tab, _ p: [String: Any]) async throws {
        let type = p["type"] as? String ?? ""
        guard ["keyDown", "rawKeyDown", "keyUp", "char"].contains(type) else { throw PhoneBrowserError("method_refused", "That key event isn't one the phone does.") }
        let key = p["key"] as? String ?? ""
        let text = p["text"] as? String
        let edits = (text?.isEmpty == false && key != "Enter") || key == "Backspace" || key == "Delete"
        if edits, type != "keyUp" {
            let a = try await page(tab, "active", [:]) as? [String: Any]
            let k = facts(a)
            if PhoneBrowserRules.isSecure(type: k.type, autocomplete: k.autocomplete) { throw PhoneBrowserError("secure", "That is a password or secret field; the person types it themselves.") }
        }
        let js = """
        const el = document.activeElement || document.body;
        const init = { key, code, bubbles: true, cancelable: true, composed: true };
        const name = type === "keyUp" ? "keyup" : type === "char" ? "keypress" : "keydown";
        const go = el.dispatchEvent(new KeyboardEvent(name, init));
        if (go && name === "keydown") {
          if (text) document.execCommand("insertText", false, text);
          else if (key === "Backspace") document.execCommand("delete");
          else if (key === "Delete") document.execCommand("forwardDelete");
          else if (key === "Enter") {
            const form = el.form || el.closest?.("form");
            if (el.tagName === "TEXTAREA" || el.isContentEditable) document.execCommand("insertLineBreak");
            else if (form) { if (form.requestSubmit) form.requestSubmit(); else form.submit(); }
          }
        }
        return true;
        """
        _ = try await tab.js(js, ["type": type, "key": key, "code": p["code"] as? String ?? "", "text": text as Any? ?? NSNull()], in: world)
    }
}
