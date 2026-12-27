import XCTest
@testable import MossPhoneKit

/// MOSS Code's quiet lines, as the desktop's `transcript-events.test.tsx` has them: the model out of reach, background tasks that ended, a
/// compaction, and a request that is tried again.
@MainActor
final class QuietLinesTests: XCTestCase {
    private var place = 0
    private func id() -> String { place += 1; return "c1#\(place)" }
    private func quiet(_ line: QuietLine, at: Int64 = 5) -> ChatMessage { .quiet(line, id: id(), at: at) }
    private var began: ChatMessage { quiet(.began) }
    private var lost: ChatMessage { quiet(.connection) }
    private func ended(_ title: String, _ end: FinishedTask.End = .completed, task: String? = nil) -> ChatMessage { quiet(.ended(FinishedTask(title: title, end: end), task: task)) }
    private func said(_ text: String, _ role: MessageRole = .agent) -> ChatMessage { ChatMessage(id: id(), role: role, text: text, at: 5) }
    private func failure(_ code: String, _ text: String = "The service could not be reached.") -> ChatMessage {
        var m = ChatMessage.turnError(id: id(), text: text, at: 5)
        m.failureCode = code
        return m
    }
    private var turnFailed: ChatMessage { var m = said("The turn ended with an error.", .note); m.failedTurn = true; return m }
    private func step(_ call: String, _ name: String?) -> ChatMessage { var m = said("", .note); m.step = WorkStep(call: call, name: name, failed: name == nil ? false : nil); return m }
    private func fold(_ all: ChatMessage...) -> [ChatMessage] { QuietLines.fold(all, coding: true) }
    private func tasks(_ m: ChatMessage?) -> [FinishedTask] { if case .tasks(let t)? = m?.quiet { return t }; return [] }
    private func line(_ m: ChatMessage?) -> String { FinishedWords(tasks(m)).line }

    private func open(_ messages: [ChatMessage], kind: String = "coding", _ client: FakeEngineClient = FakeEngineClient(scenario: .quiet)) async -> ConversationModel {
        await client.setConversation("c1", messages)
        var row = SampleData.sessions.first { $0.id == "c1" }!
        row.kind = kind
        let model = ConversationModel(source: .session(row), client: client)
        await model.load()
        return model
    }

    // MARK: Connection problem

    func testOneLineForEachTimeTheModelIsOutOfReach() {
        XCTAssertEqual(fold(began, lost, lost).map(\.quiet), [.connection], "asked again is no second line")
        XCTAssertEqual(fold(began, lost, said("Ready."), lost).map(\.quiet), [.connection, nil, .connection])
        XCTAssertEqual(fold(began, lost, quiet(.worked), lost).map(\.quiet), [.connection, .connection], "a step the phone doesn't draw counts")
        XCTAssertEqual(fold(began, lost, began, lost).count, 2)
    }

    func testWhyTheTurnEndedStandsInItsLineWithTheWayOn() async {
        let first = lost, done = ended("Count the crates")
        let rows = fold(began, first, done, failure("network"))
        XCTAssertEqual(rows.map(\.id), [first.id, done.id], "a task that ended in between doesn't part them")
        XCTAssertEqual(rows[0].text, "The service could not be reached.")
        XCTAssertFalse(rows[0].error, "no second line of its own")
        // With nothing told before, the failure is that line itself; any other failure stays as it was.
        XCTAssertEqual(fold(began, failure("connection_closed")).map(\.quiet), [.connection])
        let other = fold(began, lost, failure("server", "Busy."))
        XCTAssertEqual(other.map(\.quiet), [.connection, nil])
        XCTAssertTrue(other[1].error)
        // Tried again and lost again: a line of its own, which offers it again.
        XCTAssertEqual(fold(began, failure("network"), began, failure("network")).count, 2)
    }

    func testTryAgainIsOfferedOnThatLineAlsoWhenATaskEndedAfterIt() async {
        let client = FakeEngineClient(scenario: .work)
        let first = lost, end = turnFailed
        let model = await open([began, first, failure("network"), end, ended("Count the crates")])
        XCTAssertEqual(model.messages.map(\.quiet), [.connection, .tasks([FinishedTask(title: "Count the crates", end: .completed)])], "the turn's end is no line of its own")
        let board = WorkBoard("c1", client)
        board.conversation = model
        board.features = ["worktree"]
        guard let line = model.newest else { return XCTFail("no line") }
        XCTAssertEqual(line.quiet, .connection)
        XCTAssertEqual(line.id, end.id, "the turn that is tried again")
        XCTAssertEqual(line.rowID, first.id, "and the same line on the screen")
        XCTAssertEqual(TurnFailure.words(line), TurnFailure.words(failure("network")), "it opens to the reason")
        XCTAssertNotEqual(TurnFailure.words(line), TurnFailure.words(turnFailed))
        XCTAssertTrue(board.canRetry(line))
        await board.retry(line)
        let retries = await client.retries
        XCTAssertEqual(retries, ["c1"])
        // A turn that failed for another reason keeps its own line.
        XCTAssertEqual(fold(began, lost, turnFailed).map(\.failedTurn), [false, true])
    }

