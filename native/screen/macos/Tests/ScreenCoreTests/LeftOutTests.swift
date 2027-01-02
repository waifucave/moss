import CoreGraphics
import XCTest
@testable import ScreenCore

final class LeftOutTests: XCTestCase {
    func testOnlyOurWindowsThatAskedAreLeftOut() {
        func window(_ id: Int, pid: Int, sharing: Int?) -> [String: Any] {
            var w: [String: Any] = [kCGWindowNumber as String: id, kCGWindowOwnerPID as String: pid]
            if let sharing { w[kCGWindowSharingState as String] = sharing }
            return w
        }
        let list = [window(1, pid: 10, sharing: 0), window(2, pid: 10, sharing: 1), window(3, pid: 99, sharing: 0), window(4, pid: 10, sharing: nil)]
        XCTAssertEqual(LeftOut.ids(in: list) { $0 == 10 }, [1])
        XCTAssertEqual(LeftOut.ids(in: []) { _ in true }, [])
    }

    func testAfterAWordItLooksAtOnceAFewTimesMoreAndThenOnceASecondAgain() {
        var t = LookTimes()
        XCTAssertEqual(t.wait, 1)
        t.looked(onWord: false)
        XCTAssertEqual(t.wait, 1)
        t.looked(onWord: true)
        var waits: [Double] = []
        for _ in 0..<4 { waits.append(t.wait); t.looked(onWord: false) }
        XCTAssertEqual(waits, [0.03, 0.1, 0.3, 1])
        XCTAssertTrue(t.atRest)
        t.onceMore()
        XCTAssertEqual(t.wait, 0.3)
        // Another word in between begins them anew.
        t.looked(onWord: true); t.looked(onWord: false); t.looked(onWord: true)
        XCTAssertEqual(t.wait, 0.03)
    }

    func testTheFilterIsMadeAgainForOtherWindowsAndNotForOnesThatMoved() {
        var f = FilterInForce(wanted: [1], found: [1])
        XCTAssertTrue(f.stands(for: [1]))
        XCTAssertFalse(f.stands(for: [1, 2]))
        f.made(wanted: [1, 2], found: [1, 2])
        XCTAssertTrue(f.stands(for: [1, 2]))
        XCTAssertFalse(f.stands(for: [2]), "one that went is in the pictures' account again")
        // Made once more a moment after the change, and then not again.
        XCTAssertTrue(f.young)
        f.made(wanted: [1, 2], found: [1, 2])
        XCTAssertFalse(f.young)
    }

    func testAWindowTheCaptureDoesNotKnowYetIsAskedForAgainAndThenLetBe() {
        var f = FilterInForce(wanted: [1, 2], found: [1])
        XCTAssertFalse(f.stands(for: [1, 2]))
        f.made(wanted: [1, 2], found: [1, 2])
        XCTAssertTrue(f.stands(for: [1, 2]))
        var never = FilterInForce(wanted: [3], found: [])
        for _ in 1..<FilterInForce.tries { XCTAssertFalse(never.stands(for: [3])); never.made(wanted: [3], found: []) }
        XCTAssertTrue(never.stands(for: [3]))
    }

    func testAWordGivenOnThisMacIsHeardAndSeveralAreOne() {
        let w = WindowsWord()
        XCTAssertFalse(w.wait(seconds: 0))
        let heard = expectation(description: "heard")
        DispatchQueue.global().async { if w.wait(seconds: 5) { heard.fulfill() } }
        DistributedNotificationCenter.default().postNotificationName(LeftOut.word, object: nil, userInfo: nil, deliverImmediately: true)
        wait(for: [heard], timeout: 6)
    }
}
