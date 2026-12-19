import XCTest
@testable import MossPhoneKit

final class TabHitMapTests: XCTestCase {
    func testReturningToStartDoesNotCommitAnotherTab() {
        let map = TabHitMap(count: 3, rtl: false)
        let path: [CGFloat] = [42, 105, 212, 135, 44]
        XCTAssertEqual(path.map { map.index(at: $0) }, [0, 1, 2, 1, 0])
        XCTAssertNil(map.release(at: path.last!, from: 0))
        XCTAssertEqual(map.release(at: 215, from: 0), 2)
        XCTAssertEqual(map.index(at: -40), 0)
        XCTAssertEqual(map.index(at: 300), 2)
        XCTAssertEqual(TabHitMap(count: 3, rtl: true).index(at: 220), 0)
    }
}