    // MARK: With the steps of the session

    func testAStepsEndStandsInItsLineAndPartsNoTasks() async {
        let model = await open([began, step("a", "Bash"), ended("Count the crates"), step("a", nil), ended("Weigh the pears"), lost, step("b", "Bash"), step("b", nil), lost])
        XCTAssertEqual(model.messages.map { $0.step?.call ?? "" }, ["a", "", "", "b", ""])
        XCTAssertEqual(line(model.messages[1]), "2 tasks completed")
        XCTAssertEqual(model.messages.map(\.quiet).filter { $0 == .connection }.count, 2, "a step came between them")
    }

    func testAnotherAgentsSessionKeepsThePlainLineOfAFailedTurn() async {
        let model = await open([began, failure("network")], kind: "agent")
        XCTAssertEqual(model.messages.map(\.error), [true])
    }

    // MARK: Finished tasks

    func testTasksThatEndTogetherShareOneLineAndTheFailedOneIsNamed() {
        let first = ended("Count the crates")
        let rows = fold(first, ended("Check the parcel list", .failed), ended("Weigh the pears"))
        XCTAssertEqual(rows.map(\.id), [first.id])
        XCTAssertEqual(line(rows.first), "Check the parcel list failed, 2 tasks completed")
        XCTAssertEqual(tasks(rows.first).map(\.title), ["Count the crates", "Check the parcel list", "Weigh the pears"])
        XCTAssertEqual(line(fold(ended("A")).first), "1 task completed")
        XCTAssertEqual(line(fold(ended("A", .failed)).first), "A failed")
        XCTAssertEqual(line(fold(ended("A", .stopped)).first), "1 task stopped", "a stop is no success")
        XCTAssertEqual(line(fold(ended("A", .failed), ended("B", .failed), ended("C"), ended("D"), ended("E", .stopped)).first), "2 tasks failed, 2 tasks completed, 1 task stopped")
    }

    func testAFinishedTaskKeepsTheIdItsOutputIsOpenedBy() async throws {
        let model = await open(SampleData.quietLines)
        XCTAssertEqual(tasks(model.messages.last { $0.isTasks }).map(\.id), ["labels", "crates", "baskets"])
        let board = WorkBoard("c1", FakeEngineClient(scenario: .quietLines))
        await board.refresh()
        XCTAssertEqual(board.list?.tasks.filter { $0.output == true }.map(\.id), ["crates"])
    }

    func testAnythingBetweenThemMakesTwoLines() {
        XCTAssertEqual(fold(ended("A"), quiet(.compacted(tokens: nil)), ended("B")).count, 3)
        XCTAssertEqual(fold(ended("A"), said("Good."), ended("B")).count, 3)
    }

    func testWhatIsToldOfATaskStandsWithItAndAPluginsNoteStaysItsOwn() {
        var report = said("Two labels were missing.", .note), more = said("Seen again.", .note), plugin = said("A reminder.", .note)
        report.reportOf = "a"; more.reportOf = "a"; plugin.reportOf = nil
        let rows = fold(ended("Check the parcel list", .failed, task: "a"), report, ended("Count the crates", task: "b"), plugin, more)
        XCTAssertEqual(rows.count, 3)
        XCTAssertEqual(tasks(rows[0]).map(\.report), ["Two labels were missing.", nil])
        XCTAssertEqual(rows[1].text, "A reminder.")
        XCTAssertEqual(rows[2].text, "Seen again.", "a task has one report")
        // Its end isn't loaded: the words stay a line.
        XCTAssertEqual(fold(began, report).map(\.text), ["Two labels were missing."])
    }

    // MARK: Compacted

    func testACompactionSaysItsSizeWhereItIsKnown() {
        XCTAssertEqual(CompactedWords.line(317_842), "Compacted session · from 317.8K tokens")
        XCTAssertEqual(CompactedWords.line(920_000), "Compacted session · from 920K tokens")
        XCTAssertEqual(CompactedWords.line(325), "Compacted session · from 325 tokens")
        XCTAssertEqual(CompactedWords.line(nil), "Compacted session")
        XCTAssertEqual(CompactedWords.line(0), "Compacted session")
    }

