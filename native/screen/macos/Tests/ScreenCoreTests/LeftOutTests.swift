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
}
