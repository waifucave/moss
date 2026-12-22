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
