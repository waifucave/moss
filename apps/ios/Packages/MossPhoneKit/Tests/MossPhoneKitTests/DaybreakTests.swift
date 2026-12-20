import XCTest
@testable import MossPhoneKit

final class DaybreakTests: XCTestCase {
    func testNetworkLossTakesPrecedenceOverHostTimeout() {
        XCTAssertEqual(DaybreakPhase.link(offline: true, slow: false, expired: false), .offline)
        XCTAssertEqual(DaybreakPhase.link(offline: true, slow: true, expired: true), .offline)
        XCTAssertEqual(DaybreakPhase.link(offline: false, slow: true, expired: true), .unavailable)
    }

    func testLongWaitDoesNotClaimTheHostIsUnavailable() {
        XCTAssertEqual(DaybreakPhase.link(offline: false, slow: false, expired: false), .reaching)
        XCTAssertEqual(DaybreakPhase.link(offline: false, slow: true, expired: false), .waiting)
    }
}
