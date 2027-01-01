import XCTest
@testable import ScreenCore

private let RIGHT = LockSigns(locked: true, mine: true, onScreen: true, inFront: true, secure: true, field: true)

/// A Mac whose lock screen takes a made-up password. Only waiting moves its clock.
private final class FakeMac {
    let password = "made up for a test"
    var signs = RIGHT, typed = "", said: [String] = [], time = 0.0
    /// What the lock screen becomes once this many characters are typed.
    var changesAfter: (Int, LockSigns)?
    var opens = true
    func unlocker() -> Unlocker {
        Unlocker(
            check: { self.said.append("check"); return $0 == self.password }, wake: { self.said.append("wake"); return true },
            signs: { if let (n, s) = self.changesAfter, self.typed.count >= n { return s }; return self.signs },
            clear: { self.said.append("clear") }, type: { self.typed.append($0) },
            enter: { self.said.append("return"); if self.typed == self.password && self.opens { self.signs.locked = false } },
            now: { self.time }, pause: { self.time += $0 })
    }
}

final class UnlockTests: XCTestCase {
    func testThePasswordIsCheckedFirstThenTypedWithReturnAndTheScreenIsOpen() {
        let mac = FakeMac()
        XCTAssertEqual(mac.unlocker().run(mac.password), .unlocked)
        XCTAssertEqual(mac.typed, mac.password)
        XCTAssertEqual(mac.said, ["check", "wake", "clear", "return"])
    }

    func testAWrongPasswordIsSaidAndNothingIsTyped() {
        let mac = FakeMac()
        XCTAssertEqual(mac.unlocker().run("another"), .wrong)
        XCTAssertEqual(mac.unlocker().run(nil), .none)
        XCTAssertEqual(mac.unlocker().run(""), .none)
        XCTAssertEqual([mac.typed, mac.said.joined(separator: " ")], ["", "check"])
    }

    func testNothingIsTypedWhereTheLockScreenIsNotThisUsersOwnAsExpected() {
        for change in [\LockSigns.mine, \.onScreen, \.inFront, \.secure, \.field] {
            let mac = FakeMac()
            mac.signs[keyPath: change] = false
            XCTAssertEqual(mac.unlocker().run(mac.password), .unexpected)
            XCTAssertEqual(mac.typed, "")
            XCTAssertFalse(mac.said.contains("return"))
        }
    }

    func testItStopsAtTheCharacterWhereSomethingChanges() {
        let mac = FakeMac()
        var other = RIGHT; other.inFront = false
        mac.changesAfter = (4, other)
        XCTAssertEqual(mac.unlocker().run(mac.password), .unexpected)
        XCTAssertEqual(mac.typed, String(mac.password.prefix(4)))
        XCTAssertFalse(mac.said.contains("return"))
    }

    func testAScreenThatStaysLockedIsSaidSoAfterOneTry() {
        let mac = FakeMac(); mac.opens = false
        XCTAssertEqual(mac.unlocker().run(mac.password), .stayed)
        XCTAssertEqual(mac.said.filter { $0 == "return" }.count, 1)
    }

    func testAMacThatIsOpenOnceItsDisplayIsOnNeedsNothingTypedAndIsNotLockedAfter() {
        let mac = FakeMac(); mac.signs = LockSigns(locked: false, mine: true, onScreen: true, inFront: false, secure: false, field: false)
        XCTAssertEqual(mac.unlocker().run(mac.password), .open)
        XCTAssertEqual(mac.typed, "")
    }

    func testOnlyInputThatNoProgramMadeIsThePersons() {
        XCTAssertTrue(PersonWatch.isPersons(0))
        XCTAssertFalse(PersonWatch.isPersons(Int64(getpid())))
    }

    /// A keychain file of the test's own, on a runner only.
    private func onARunnersKeychain(_ row: (KeptPassword) throws -> Void) throws {
        guard ProcessInfo.processInfo.environment["GITHUB_ACTIONS"] == "true" else { throw XCTSkip("a runner's row") }
        let path = NSTemporaryDirectory() + "moss-unlock-\(UUID().uuidString).keychain"
        var made: SecKeychain?
        let word = UUID().uuidString
        XCTAssertEqual(SecKeychainCreate(path, UInt32(word.utf8.count), word, false, nil, &made), errSecSuccess)
        let keychain = try XCTUnwrap(made)
        defer { SecKeychainDelete(keychain) }
        try row(KeptPassword(service: "moss.unlock.test", account: "someone", keychain: keychain))
    }

    func testAPasswordIsKeptReadReplacedAndDeleted() throws { try onARunnersKeychain { kept in
        XCTAssertFalse(kept.has())
        XCTAssertNil(kept.read())
        XCTAssertTrue(kept.keep("made up"))
        XCTAssertTrue(kept.keep("made up anew"))
        XCTAssertTrue(kept.has())
        XCTAssertEqual(kept.read(), "made up anew")
        XCTAssertTrue(kept.forget())
        XCTAssertFalse(kept.has())
        XCTAssertTrue(kept.forget())
    } }

    func testOneTypedForThisOnceIsNotKeptAndLeavesTheKeptOne() throws { try onARunnersKeychain { kept in
        kept.after(.unlocked, typed: true, keep: false, "made up")
        XCTAssertFalse(kept.has())
        kept.keep("kept before")
        for end in [UnlockEnd.unlocked, .wrong, .unexpected, .stayed] { kept.after(end, typed: true, keep: false, "made up") }
        XCTAssertEqual(kept.read(), "kept before")
    } }

    func testWithAlwaysAllowTheTypedOneIsKeptUnlessItWasWrong() throws { try onARunnersKeychain { kept in
        kept.after(.wrong, typed: true, keep: true, "another")
        kept.after(.none, typed: true, keep: true, nil)
        XCTAssertFalse(kept.has())
        kept.after(.unlocked, typed: true, keep: true, "made up")
        XCTAssertEqual(kept.read(), "made up")
    } }

    func testAKeptOneThatIsNoLongerRightGoesAndAnyOtherEndLeavesIt() throws { try onARunnersKeychain { kept in
        kept.keep("made up")
        for end in [UnlockEnd.unlocked, .open, .unexpected, .stayed] { kept.after(end, typed: false, keep: false, kept.read()) }
        XCTAssertTrue(kept.has())
        kept.after(.wrong, typed: false, keep: false, kept.read())
        XCTAssertFalse(kept.has())
    } }
}
