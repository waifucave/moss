import XCTest
@testable import MossPhoneKit

final class CodeSessionOrderTests: XCTestCase {
    func testPriorityUsesLiveCardsBeforeActivityAndRespectsTimeDirection() {
        let rows = Array(SampleData.sessions.prefix(3))
        XCTAssertEqual(CodeSessionOrder.priority.ordered(rows, waiting: ["c3"], newestFirst: true).map(\.id),
                       ["c2", "c3", "c1"])
        XCTAssertEqual(CodeSessionOrder.priority.ordered(rows, waiting: ["c3"], newestFirst: false).map(\.id),
                       ["c3", "c2", "c1"])
        XCTAssertEqual(CodeSessionOrder.time.ordered(rows, waiting: ["c3"], newestFirst: true).map(\.id),
                       ["c1", "c2", "c3"])
        XCTAssertEqual(CodeSessionOrder.project.ordered(rows, waiting: [], newestFirst: false).map(\.id),
                       ["c3", "c2", "c1"])
    }
}
