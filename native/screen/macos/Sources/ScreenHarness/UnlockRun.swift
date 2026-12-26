import AppKit
import Carbon
import OpenDirectory
import ScreenCore

/// What macOS lets a program with the Accessibility permission do on the lock screen of the user who is signed in (`screen-harness unlock`, a runner only):
/// the password check, the lock screen's own field, a password typed with Return, and the lock put back. The account's password is made up for the run by
/// the workflow, reaches this process in MOSS_RUN_PASSWORD, and is in no row.
enum UnlockRun {
    static func row(_ k: String, _ v: Any) { Harness.row("unlock_\(k)", "\(v)") }

    static func run(card: Card) {
        guard let password = ProcessInfo.processInfo.environment["MOSS_RUN_PASSWORD"], !password.isEmpty else { row("result", "can't run: no password made up for it"); exit(1) }
        unsetenv("MOSS_RUN_PASSWORD")
        Watchdog.start(runSeconds: 420)
        Watchdog.enter("unlock: the check", seconds: 60)
        row("accessibility", AXIsProcessTrusted())
        var failed = false
        func check(_ k: String, _ ok: Bool, _ detail: String = "") { row(k, "\(ok)\(detail.isEmpty ? "" : " (\(detail))")"); if !ok { failed = true } }

        for (name, value, want) in [("wrong", password + "x", false), ("right", password, true)] {
            let began = Date(), found = verify(value)
            check("check_says_\(name)", found.ok == want, "\(found.why), \(String(format: "%.2f", Date().timeIntervalSince(began))) s")
        }
        // The same check with an account made for the run alone, which nobody is signed in to: whether the check itself works here.
        if let other = ProcessInfo.processInfo.environment["MOSS_ADMIN_PASSWORD"], !other.isEmpty {
            unsetenv("MOSS_ADMIN_PASSWORD")
            check("check_of_another_account_says_right", verify(other, of: "moss-run-admin").ok)
            check("check_of_another_account_says_wrong", !verify(other + "x", of: "moss-run-admin").ok)
        }
        guard verify(password).ok else { row("result", "can't run: this runner doesn't let the session's account have a password made up for the run"); exit(1) }
        row("session_says", (CGSessionCopyCurrentDictionary() as? [String: Any] ?? [:]).keys.sorted().joined(separator: " "))
        row("open_look", look())

        for (turn, way) in ["unicode", "keys", "unicode after the display slept"].enumerated() {
            Watchdog.enter("unlock: \(way)", seconds: 80)
            lockByKeys()
            var locked = wait(6) { LoginSession.current().locked }
            row("\(turn)_locked_by_control_command_q", locked)
            if !locked { lockBySystem(); locked = wait(6) { LoginSession.current().locked } }
            guard locked else { check("\(turn)_locked", false); continue }
            if turn == 2 { _ = tool("/usr/bin/pmset", ["displaysleepnow"]); usleep(3_000_000); row("2_display_slept", !Awake.displayAwake()) }
            let awake = Awake(name: "Used by MOSS")
            awake.ensureAwake()
            usleep(1_500_000)
            row("\(turn)_look", look())
            row("\(turn)_field", field())
            let began = Date()
            way.hasPrefix("unicode") ? typeUnicode(password) : typeKeys(password)
            usleep(300_000)
            row("\(turn)_field_with_it", field())
            pressReturn()
            let open = wait(12) { !LoginSession.current().locked }
            check("\(turn)_unlocked_by_\(way.split(separator: " ")[0])", open, "\(String(format: "%.1f", Date().timeIntervalSince(began))) s after the first key")
            row("\(turn)_look_after", look())
            usleep(1_500_000)
        }
        row("result", failed ? "fail" : "pass")
        exit(failed ? 1 : 0)
    }

    /// Open Directory's own check of the signed-in user's password: nothing is typed anywhere.
    private static func verify(_ password: String, of name: String = NSUserName()) -> (ok: Bool, why: String) {
        do {
            let node = try ODNode(session: ODSession.default(), type: ODNodeType(kODNodeTypeLocalNodes))
            let me = try node.record(withRecordType: kODRecordTypeUsers, name: name, attributes: nil)
            try me.verifyPassword(password)
            return (true, "accepted")
        } catch { return (false, "\((error as NSError).domain) \((error as NSError).code)") }
    }

