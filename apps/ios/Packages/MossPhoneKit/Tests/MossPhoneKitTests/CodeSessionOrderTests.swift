import XCTest
@testable import MossPhoneKit

final class CodeSessionOrderTests: XCTestCase {
    func testStatusLabelsSortTogetherAndUnlabelledRowsStayAvailable() {
        var rows = Array(SampleData.sessions.prefix(3))
        for i in rows.indices { rows[i].pinned = false }
        rows[0].label = "Review"
        rows[1].label = nil
        rows[2].label = "Done"
        let sorted = CodeSessionOrder.label.ordered(rows, waiting: [], newestFirst: true)
        XCTAssertEqual(sorted.map(\.label), ["Done", "Review", nil])
    }

    func testPinnedFirstForEveryOrderAndDirection() {
        var rows = Array(SampleData.sessions.prefix(3))
        rows[1].pinned = true
        for order in CodeSessionOrder.allCases {
            for newest in [false, true] {
                XCTAssertEqual(order.ordered(rows, waiting: ["c3"], newestFirst: newest).first?.id, rows[1].id)
            }
        }
    }

    func testPhoneEditAndFileWireShapes() throws {
        let edit = try JSONEncoder().encode(SessionEdit.pinned(false))
        XCTAssertEqual(try JSONDecoder().decode([String: Bool].self, from: edit), ["pinned": false])
        let page = try JSONDecoder().decode(SessionFilePage.self, from: Data(#"{"data":"YWJj","modified":123,"size":3}"#.utf8))
        XCTAssertEqual(page.data, Data("abc".utf8))
        XCTAssertNil(page.next)
        let changes = try JSONDecoder().decode(SessionChanges.self, from: Data(#"{"files":[{"path":"file","status":"modified","added":1,"removed":0,"hunks":[{"header":"@@","lines":[{"kind":"add","new":1,"text":"hello"}]}]}]}"#.utf8))
        XCTAssertEqual(changes.files.first?.hunks?.first?.lines.first?.text, "hello")
    }

    @MainActor func testASessionKeepsItsEnvironmentAwakeAndTurnsAConnectorOff() async throws {
        let model = SessionsListModel(client: FakeEngineClient())
        try await model.setOption(session: "c2", .awake(true))
        try await model.setOption(session: "c2", .connector("issues", false))
        let now = try await model.options(session: "c2")
        XCTAssertTrue(now.awake)
        XCTAssertEqual(now.connectors.map { [$0.id, "\($0.on)"] }, [["calendar", "true"], ["issues", "false"], ["walks", "true"]])
        let page = try XCTUnwrap(now.connectors.first { $0.id == "walks" }?.pages.first)
        XCTAssertEqual(page.name, "Weekly distance")
        let opened = try await model.pageClient.openPage(session: "c2", call: page.id)
        XCTAssertEqual(opened.from, "walks")
        let other = try await model.options(session: "c1")
        XCTAssertFalse(other.awake)
    }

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
