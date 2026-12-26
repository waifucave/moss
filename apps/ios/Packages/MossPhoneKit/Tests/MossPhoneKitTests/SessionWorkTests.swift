import XCTest
@testable import MossPhoneKit

@MainActor
final class SessionWorkTests: XCTestCase {
    func testOlderEngineOffersNoListAndWorkReadsNoOutputUntilOpened() async throws {
        let old = WorkBoard("c3", FakeEngineClient(scenario: .quiet))
        await old.refresh()
        XCTAssertNil(old.list)
        let client = FakeEngineClient(scenario: .work)
        let board = WorkBoard("c3", client)
        await board.refresh()
        let list = try XCTUnwrap(board.list)
        XCTAssertEqual(list.live("watch")?.id, "tests")
        XCTAssertNil(list.live("unrelated"))
        let reads = await client.outputReads
        XCTAssertEqual(reads, 0)
        let output = try await client.taskPrint("c3", task: "tests")
        XCTAssertTrue(output.command?.hasSuffix("--reporter verbose") == true)
        XCTAssertTrue(output.text.contains("12 passed"))
        let stopped = try await client.stopTask("c3", task: "tests")
        XCTAssertEqual(stopped, 1)
        await board.refresh()
        XCTAssertNil(board.list?.live("watch"))
        XCTAssertEqual(board.list?.running, 1)
        try await client.clearTasks("c3")
        await board.refresh()
        XCTAssertEqual(board.list?.tasks.map(\.id), ["review"])
    }

    func testOnlyRunningOutputWithAnExactStepGetsALink() throws {
        let text = #"{"tasks":[{"id":"a","kind":"command","state":"running","title":"One","step":"s","canStop":false,"failed":0,"startedAt":1}],"running":1,"finished":0}"#
        var list = try JSONDecoder().decode(SessionWork.self, from: Data(text.utf8))
        XCTAssertNil(list.live("s"))
        list.tasks[0].output = true
        XCTAssertEqual(list.live("s")?.id, "a")
        list.tasks[0].endedAt = 3
        XCTAssertNil(list.live("s"))
    }

    func testStartReportsOnlyWhatWasConfirmedAndFoldsAPagedResult() {
        func message(_ name: String?, _ failed: Bool?, _ mark: WorkStep.Mark?) -> ChatMessage {
            var row = ChatMessage(id: name == nil ? "s#2" : "s#1", role: .note, text: "", at: 1)
            row.step = WorkStep(call: "one", name: name, failed: failed, mark: mark)
            return row
        }
        let call = message("Sessions", nil, .starting)
        XCTAssertEqual(workRows([call]).first?.step?.words, "Starting a session")
        let failed = message(nil, true, nil)
        XCTAssertTrue(workRows([failed]).isEmpty)
        XCTAssertEqual(workRows([call, failed]).map { $0.step?.words }, ["Couldn't start a session"])
        XCTAssertEqual(workRows([call, message(nil, false, nil)]).first?.step?.words, "Tried to start a session")
        XCTAssertEqual(workRows([call, message(nil, false, .started("s2"))]).first?.step?.started, "s2")
        XCTAssertEqual(workRows([call, message(nil, true, .unsent)]).first?.step?.words, "Couldn't send the task to the new session")
        XCTAssertEqual(workRows([call, message(nil, true, .stopped)]).first?.step?.words, "Tried to start a session (1 stopped)")
    }

    func testOverviewKeepsTheChosenPositions() {
        XCTAssertEqual(OverviewOrder.sections(""), OverviewOrder.names)
        XCTAssertEqual(OverviewOrder.sections("tasks,environment,unknown,tasks"), ["tasks", "environment", "agents", "connectors", "outputs", "changes", "pins"])
    }
}
