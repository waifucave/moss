import AppKit
import ApplicationServices
import Carbon
import CoreGraphics
import Foundation
import OpenDirectory
import Security

/// Opening this Mac's own lock screen with the person's password, on their yes for that one time or their "Always allow" (`moss-screen --unlock`, UnlockPart.swift). What is
/// here says no password anywhere: not in an answer, an error or a line of a log.

/// What has to be so before a key is typed, and before each one after it. Anything else, and nothing is typed.
public struct LockSigns: Equatable {
    /// The session is locked, is this user's, and is the one on the screen.
    public var locked: Bool, mine: Bool, onScreen: Bool
    /// macOS's own login window is in front, takes the secure input, and its password field has the keyboard.
    public var inFront: Bool, secure: Bool, field: Bool

    public init(locked: Bool, mine: Bool, onScreen: Bool, inFront: Bool, secure: Bool, field: Bool) {
        self.locked = locked; self.mine = mine; self.onScreen = onScreen; self.inFront = inFront; self.secure = secure; self.field = field
    }
    public var right: Bool { locked && mine && onScreen && inFront && secure && field }

    /// Asked of macOS each time (`NSWorkspace` says what was in front when the main run loop last ran).
    public static func now() -> LockSigns {
        let d = CGSessionCopyCurrentDictionary() as? [String: Any] ?? [:]
        let secureBy = (d["kCGSSessionSecureInputPID"] as? NSNumber)?.int32Value
        let keyboard = keyboardIsWithLoginWindow()
        return LockSigns(
            locked: LoginSession(d).locked, mine: (d["kCGSSessionUserIDKey"] as? NSNumber)?.uint32Value == getuid(), onScreen: (d["kCGSSessionOnConsoleKey"] as? NSNumber)?.boolValue == true,
            inFront: keyboard.app, secure: IsSecureEventInputEnabled() && secureBy.map(isLoginWindow) == true, field: keyboard.field)
    }

    /// macOS's own program, by where it is as well as by its name: nothing but the system can put one there.
    static func isLoginWindow(_ pid: pid_t) -> Bool {
        guard let app = NSRunningApplication(processIdentifier: pid) else { return false }
        return app.bundleIdentifier == "com.apple.loginwindow" && app.executableURL?.path.hasPrefix("/System/Library/CoreServices/loginwindow.app/") == true
    }

    /// Whether the login window is what the keyboard goes to, and whether its password field has it.
    private static func keyboardIsWithLoginWindow() -> (app: Bool, field: Bool) {
        let all = AXUIElementCreateSystemWide()
        AXUIElementSetMessagingTimeout(all, 1)
        func focused(_ what: String) -> AXUIElement? {
            var found: CFTypeRef?
            guard AXUIElementCopyAttributeValue(all, what as CFString, &found) == .success, let e = found, CFGetTypeID(e) == AXUIElementGetTypeID() else { return nil }
            var pid: pid_t = 0
            let element = e as! AXUIElement
            return AXUIElementGetPid(element, &pid) == .success && isLoginWindow(pid) ? element : nil
        }
        var kind: CFTypeRef?
        let field = focused(kAXFocusedUIElementAttribute).map { AXUIElementCopyAttributeValue($0, kAXSubroleAttribute as CFString, &kind) == .success && kind as? String == kAXSecureTextFieldSubrole as String } ?? false
        return (focused(kAXFocusedApplicationAttribute) != nil, field)
    }
}

/// How an unlock ended. Only `unlocked` opened the screen with the password; with `wrong`, `none` and `unexpected` nothing was typed, or no more than up to where it changed.
public enum UnlockEnd: String {
    case unlocked
    /// It was open once the display was on: nothing to type, and nothing to lock again.
    case open
    /// It isn't this Mac's password: macOS's own check said so.
    case wrong
    /// None was given, and none is kept.
    case none
    /// The lock screen wasn't as expected.
    case unexpected
    /// Typed, and the screen stayed locked.
    case stayed
}

/// The steps in their order, on parts a test can stand in for.
public struct Unlocker {
    public var check: (String) -> Bool
    public var wake: () -> Bool
    public var signs: () -> LockSigns
    /// Types one character; Return; empties the field first.
    public var clear: () -> Void, type: (Character) -> Void, enter: () -> Void
    public var now: () -> Double, pause: (Double) -> Void

