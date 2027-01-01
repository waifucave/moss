import MossEngineClient
import MossPhoneCore
import MossPhoneKit
import XCTest
@testable import MossEngineCore

/// The core's records of a coding session's quiet lines as the conversation's model.
final class QuietLineMappingTests: XCTestCase {
    private func item(_ kind: MossPhoneCore.ItemKind, reportOf: String? = nil) -> LinkItem {
        Records.item(MossPhoneCore.SessionItem(id: "c1#7", session: "c1", seq: 7, at: 9, late: false, kind: kind, reportOf: reportOf))
    }

    func testEachRecordIsItsLine() {
        XCTAssertEqual(item(.connectionProblem), .message(.quiet(.connection, id: "c1#7", at: 9)))
        XCTAssertEqual(item(.compacted(tokens: 317_842)), .message(.quiet(.compacted(tokens: 317_842), id: "c1#7", at: 9)))
        XCTAssertEqual(item(.compacted(tokens: nil)), .message(.quiet(.compacted(tokens: nil), id: "c1#7", at: 9)))
        for (end, how) in [(MossPhoneCore.TaskEnd.completed, FinishedTask.End.completed), (.failed, .failed), (.stopped, .stopped)] {
            XCTAssertEqual(item(.taskEnded(task: "a", title: "Count the crates", end: end)), .message(.quiet(.ended(FinishedTask(title: "Count the crates", end: how), task: "a"), id: "c1#7", at: 9)))
        }
        XCTAssertEqual(item(.retrying(attempt: 3, most: 10, waitMs: 8000)), .retrying(TurnRetry(attempt: 3, most: 10, wait: 8000)))
        XCTAssertEqual(item(.turnStarted(messages: [4], tellsSent: false)), .turnStarted(messages: [4], at: 9))
        XCTAssertEqual(item(.turnStarted(messages: [4], tellsSent: true)), .turnStarted(messages: [4], at: 9, tellsSent: true))
        XCTAssertEqual(item(.other(kind: "assistant_delta")), .answering)
        guard case .message(let note) = item(.note(label: "Background command", text: "Two labels were missing.", approval: nil, told: nil), reportOf: "a") else { return XCTFail("a note") }
        XCTAssertEqual(note.reportOf, "a")
    }
}
