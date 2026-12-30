import XCTest
@testable import MossPhoneKit

/// A session's background tasks while the link comes and goes.
@MainActor
final class CodeTasksHuntTests: XCTestCase {
    func testAReadingThatFailsKeepsTheTasks() async {
        let board = WorkBoard("c3", FakeEngineClient(scenario: .work))
        XCTAssertFalse(board.asked)
        await board.refresh()
        let had = board.list
        XCTAssertNotNil(had)
        XCTAssertTrue(board.asked)
        await board.refresh { throw SessionPanelUnavailable() }
        XCTAssertEqual(board.list, had)
    }
}