    public init(check: @escaping (String) -> Bool, wake: @escaping () -> Bool, signs: @escaping () -> LockSigns, clear: @escaping () -> Void, type: @escaping (Character) -> Void,
                enter: @escaping () -> Void, now: @escaping () -> Double, pause: @escaping (Double) -> Void) {
        self.check = check; self.wake = wake; self.signs = signs; self.clear = clear; self.type = type; self.enter = enter; self.now = now; self.pause = pause
    }

    /// One try. `signsFor`: how long the lock screen may take to come up; `openFor`: how long it may take to open.
    public func run(_ password: String?, signsFor: Double = 5, openFor: Double = 12) -> UnlockEnd {
        guard let password = password, !password.isEmpty else { return .none }
        guard check(password) else { return .wrong }
        guard wake() else { return .unexpected }
        // Woken within the time in which macOS asks for no password: it is open, and there is nothing to type.
        let end = now() + signsFor
        while !signs().right {
            if !signs().locked && signs().mine { return .open }
            guard now() < end else { return .unexpected }
            pause(0.1)
        }
        clear()
        for c in password {
            guard signs().right else { return .unexpected }
            type(c)
        }
        guard signs().right else { return .unexpected }
        enter()
        let open = now() + openFor
        while signs().locked {
            guard now() < open else { return .stayed }
            pause(0.1)
        }
        return .unlocked
    }

    /// On this Mac.
    public static func here(_ awake: Awake) -> Unlocker {
        let source = CGEventSource(stateID: .hidSystemState)
        func press(_ code: CGKeyCode, _ flags: CGEventFlags = [], _ text: [UniChar]? = nil) {
            for down in [true, false] {
                guard let e = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down) else { continue }
                e.flags = flags
                if let text = text { e.keyboardSetUnicodeString(stringLength: text.count, unicodeString: text) }
                e.post(tap: .cghidEventTap)
                usleep(8_000)
            }
        }
        return Unlocker(
            check: OwnPassword.isRight, wake: { awake.ensureAwake() }, signs: LockSigns.now,
            clear: { press(0, .maskCommand); press(51) }, type: { press(0, [], Array(String($0).utf16)) }, enter: { press(36) },
            now: { ProcessInfo.processInfo.systemUptime }, pause: { usleep(useconds_t($0 * 1e6)) })
    }

    /// Locks the screen as the person does it, with Control, Command and Q. Whether it is locked.
    public static func lock() -> Bool {
        let source = CGEventSource(stateID: .hidSystemState)
        for down in [true, false] {
            let e = CGEvent(keyboardEventSource: source, virtualKey: 12, keyDown: down)
            e?.flags = [.maskControl, .maskCommand]
            e?.post(tap: .cghidEventTap)
            usleep(20_000)
        }
        let end = Date().addingTimeInterval(6)
        while Date() < end { if LoginSession.current().locked { return true }; usleep(100_000) }
        return false
    }
}

/// This user's own password on this Mac: checked by macOS, and kept, when the person wants that, where only this program reads it.
public enum OwnPassword {
    /// Open Directory's own check. It types nothing and signs nobody in.
    public static func isRight(_ password: String) -> Bool { isRight(password, of: NSUserName()) }
    public static func isRight(_ password: String, of user: String) -> Bool {
        guard let node = try? ODNode(session: ODSession.default(), type: ODNodeType(kODNodeTypeAuthentication)),
              let record = try? node.record(withRecordType: kODRecordTypeUsers, name: user, attributes: nil) else { return false }
        return (try? record.verifyPassword(password)) != nil
    }
}

/// One item of the login Keychain, made by this program: macOS gives it to nobody else without asking the person, and to every later build signed alike.
/// It isn't synced. Nothing here ever asks: where macOS would, the item counts as not there.
public struct KeptPassword {
    let service: String, account: String
    /// A test's own keychain; nil is the person's.
    let keychain: SecKeychain?

    public init(service: String, account: String = NSUserName(), keychain: SecKeychain? = nil) { self.service = service; self.account = account; self.keychain = keychain }

    private var query: [String: Any] {
        var q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
        if let k = keychain { q[kSecMatchSearchList as String] = [k] }
        return q
    }
    private func quietly<T>(_ f: () -> T) -> T {
        var was: DarwinBoolean = true
        SecKeychainGetUserInteractionAllowed(&was)
        SecKeychainSetUserInteractionAllowed(false)
        defer { SecKeychainSetUserInteractionAllowed(was.boolValue) }
        return f()
    }

