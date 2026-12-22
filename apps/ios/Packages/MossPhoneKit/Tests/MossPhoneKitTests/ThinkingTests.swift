import XCTest
@testable import MossPhoneKit

/// MOSS Code's reasoning rows (the desktop's `ThinkingRow`, in meaning): the action as the title, "Thinking" or "Thought"
/// only when there is none, the time once done, the text behind a press, a hidden block said in one line, and one row per
/// block, updated where it is as the block streams and closes.
@MainActor
final class ThinkingTests: XCTestCase {
    private func row(_ block: ThinkingBlock, at: Int64 = 100) -> ChatMessage {
        ChatMessage(id: ThinkingBlock.messageID(session: "c1", block: block.blockId), role: .thinking, text: "", at: at, thinking: block)
    }

    func testTheTitleIsTheActionWhileItRunsAndGainsTheTimeOnceDone() {
        let live = ThinkingBlock(blockId: "b1", live: true, title: "Reading the files")
        XCTAssertEqual(live.label(turnRunning: true), "Reading the files")
        let done = ThinkingBlock(blockId: "b1", live: false, title: "Reading the files", text: "Let me read.", durationMs: 6_200)
        XCTAssertEqual(done.label(turnRunning: true), "Reading the files · 6s")
        XCTAssertEqual(ThinkingBlock(blockId: "b1", live: false, title: "Reading the files").label(turnRunning: false), "Reading the files")
    }

    func testWithNoTitleItSaysThinkingThenThought() {
        XCTAssertEqual(ThinkingBlock(blockId: "b", live: true).label(turnRunning: true), "Thinking")
        XCTAssertEqual(ThinkingBlock(blockId: "b", live: false, text: "x", durationMs: 41_000).label(turnRunning: false), "Thought it through · 41s")
        XCTAssertEqual(ThinkingBlock(blockId: "b", live: false, text: "x").label(turnRunning: false), "Thought")
        // A block whose turn ended without closing reads as done, never as thinking forever.
        XCTAssertEqual(ThinkingBlock(blockId: "b", live: true).label(turnRunning: false), "Thought")
        XCTAssertFalse(ThinkingBlock(blockId: "b", live: true).isRunning(turnRunning: false))
    }

    func testDurationsReadAsTheDesktopsDo() {
        XCTAssertEqual(ThinkingBlock.duration(200), "1s")
        XCTAssertEqual(ThinkingBlock.duration(12_400), "12s")
        XCTAssertEqual(ThinkingBlock.duration(3 * 60_000), "3 min")
        XCTAssertEqual(ThinkingBlock.duration(3_600_000), "1 h")
        XCTAssertEqual(ThinkingBlock.duration(3_900_000), "1 h 5 min")
    }

    func testOpeningShowsTheTextAndAHiddenBlockSaysSo() {
        let done = ThinkingBlock(blockId: "b", live: false, title: "Planning", text: "  First read the schema.\n\nThen the tests.  ", truncated: true, durationMs: 4_000)
        XCTAssertTrue(done.canOpen(turnRunning: false))
        XCTAssertEqual(done.body, "First read the schema.\n\nThen the tests.")
        let hidden = ThinkingBlock(blockId: "h", live: false, hidden: true, durationMs: 3_000)
        XCTAssertTrue(hidden.canOpen(turnRunning: false))
        XCTAssertEqual(hidden.body, "The provider kept this reasoning hidden.")
        // Still running: nothing to open yet. Done with nothing to show and not hidden: no press, never an empty body.
        XCTAssertFalse(ThinkingBlock(blockId: "b", live: true, title: "Reading").canOpen(turnRunning: true))
        XCTAssertFalse(ThinkingBlock(blockId: "b", live: false, title: "Reading").canOpen(turnRunning: false))
    }

    func testTheClosingBlockReplacesTheLiveRowAndKeepsItsTitle() {
        let live = ThinkingBlock(blockId: "b", live: true, title: "Reading the files")
        XCTAssertEqual(live.merged(with: ThinkingBlock(blockId: "b", live: true)).title, "Reading the files", "a delta with no title leaves it unchanged")
        XCTAssertEqual(live.merged(with: ThinkingBlock(blockId: "b", live: true, title: "Checking the tests")).title, "Checking the tests")
        let closed = live.merged(with: ThinkingBlock(blockId: "b", live: false, text: "All of it.", durationMs: 2_000))
        XCTAssertEqual(closed, ThinkingBlock(blockId: "b", live: false, title: "Reading the files", text: "All of it.", durationMs: 2_000))
        XCTAssertEqual(closed.merged(with: ThinkingBlock(blockId: "b", live: true, title: "late")), closed, "nothing after the close changes it")
        // The last kind seen is the block's.
        XCTAssertTrue(ThinkingBlock(blockId: "b", live: true).merged(with: ThinkingBlock(blockId: "b", live: true, hidden: true)).hidden)
    }

    func testOneRowPerBlockUpdatedWhereItIsAndNeverAReread() async {
        let c = FakeEngineClient(scenario: .idle)
        let session = SampleData.sessions.first { $0.id == "c1" }!
        let m = ConversationModel(source: .session(session), client: c)
        await m.load()
        let before = m.messages.count
        let reads = await c.historyCalls.count
        m.apply(.message(subject: "c1", row(ThinkingBlock(blockId: "b", live: true), at: 100)))
        m.apply(.message(subject: "c1", ChatMessage(id: "c1#9", role: .agent, text: "Done.", at: 150)))
        // Its later events arrive with other times (a live event is stamped when it is sent): still the same row, in place.
        m.apply(.message(subject: "c1", row(ThinkingBlock(blockId: "b", live: true, title: "Reading the files"), at: 120)))
        m.apply(.message(subject: "c1", row(ThinkingBlock(blockId: "b", live: false, text: "Read them all.", durationMs: 5_000), at: 130)))
        XCTAssertEqual(m.messages.count, before + 2)
        XCTAssertEqual(m.messages[before].thinking, ThinkingBlock(blockId: "b", live: false, title: "Reading the files", text: "Read them all.", durationMs: 5_000))
        XCTAssertEqual(m.messages[before + 1].text, "Done.")
        XCTAssertNil(m.rereadTask, "a row's update reads nothing again")
        let readsAfter = await c.historyCalls.count
        XCTAssertEqual(readsAfter, reads)
    }

    func testAnOlderEngineSendsNoBlocksAndThereAreNoRows() async {
        // An engine before reasoning rows sends none of these events: the page and the live stream hold no thinking row.
        let c = FakeEngineClient(scenario: .idle)
        let m = ConversationModel(source: .session(SampleData.sessions.first { $0.id == "c1" }!), client: c)
        await m.load()
        m.apply(.message(subject: "c1", ChatMessage(id: "c1#9", role: .agent, text: "Done.", at: 150)))
        XCTAssertFalse(m.messages.contains { $0.role == .thinking || $0.thinking != nil })
    }

    func testThePicturesScenarioHoldsEachKindOfRow() {
        let rows = SampleData.thinkingConversation().compactMap(\.thinking)
        XCTAssertEqual(rows.map { $0.label(turnRunning: true) }, [
            "Reading the pairing test and its fixtures · 6s", "Thought it through · 3s", "Thought it through · 41s",
            "Checking that all fifty runs pass before the timeout and the retry budget run out",
        ])
        XCTAssertEqual(rows.filter(\.hidden).count, 1)
        XCTAssertEqual(rows.filter { $0.isRunning(turnRunning: true) }.count, 1)
    }
}
