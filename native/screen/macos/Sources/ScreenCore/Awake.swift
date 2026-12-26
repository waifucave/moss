import Foundation
import CoreGraphics
import IOKit.pwr_mgt

/// The display's sleep while a person watches from elsewhere, or a bot works on the screen: it wakes, as by a key pressed at the Mac, and while a
/// stream or the work runs it does not go to sleep by itself. A Mac that is itself asleep is not reached by any of this.
public final class Awake: @unchecked Sendable {
    private let lock = NSLock()
    private var held: IOPMAssertionID?
    private var activity = IOPMAssertionID(0)
    /// What `pmset -g assertions` calls it.
    private let name: String

    public init(name: String = "Watched with MOSS") { self.name = name }

    /// Counts as a person at the Mac: the display wakes.
    public func wake() {
        lock.lock(); defer { lock.unlock() }
        IOPMAssertionDeclareUserActivity(name as CFString, kIOPMUserActiveLocal, &activity)
    }

    /// The display stays on until `release`.
    public func hold() {
        lock.lock(); defer { lock.unlock() }
        guard held == nil else { return }
        var id = IOPMAssertionID(0)
        if IOPMAssertionCreateWithName(kIOPMAssertionTypePreventUserIdleDisplaySleep as CFString, IOPMAssertionLevel(kIOPMAssertionLevelOn),
                                       name as CFString, &id) == kIOReturnSuccess { held = id }
    }

    public func release() {
        lock.lock(); defer { lock.unlock() }
        if let id = held { IOPMAssertionRelease(id) }
        held = nil
    }

    /// Whether there is a display and it is awake.
    public static func displayAwake() -> Bool {
        var n: UInt32 = 0
        CGGetActiveDisplayList(0, nil, &n)
        return n > 0 && CGDisplayIsAsleep(CGMainDisplayID()) == 0
    }

    /// Wakes the display when it sleeps and waits for it, at most `seconds`. Whether it is awake.
    @discardableResult
    public func ensureAwake(seconds: Double = 4) -> Bool {
        if Awake.displayAwake() { return true }
        let end = Date().addingTimeInterval(seconds)
        repeat {
            wake()
            usleep(100_000)
            if Awake.displayAwake() { return true }
        } while Date() < end
        return false
    }
}

/// The login session this process runs in, as macOS says it.
public struct LoginSession: Equatable {
    /// The screen is locked: what is seen is the lock screen.
    public var locked: Bool
    /// The session is the one on the screen; false after a switch to another user.
    public var onScreen: Bool

    public init(locked: Bool, onScreen: Bool) {
        self.locked = locked
        self.onScreen = onScreen
    }

    /// From the session dictionary; a key that is missing reads as unlocked and on the screen.
    public init(_ d: [String: Any]) {
        locked = (d["CGSSessionScreenIsLocked"] as? NSNumber)?.boolValue ?? false
        onScreen = (d["kCGSSessionOnConsoleKey"] as? NSNumber)?.boolValue ?? true
    }

    public static func current() -> LoginSession {
        LoginSession((CGSessionCopyCurrentDictionary() as? [String: Any]) ?? [:])
    }
}

/// Whether the screen can be worked on: the display is on, and the session isn't locked.
public struct ScreenLook: Equatable {
    public var awake: Bool
    public var locked: Bool

    public init(awake: Bool, locked: Bool) {
        self.awake = awake
        self.locked = locked
    }

    /// Wakes the display first, and asks only once it is on whether the screen is locked. macOS says "locked" of a display that is merely off, also where
    /// it asks for no password yet, and takes that back a moment after the display came on: a display that has just been woken gets `settle` seconds for it.
    /// `wokenAt`: when that was, kept from one look to the next.
    public static func take(wokenAt: inout Double?, settle: Double = 5, displayAwake: () -> Bool, wake: () -> Bool, locked: () -> Bool, now: () -> Double, pause: () -> Void) -> ScreenLook {
        if !displayAwake() {
            guard wake() else { return ScreenLook(awake: false, locked: false) }
            wokenAt = now()
        }
        while locked() {
            guard let at = wokenAt, now() - at < settle else { return ScreenLook(awake: true, locked: true) }
            pause()
        }
        return ScreenLook(awake: true, locked: false)
    }
}
