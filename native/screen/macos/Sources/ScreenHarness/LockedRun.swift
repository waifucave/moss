import AppKit
import ScreenCaptureKit
import ScreenCore

/// What macOS lets a program do with an app while the screen is locked (`screen-harness locked`, a runner only), by the ordinary ways OpenSky uses: the
/// element list, a picture of the window, a press and a value through Accessibility, keys, clicks and the wheel sent to the app, and an app opened. For an
/// app used before the lock, one that ran but was never looked at, and one opened after it; with the display on and asleep. The rows say what happened,
/// right or not: nothing here fails for what macOS refuses.
enum LockedRun {
    static func row(_ k: String, _ v: Any) { Harness.row("locked_\(k)", "\(v)") }

    static func run(card: Card) {
        Watchdog.start(runSeconds: 600)
        Watchdog.enter("locked: the apps", seconds: 90)
        guard let used = Pair(), let idle = Pair(), let idle2 = Pair() else { row("result", "can't run: the apps didn't open"); exit(1) }
        try_("open_used", used)
        used.keep()
        // The same sent to an app in front, where the row above shows it isn't taken behind.
        NSRunningApplication(processIdentifier: used.calculator)?.activate()
        usleep(1_000_000)
        row("open_in_front_click_sent", click(used))
        NSRunningApplication(processIdentifier: used.text)?.activate()
        usleep(1_000_000)
        row("open_in_front_wheel_sent", wheel(used))
        used.toStart()
        let was = picture(used.text).hash
        key(used.text)
        usleep(800_000)
        row("open_key_sent_seen_in_the_picture", was != picture(used.text).hash)
        used.toStart()
        if let other = Pair() { row("open_menu", menu(other)) }
        guard Unlocker.lock() else { row("result", "can't run: the screen didn't lock"); exit(1) }
        usleep(3_000_000)
        let awake = Awake(name: "Used by MOSS")
        awake.ensureAwake()
        row("on_is", state())
        said("on", used)
        held("on", used)
        try_("on_used_before", used)
        try_("on_first_looked_at_now", idle)
        Watchdog.enter("locked: an app opened now", seconds: 60)
        if let late = Pair() { try_("on_opened_now", late) } else { row("on_opened_now", "the app didn't open") }

        Watchdog.enter("locked: the display asleep", seconds: 200)
        awake.release()
        shell("/usr/bin/pmset", ["displaysleepnow"])
        usleep(4_000_000)
        row("off_is", state())
        said("off", used)
        held("off", used)
        try_("off_used_before", used)
        try_("off_first_looked_at_now", idle2)
        Watchdog.enter("locked: an app opened with the display asleep", seconds: 60)
        if let late = Pair() { try_("off_opened_now", late) } else { row("off_opened_now", "the app didn't open") }
        row("off_is_at_the_end", state())
        row("result", "measured")
        exit(0)
    }

    private static func state() -> String {
        "locked \(LoginSession.current().locked), display on \(Awake.displayAwake()), in front \(NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "none")"
    }