    // MARK: Retrying

    func testTheWorkingLineSaysThatTheRequestIsTriedAgainUntilItAnswersOrEnds() async {
        let model = await open([said("Go", .user), quiet(.began, at: 70)])
        let retry = TurnRetry(attempt: 3, most: 10, wait: 1000)
        XCTAssertEqual(retry.line, "Request failed · Retrying (3/10)")
        XCTAssertEqual(retry.holds(), 6000, "the wait, and as long as an answer takes")
        model.apply(.retrying(subject: "c1", retry))
        XCTAssertNil(model.retry, "no turn runs")
        model.apply(.statusLine(subject: "c1", line: "Working"))
        model.apply(.retrying(subject: "another", retry))
        XCTAssertNil(model.retry)
        for over: EngineEvent in [.retrying(subject: "c1", nil), .statusLine(subject: "c1", line: nil), .eventsMissed, .connection(.unreachable(since: nil))] {
            model.apply(.statusLine(subject: "c1", line: "Working"))
            model.apply(.retrying(subject: "c1", retry))
            XCTAssertEqual(model.retry, retry)
            XCTAssertEqual(model.turnBegan, 70)
            // A task that ends meanwhile says nothing of the request.
            model.apply(.message(subject: "c1", ended("Count the crates")))
            XCTAssertEqual(model.retry, retry)
            model.apply(over)
            XCTAssertNil(model.retry, "\(over)")
        }
    }

    func testItGoesByItselfWhenNothingMoreIsHeard() async {
        let model = await open([])
        model.retryAnswers = 40
        model.apply(.statusLine(subject: "c1", line: "Working"))
        model.apply(.retrying(subject: "c1", TurnRetry(attempt: 1, most: 10, wait: 0)))
        XCTAssertNotNil(model.retry)
        for _ in 0..<400 where model.retry != nil { try? await Task.sleep(for: .milliseconds(10)) }
        XCTAssertNil(model.retry)
        XCTAssertEqual(model.turnLine, "Working", "the turn goes on")
    }

    func testABotsConversationHasNoneOfIt() async {
        let model = ConversationModel(source: .bot(SampleData.bots[0]), client: FakeEngineClient(scenario: .quiet))
        await model.load()
        let subject = SampleData.bots[0].mainSession
        model.apply(.statusLine(subject: subject, line: "Alpha is thinking"))
        model.apply(.retrying(subject: subject, TurnRetry(attempt: 3, most: 10, wait: 0)))
        XCTAssertNil(model.retry)
        XCTAssertFalse(model.messages.contains { $0.quiet != nil })
    }

    // MARK: Reopening

    func testAConversationReadAgainShowsTheSameLinesOnceAndNoRetry() async {
        let client = FakeEngineClient(scenario: .quiet)
        let log = SampleData.quietLines
        let live = await open([], client)
        live.apply(.statusLine(subject: "c1", line: "Working"))
        for m in log { live.apply(.message(subject: "c1", m)) }
        live.apply(.retrying(subject: "c1", TurnRetry(attempt: 3, most: 10, wait: 600_000)))
        XCTAssertNotNil(live.retry)
        let again = await open(log, client)
        XCTAssertEqual(again.messages, live.messages)
        XCTAssertNil(again.retry)
        XCTAssertEqual(again.messages.map(\.quiet).map { $0 != nil }, [false, false, true, false, true, true])
        XCTAssertEqual(line(again.messages.last), "Check the labels on the spring pear harvest failed, 2 tasks completed")
        // Read again behind what is shown, nothing stands twice.
        live.apply(.eventsMissed)
        await live.rereadTask?.value
        XCTAssertEqual(live.messages, again.messages)
        XCTAssertNil(live.retry)
    }

    func testJapanese() {
        PhoneWords.current.choose("ja")
        defer { PhoneWords.current.choose("system") }
        XCTAssertEqual(FinishedWords([.init(title: "箱を数える", end: .failed), .init(title: "A", end: .completed), .init(title: "B", end: .completed)]).line, "箱を数える 失敗、タスク2件が完了")
        XCTAssertEqual(CompactedWords.line(317_842), "セッションを圧縮しました · 圧縮前は317.8Kトークン")
        XCTAssertEqual(TurnRetry(attempt: 3, most: 10, wait: 0).line, "リクエストに失敗 · 再試行中（3/10）")
        XCTAssertEqual(phoneText("Connection problem"), "接続の問題")
    }
}