    /// Who is in front, whose session it is, and which program takes secure input.
    private static func look() -> String {
        let d = CGSessionCopyCurrentDictionary() as? [String: Any] ?? [:]
        let front = NSWorkspace.shared.frontmostApplication
        let secure = (d["kCGSSessionSecureInputPID"] as? NSNumber)?.int32Value
        let name = secure.map { p in NSRunningApplication(processIdentifier: p)?.bundleIdentifier ?? (tool("/bin/ps", ["-o", "comm=", "-p", "\(p)"]).split(separator: "/").last.map(String.init) ?? "?").trimmingCharacters(in: .whitespacesAndNewlines) } ?? "nobody"
        let windows = (CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []).prefix(6).map { "\($0[kCGWindowOwnerName as String] ?? "?")@\($0[kCGWindowLayer as String] ?? "?")" }
        return "locked \(LoginSession.current().locked), mine \((d["kCGSSessionUserIDKey"] as? NSNumber)?.uint32Value == getuid()), on the console \(LoginSession.current().onScreen), front \(front?.bundleIdentifier ?? "none"), secure input \(IsSecureEventInputEnabled()) by \(name), windows \(windows.joined(separator: " "))"
    }

    /// What has the keyboard, as Accessibility says it: kinds only, never a value.
    private static func field() -> String {
        func text(_ e: AXUIElement, _ a: String) -> String { var v: CFTypeRef?; let r = AXUIElementCopyAttributeValue(e, a as CFString, &v); return r == .success ? "\(v as? String ?? "?")" : "error \(r.rawValue)" }
        var out: [String] = []
        for (name, root) in [("system", AXUIElementCreateSystemWide())] + NSWorkspace.shared.runningApplications.filter({ $0.bundleIdentifier == "com.apple.loginwindow" }).map({ ("loginwindow", AXUIElementCreateApplication($0.processIdentifier)) }) {
            var v: CFTypeRef?
            let r = AXUIElementCopyAttributeValue(root, kAXFocusedUIElementAttribute as CFString, &v)
            guard r == .success, let e = v else { out.append("\(name): error \(r.rawValue)"); continue }
            let el = e as! AXUIElement
            var pid: pid_t = 0; AXUIElementGetPid(el, &pid)
            var n: CFTypeRef?; let count = AXUIElementCopyAttributeValue(el, "AXNumberOfCharacters" as CFString, &n) == .success ? "\(n as? Int ?? -1)" : "unsaid"
            out.append("\(name): \(text(el, kAXRoleAttribute as String))/\(text(el, kAXSubroleAttribute as String)) of \(NSRunningApplication(processIdentifier: pid)?.bundleIdentifier ?? "\(pid)"), characters \(count)")
        }
        return out.joined(separator: "; ")
    }

    private static let source = CGEventSource(stateID: .hidSystemState)
    private static func typeUnicode(_ s: String) {
        for c in s {
            let u = Array(String(c).utf16)
            for down in [true, false] {
                let e = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down)
                e?.keyboardSetUnicodeString(stringLength: u.count, unicodeString: u)
                e?.post(tap: .cghidEventTap)
                usleep(8_000)
            }
        }
    }
    /// The same by the keys of a US keyboard; the made-up password has letters and digits alone.
    private static func typeKeys(_ s: String) {
        let codes: [Character: CGKeyCode] = ["a": 0, "b": 11, "c": 8, "d": 2, "e": 14, "f": 3, "0": 29, "1": 18, "2": 19, "3": 20, "4": 21, "5": 23, "6": 22, "7": 26, "8": 28, "9": 25]
        for c in s {
            guard let code = codes[Character(c.lowercased())] else { continue }
            press(code, c.isUppercase ? .maskShift : [])
        }
    }
    private static func press(_ code: CGKeyCode, _ flags: CGEventFlags = []) {
        for down in [true, false] {
            let e = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down)
            e?.flags = flags
            e?.post(tap: .cghidEventTap)
            usleep(20_000)
        }
    }
    private static func pressReturn() { press(36) }
    private static func lockByKeys() { press(12, [.maskControl, .maskCommand]) }
    private static func lockBySystem() {
        guard let h = dlopen("/System/Library/PrivateFrameworks/login.framework/Versions/Current/login", RTLD_LAZY), let s = dlsym(h, "SACLockScreenImmediate") else { return }
        _ = unsafeBitCast(s, to: (@convention(c) () -> Int32).self)()
    }
    private static func wait(_ seconds: Double, _ f: () -> Bool) -> Bool {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end { if f() { return true }; usleep(100_000) }
        return f()
    }
    private static func tool(_ path: String, _ args: [String]) -> String {
        let p = Process(), out = Pipe()
        p.executableURL = URL(fileURLWithPath: path); p.arguments = args; p.standardOutput = out; p.standardError = out
        do { try p.run() } catch { return "" }
        let d = out.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        return String(decoding: d, as: UTF8.self)
    }
}