    /// Whether there is one this program can read: any other is of no use.
    public func has() -> Bool { read() != nil }
    public func read() -> String? {
        quietly {
            var q = query, out: CFTypeRef?
            q[kSecReturnData as String] = true
            guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
            return String(data: d, encoding: .utf8)
        }
    }
    /// A new one takes the old one's place, as a new item, so its reader is always this program.
    @discardableResult public func keep(_ password: String) -> Bool {
        quietly {
            SecItemDelete(query as CFDictionary)
            var q: [String: Any] = [
                kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account,
                kSecAttrLabel as String: "MOSS Screen: the password that unlocks this Mac", kSecValueData as String: Data(password.utf8), kSecAttrSynchronizable as String: false,
            ]
            if let k = keychain { q[kSecUseKeychain as String] = k }
            return SecItemAdd(q as CFDictionary, nil) == errSecSuccess
        }
    }
    /// What is kept once an unlock ended: the typed one when the person wants that and it is right; none any more when the kept one is no longer right, so
    /// the next card says so and has its field. Else nothing changes: one typed for this once is never kept, and takes none away.
    public func after(_ end: UnlockEnd, typed: Bool, keep wanted: Bool, _ given: String?) {
        if typed {
            if wanted, let given = given, end != .wrong, end != .none { keep(given) }
        } else if end == .wrong { forget() }
    }
    /// Whether none is left.
    @discardableResult public func forget() -> Bool {
        quietly { let s = SecItemDelete(query as CFDictionary); return s == errSecSuccess || s == errSecItemNotFound }
    }
}

/// Whether the person has begun to use this Mac: a key, a press or a move that came from no program. Listens only while it is held.
public final class PersonWatch: @unchecked Sendable {
    private let lock = NSLock()
    private var used = false
    private var tap: CFMachPort?
    private var loop: CFRunLoop?

    private let onUse: () -> Void

    /// `onUse` hears the first of it, on this watch's own thread.
    public init(onUse: @escaping () -> Void = {}) { self.onUse = onUse }
    public var hasUsed: Bool { lock.lock(); defer { lock.unlock() }; return used }

    /// False when macOS doesn't let this program listen: then nobody can say whether the person uses it.
    @discardableResult public func start() -> Bool {
        lock.lock(); used = false; lock.unlock()
        let types: [CGEventType] = [.keyDown, .leftMouseDown, .rightMouseDown, .mouseMoved, .scrollWheel, .leftMouseDragged]
        let mask = types.reduce(CGEventMask(0)) { $0 | (1 << $1.rawValue) }
        let me = Unmanaged.passUnretained(self).toOpaque()
        if tap != nil { return true }
        guard let made = CGEvent.tapCreate(tap: .cghidEventTap, place: .headInsertEventTap, options: .listenOnly, eventsOfInterest: mask, callback: { _, type, event, me in
            let watch = Unmanaged<PersonWatch>.fromOpaque(me!).takeUnretainedValue()
            if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput { watch.again() } else if PersonWatch.isPersons(event.getIntegerValueField(.eventSourceUnixProcessID)) { watch.mark() }
            return Unmanaged.passUnretained(event)
        }, userInfo: me) else { return false }
        tap = made
        let ready = DispatchSemaphore(value: 0)
        Thread.detachNewThread { [weak self] in
            guard let self = self, let src = CFMachPortCreateRunLoopSource(nil, made, 0) else { ready.signal(); return }
            self.loop = CFRunLoopGetCurrent()
            CFRunLoopAddSource(CFRunLoopGetCurrent(), src, .commonModes)
            ready.signal()
            CFRunLoopRun()
        }
        ready.wait()
        return true
    }
    public func stop() {
        if let t = tap { CGEvent.tapEnable(tap: t, enable: false); CFMachPortInvalidate(t) }
        if let l = loop { CFRunLoopStop(l) }
        tap = nil; loop = nil
    }

    /// An event a program made names that program; one from a keyboard or a mouse names none.
    public static func isPersons(_ madeBy: Int64) -> Bool { madeBy == 0 }
    private func mark() {
        lock.lock(); let first = !used; used = true; lock.unlock()
        if first { onUse() }
    }
    private func again() { if let t = tap { CGEvent.tapEnable(tap: t, enable: true) } }
}