    /// A calculator to press and click, and a text of many lines to write in and scroll: an own copy of each.
    private final class Pair {
        let calculator: pid_t, text: pid_t
        /// Elements read while the screen was open.
        var button: AXUIElement?, area: AXUIElement?, shown: AXUIElement?, bar: AXUIElement?
        init?() {
            let file = FileManager.default.temporaryDirectory.appendingPathComponent("moss-\(UUID().uuidString.prefix(6)).txt")
            try? (1...400).map { "line \($0)" }.joined(separator: "\n").write(to: file, atomically: true, encoding: .utf8)
            guard let c = Pair.open("com.apple.calculator", nil), let t = Pair.open("com.apple.TextEdit", file) else { return nil }
            calculator = c; text = t
            for p in [c, t] { _ = waitFor(15) { window(p) != nil } }
            usleep(800_000)
        }
        func keep() {
            let all = elements(calculator)
            button = digit("7", all)
            shown = all.first { string($0, kAXRoleAttribute) == kAXStaticTextRole as String }
            area = elements(text).first { string($0, kAXRoleAttribute) == kAXTextAreaRole as String }
            bar = scrollBar(text)
        }
        /// The caret at the start, the start in view.
        func toStart() {
            guard let area = area, let bar = bar else { return }
            var r = CFRange(location: 0, length: 0)
            if let v = AXValueCreate(.cfRange, &r) { AXUIElementSetAttributeValue(area, kAXSelectedTextRangeAttribute as CFString, v) }
            AXUIElementSetAttributeValue(bar, kAXValueAttribute as CFString, 0 as CFNumber)
            usleep(300_000)
        }
        static func open(_ id: String, _ file: URL?) -> pid_t? {
            guard let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: id) else { return nil }
            let c = NSWorkspace.OpenConfiguration()
            c.activates = false; c.createsNewApplicationInstance = true; c.addsToRecentItems = false
            let done = DispatchSemaphore(value: 0), box = ResultBox<pid_t>()
            let heard: @Sendable (NSRunningApplication?, Error?) -> Void = { a, e in
                box.r = a.map { .success($0.processIdentifier) } ?? .failure(e ?? NSError(domain: "none", code: 0)); done.signal()
            }
            if let file = file { NSWorkspace.shared.open([file], withApplicationAt: app, configuration: c, completionHandler: heard) }
            else { NSWorkspace.shared.openApplication(at: app, configuration: c, completionHandler: heard) }
            guard done.wait(timeout: .now() + 20) == .success else { row("open_\(id)", "no answer in 20 s"); return nil }
            switch box.r { case .success(let p)?: return p; case .failure(let e)?: row("open_\(id)", "\(e)"); return nil; case nil: return nil }
        }
    }

    /// How an app answers for itself behind the lock.
    private static func said(_ name: String, _ p: Pair) {
        for (what, pid) in [("calculator", p.calculator), ("text", p.text)] {
            let app = root(pid)
            func roles(_ a: String) -> String {
                guard let v = value(app, a) else { return "nothing" }
                let all = (v as? [AXUIElement]) ?? (CFGetTypeID(v) == AXUIElementGetTypeID() ? [v as! AXUIElement] : [])
                return all.prefix(4).map { (string($0, kAXRoleAttribute) ?? "?") + (CFEqual($0, app) ? " (the app itself)" : "") }.joined(separator: ", ")
            }
            row("\(name)_\(what)_says", "windows: \(roles(kAXWindowsAttribute)); focused window: \(roles(kAXFocusedWindowAttribute)); main window: \(roles(kAXMainWindowAttribute)); children: \(roles(kAXChildrenAttribute)); menu bar: \(roles(kAXMenuBarAttribute)); focused element: \(roles(kAXFocusedUIElementAttribute))")
            guard let f = windowFrame(pid) else { continue }
            var at: AXUIElement?
            let e = AXUIElementCopyElementAtPosition(app, Float(f.midX), Float(f.midY), &at)
            row("\(name)_\(what)_at_its_middle", "\(name1(e)): \(at.flatMap { string($0, kAXRoleAttribute) } ?? "nothing")")
        }
    }
    /// With the elements read before the lock, as an app that was being used has them.
    private static func held(_ name: String, _ p: Pair) {
        guard let button = p.button, let area = p.area else { row("\(name)_held", "none"); return }
        row("\(name)_held_roles", "\(string(button, kAXRoleAttribute) ?? "nothing"), \(string(area, kAXRoleAttribute) ?? "nothing"), \(p.shown.flatMap { string($0, kAXRoleAttribute) } ?? "nothing")")
        // Nothing done in between: whether two pictures are the same by themselves.
        let (c0, t0) = (picture(p.calculator).hash, picture(p.text).hash)
        usleep(800_000)
        row("\(name)_still_the_same_with_nothing_done", "calculator \(c0 != nil && c0 == picture(p.calculator).hash), text \(t0 != nil && t0 == picture(p.text).hash)")
        let before = picture(p.calculator).hash
        row("\(name)_held_press", name1(AXUIElementPerformAction(button, kAXPressAction as CFString)))
        usleep(500_000)
        let after = picture(p.calculator).hash
        row("\(name)_held_press_seen_in_the_picture", before != nil && after != nil && before != after)
        let words = "held \(name)\n" + (string(area, kAXValueAttribute) ?? "nothing read")
        let seen = picture(p.text).hash
        row("\(name)_held_value", "\(name1(AXUIElementSetAttributeValue(area, kAXValueAttribute as CFString, words as CFString))), it reads back \(string(area, kAXValueAttribute) == words)")
        usleep(500_000)
        let now = picture(p.text).hash
        row("\(name)_held_value_seen_in_the_picture", seen != nil && now != nil && seen != now)
        if let bar = p.bar { row("\(name)_held_scroll_bar", "\(name1(AXUIElementSetAttributeValue(bar, kAXValueAttribute as CFString, 0.4 as CFNumber))), at \(String(format: "%.2f", number(bar)))") }
        let clicked = picture(p.calculator).hash
        send(.zero, p.calculator)
        usleep(800_000)
        let then = picture(p.calculator).hash
        row("\(name)_click_sent_seen_in_the_picture", clicked != nil && then != nil && clicked != then)
        // The caret stood at the start of the text, and that text is in the picture's view.
        let still = picture(p.text).hash
        key(p.text)
        usleep(800_000)
        let wrote = picture(p.text).hash
        row("\(name)_key_sent_seen_in_the_picture", still != nil && wrote != nil && still != wrote)
        turn(p.text)
        usleep(800_000)
        let turned = picture(p.text).hash
        row("\(name)_wheel_sent_seen_in_the_picture", wrote != nil && turned != nil && wrote != turned)
        row("\(name)_menu", menu(p))
    }

    /// The app's menus, and two of them pressed: a new window, and everything selected, which the picture shows.
    private static func menu(_ p: Pair) -> String {
        guard let bar = value(root(p.text), kAXMenuBarAttribute) else { return "no menu bar" }
        var next = [bar as! AXUIElement], seen = 0, found: [String: AXUIElement] = [:]
        while let e = next.first, seen < 900 {
            next.removeFirst(); seen += 1
            if let c = string(e, kAXMenuItemCmdCharAttribute), (value(e, kAXMenuItemCmdModifiersAttribute) as? NSNumber)?.intValue == 0, found[c] == nil { found[c] = e }
            next += (value(e, kAXChildrenAttribute) as? [AXUIElement]) ?? []
        }
        func windows() -> Int {
            let all = CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as? [[String: Any]] ?? []
            return all.filter { ($0[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == p.text && ($0[kCGWindowLayer as String] as? NSNumber)?.intValue == 0 && area($0) > 20_000 }.count
        }
        let was = picture(p.text).hash
        let select = found["A"].map { name1(AXUIElementPerformAction($0, kAXPressAction as CFString)) } ?? "not found"
        usleep(800_000)
        let now = picture(p.text).hash, count = windows()
        let new = found["N"].map { name1(AXUIElementPerformAction($0, kAXPressAction as CFString)) } ?? "not found"
        _ = waitFor(3) { windows() > count }
        return "\(seen) parts; everything selected: \(select), seen in the picture \(was != nil && now != nil && was != now); a new window: \(new), windows \(count) then \(windows())"
    }

    /// The point of the "8" while it could be read: the calculator's window stays where it is.
    nonisolated(unsafe) private static var eight = CGPoint.zero
    private static func send(_ at: CGPoint, _ pid: pid_t) {
        for type in [CGEventType.leftMouseDown, .leftMouseUp] {
            let e = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: at == .zero ? eight : at, mouseButton: .left)
            e?.setIntegerValueField(.mouseEventClickState, value: 1)
            address(e, pid); e?.postToPid(pid); usleep(60_000)
        }
    }
    private static func key(_ pid: pid_t) {
        for down in [true, false] {
            let e = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down)
            e?.keyboardSetUnicodeString(stringLength: 1, unicodeString: Array("Q".utf16))
            e?.postToPid(pid); usleep(20_000)
        }
    }
    private static func turn(_ pid: pid_t) {
        guard let f = windowFrame(pid) else { return }
        let e = CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2, wheel1: -400, wheel2: 0, wheel3: 0)
        e?.location = CGPoint(x: f.midX, y: f.midY)
        address(e, pid); e?.postToPid(pid)
    }
    private static func click(_ p: Pair) -> String {
        guard let b = digit("8", elements(p.calculator)), let f = frame(b) else { return "no button found" }
        let was = calculatorShows(p)
        eight = CGPoint(x: f.midX, y: f.midY)
        send(eight, p.calculator)
        return "it shows \(changed(1.5) { calculatorShows(p) } from: { was })"
    }
    private static func wheel(_ p: Pair) -> String {
        guard let bar = scrollBar(p.text) else { return "no scroll bar" }
        AXUIElementSetAttributeValue(bar, kAXValueAttribute as CFString, 0.1 as CFNumber)
        usleep(300_000)
        let at = "\(number(bar))"
        turn(p.text)
        return "it stands \(changed(1.5) { "\(number(bar))" } from: { at })"
    }

    private static func try_(_ name: String, _ p: Pair) {
        Watchdog.enter("locked: \(name)", seconds: 80)
        let said = elements(p.calculator)
        row("\(name)_elements", "calculator \(said.count), text \(elements(p.text).count)")
        let before = picture(p.calculator)
        row("\(name)_picture", "calculator \(before.said); text \(picture(p.text).said)")
        let shown = calculatorShows(p)
        row("\(name)_press", digit("7", said).map { e in "\(name1(AXUIElementPerformAction(e, kAXPressAction as CFString))), it shows \(changed(1.5) { calculatorShows(p) } from: { shown })" } ?? "no button found")
        let then = picture(p.calculator)
        row("\(name)_picture_shows_the_change", then.hash != nil && then.hash != before.hash)

        guard let area = elements(p.text).first(where: { string($0, kAXRoleAttribute) == kAXTextAreaRole as String }) else { row("\(name)_text", "no text area"); return }
        let words = "written \(name)\n" + (string(area, kAXValueAttribute) ?? "")
        let set = AXUIElementSetAttributeValue(area, kAXValueAttribute as CFString, words as CFString)
        usleep(300_000)
        row("\(name)_value", "\(name1(set)), it reads back \(string(area, kAXValueAttribute) == words)")
        row("\(name)_focus", name1(AXUIElementSetAttributeValue(area, kAXFocusedAttribute as CFString, kCFBooleanTrue)))
        key(p.text)
        row("\(name)_keys_sent", "it reads another text: \(changed(1.5) { string(area, kAXValueAttribute) ?? "" } from: { words })")

        row("\(name)_click_sent", click(p))
        row("\(name)_wheel_sent", wheel(p))
        if let bar = scrollBar(p.text) {
            let r = AXUIElementSetAttributeValue(bar, kAXValueAttribute as CFString, 0.7 as CFNumber)
            usleep(300_000)
            row("\(name)_scroll_bar_set", "\(name1(r)), at \(String(format: "%.2f", number(bar)))")
        }
    }

    // MARK: the ways

    private static let source = CGEventSource(stateID: .hidSystemState)
    private static func name1(_ e: AXError) -> String { e == .success ? "taken" : "refused (\(e.rawValue))" }
    private static func waitFor(_ s: Double, _ f: () -> Bool) -> Bool {
        let end = Date().addingTimeInterval(s)
        while Date() < end { if f() { return true }; usleep(100_000) }
        return f()
    }
    private static func changed(_ s: Double, _ now: () -> String, from was: () -> String) -> String {
        let old = was()
        return waitFor(s) { now() != old } ? "changed" : "unchanged"
    }
    private static func root(_ pid: pid_t) -> AXUIElement { let a = AXUIElementCreateApplication(pid); AXUIElementSetMessagingTimeout(a, 3); return a }
    private static func value(_ e: AXUIElement, _ a: String) -> CFTypeRef? { var v: CFTypeRef?; return AXUIElementCopyAttributeValue(e, a as CFString, &v) == .success ? v : nil }
    private static func string(_ e: AXUIElement, _ a: String) -> String? { value(e, a) as? String }
    private static func number(_ e: AXUIElement) -> Double { (value(e, kAXValueAttribute) as? NSNumber)?.doubleValue ?? -1 }
    private static func window(_ pid: pid_t) -> AXUIElement? { (value(root(pid), kAXWindowsAttribute) as? [AXUIElement])?.first }
    private static func frame(_ e: AXUIElement) -> CGRect? {
        guard let p = value(e, kAXPositionAttribute), let s = value(e, kAXSizeAttribute) else { return nil }
        var at = CGPoint.zero, size = CGSize.zero
        guard AXValueGetValue(p as! AXValue, .cgPoint, &at), AXValueGetValue(s as! AXValue, .cgSize, &size) else { return nil }
        return CGRect(origin: at, size: size)
    }
    private static func elements(_ pid: pid_t) -> [AXUIElement] {
        guard let w = window(pid) else { return [] }
        var out: [AXUIElement] = [], next = [w]
        while let e = next.first, out.count < 600 { next.removeFirst(); out.append(e); next += (value(e, kAXChildrenAttribute) as? [AXUIElement]) ?? [] }
        return out
    }
    private static func digit(_ d: String, _ all: [AXUIElement]) -> AXUIElement? {
        let word = ["7": "Seven", "8": "Eight"][d]!
        return all.first { e in string(e, kAXRoleAttribute) == kAXButtonRole as String && [kAXDescriptionAttribute, kAXTitleAttribute, kAXIdentifierAttribute].contains { a in string(e, a).map { $0 == d || $0 == word } ?? false } }
    }
    private static func calculatorShows(_ p: Pair) -> String {
        elements(p.calculator).filter { string($0, kAXRoleAttribute) == kAXStaticTextRole as String }.compactMap { string($0, kAXValueAttribute) }.joined(separator: "|")
    }
    private static func scrollBar(_ pid: pid_t) -> AXUIElement? {
        elements(pid).first { string($0, kAXRoleAttribute) == kAXScrollAreaRole as String }.flatMap { value($0, kAXVerticalScrollBarAttribute) }.map { $0 as! AXUIElement }
    }
    private static func windowNumber(_ pid: pid_t) -> CGWindowID? {
        let all = CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as? [[String: Any]] ?? []
        return all.filter { ($0[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == pid && ($0[kCGWindowLayer as String] as? NSNumber)?.intValue == 0 }
            .max { area($0) < area($1) }.flatMap { ($0[kCGWindowNumber as String] as? NSNumber)?.uint32Value }
    }
    private static func windowFrame(_ pid: pid_t) -> CGRect? {
        guard let id = windowNumber(pid), let all = CGWindowListCopyWindowInfo([.optionIncludingWindow], id) as? [[String: Any]], let b = all.first?[kCGWindowBounds as String] as? [String: Any] else { return nil }
        return CGRect(dictionaryRepresentation: b as CFDictionary)
    }
    private static func area(_ w: [String: Any]) -> Double {
        let b = w[kCGWindowBounds as String] as? [String: Any] ?? [:]
        return ((b["Width"] as? NSNumber)?.doubleValue ?? 0) * ((b["Height"] as? NSNumber)?.doubleValue ?? 0)
    }
    /// Mouse and wheel events carry the window they are for, as OpenSky sends them.
    private static func address(_ e: CGEvent?, _ pid: pid_t) {
        guard let e = e, let id = windowNumber(pid) else { return }
        if let field = CGEventField(rawValue: 51) { e.setIntegerValueField(field, value: Int64(id)) }
        e.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: Int64(id))
        e.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: Int64(id))
    }

    private static func picture(_ pid: pid_t) -> (said: String, hash: Int?) {
        guard let id = windowNumber(pid) else { return ("none: no window", nil) }
        let done = DispatchSemaphore(value: 0), box = ResultBox<CGImage>()
        Task.detached {
            do {
                let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
                guard let w = content.windows.first(where: { $0.windowID == id }) else { throw NSError(domain: "the window isn't in the list", code: 0) }
                let c = SCStreamConfiguration(); c.width = 400; c.height = 300
                box.r = .success(try await SCScreenshotManager.captureImage(contentFilter: SCContentFilter(desktopIndependentWindow: w), configuration: c))
            } catch { box.r = .failure(error) }
            done.signal()
        }
        guard done.wait(timeout: .now() + 10) == .success else { return ("none: no answer in 10 s", nil) }
        switch box.r {
        case .success(let image)?:
            var bytes = [UInt8](repeating: 0, count: 200 * 150)
            bytes.withUnsafeMutableBytes { b in
                CGContext(data: b.baseAddress, width: 200, height: 150, bitsPerComponent: 8, bytesPerRow: 200, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)?
                    .draw(image, in: CGRect(x: 0, y: 0, width: 200, height: 150))
            }
            return ("\(Set(bytes).count) shades", bytes.hashValue)
        case .failure(let e)?: return ("none: \((e as NSError).domain) \((e as NSError).code) \(e.localizedDescription)", nil)
        case nil: return ("none", nil)
        }
    }
    private static func shell(_ path: String, _ args: [String]) {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: path); p.arguments = args
        guard (try? p.run()) != nil else { return }
        p.waitUntilExit()
    }
}
