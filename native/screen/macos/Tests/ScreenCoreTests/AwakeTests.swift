import XCTest
@testable import ScreenCore

final class LoginSessionTests: XCTestCase {
    func testALockedScreenAndAnotherUsersAreRead() {
        XCTAssertEqual(LoginSession(["CGSSessionScreenIsLocked": NSNumber(value: true), "kCGSSessionOnConsoleKey": NSNumber(value: true)]), LoginSession(locked: true, onScreen: true))
        XCTAssertEqual(LoginSession(["kCGSSessionOnConsoleKey": NSNumber(value: false)]), LoginSession(locked: false, onScreen: false))
    }

    func testMissingKeysAreAnOrdinarySession() {
        XCTAssertEqual(LoginSession([:]), LoginSession(locked: false, onScreen: true))
    }
}

/// A Mac whose lock mark goes `after` seconds after its display came on (never: nil), with a clock that only waiting moves.
private final class FakeMac {
    var on: Bool, wakes = true, clearsAfter: Double?, time = 100.0, said: [String] = []
    private var onAt: Double?
    init(on: Bool, clearsAfter: Double?) { self.on = on; self.clearsAfter = clearsAfter }

    func look(_ wokenAt: inout Double?) -> ScreenLook {
        ScreenLook.take(
            wokenAt: &wokenAt, displayAwake: { self.on },
            wake: { self.said.append("wake"); self.on = self.wakes; self.onAt = self.time; return self.on },
            locked: {
                self.said.append(self.on ? "locked?" : "locked? while off")
                guard let after = self.clearsAfter else { return true }
                return self.time - (self.onAt ?? -.infinity) < after
            },
            now: { self.time }, pause: { self.time += 0.1 })
    }
}

final class ScreenLookTests: XCTestCase {
    func testTheDisplayIsWokenFirstAndOnlyThenAskedWhetherItIsLocked() {
        let mac = FakeMac(on: false, clearsAfter: 0)
        var woken: Double?
        XCTAssertEqual(mac.look(&woken), ScreenLook(awake: true, locked: false))
        XCTAssertEqual(mac.said, ["wake", "locked?"])
    }

    func testALockMarkThatGoesSoonAfterTheDisplayCameOnIsNoLock() {
        let mac = FakeMac(on: false, clearsAfter: 3)
        var woken: Double?
        XCTAssertEqual(mac.look(&woken), ScreenLook(awake: true, locked: false))
        XCTAssertEqual(mac.time, 103, accuracy: 0.2)
    }

    func testAMacThatStaysLockedIsSaidLockedAfterAFewSecondsAndAtOnceFromThenOn() {
        let mac = FakeMac(on: false, clearsAfter: nil)
        var woken: Double?
        XCTAssertEqual(mac.look(&woken), ScreenLook(awake: true, locked: true))
        XCTAssertEqual(mac.time, 105, accuracy: 0.2)
        let before = mac.time
        XCTAssertEqual(mac.look(&woken), ScreenLook(awake: true, locked: true))
        XCTAssertEqual(mac.time, before)
    }

    func testALockedMacWhoseDisplayIsOnIsSaidLockedAtOnce() {
        let mac = FakeMac(on: true, clearsAfter: nil)
        var woken: Double?
        XCTAssertEqual(mac.look(&woken), ScreenLook(awake: true, locked: true))
        XCTAssertEqual(mac.time, 100)
        XCTAssertEqual(mac.said, ["locked?"])
    }

    func testAMacWithNoDisplayToWakeIsNotSaidLocked() {
        let mac = FakeMac(on: false, clearsAfter: nil)
        mac.wakes = false
        var woken: Double?
        XCTAssertEqual(mac.look(&woken), ScreenLook(awake: false, locked: false))
        XCTAssertEqual(mac.said, ["wake"])
    }
}
