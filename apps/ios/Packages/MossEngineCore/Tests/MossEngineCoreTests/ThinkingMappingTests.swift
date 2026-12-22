import MossEngineClient
import MossPhoneCore
import MossPhoneKit
import XCTest
@testable import MossEngineCore

/// The core's reasoning block (`ItemKind::Thinking`) as the conversation's row: one id per block (not the event's seq, which
/// a live event borrows), the engine's title, the text and the time once closed, a hidden block said so.
final class ThinkingMappingTests: XCTestCase {
    private func message(seq: UInt64, _ kind: MossPhoneCore.ItemKind) -> ChatMessage? {
        let i = Records.item(MossPhoneCore.SessionItem(id: "c1#\(seq)", session: "c1", seq: seq, at: 1_000, late: false, kind: kind))
        if case .message(let m) = i { return m }
        return nil
    }

    func testALiveBlockAndItsCloseAreOneRow() {
        let live = message(seq: 7, .thinking(blockId: "acp-th-1", live: true, title: "Reading the files", text: "", hidden: false, truncated: false, durationMs: nil))
        let closed = message(seq: 9, .thinking(blockId: "acp-th-1", live: false, title: "Reading the files", text: "Let me read them.", hidden: false, truncated: true, durationMs: 6_200))
        XCTAssertEqual(live?.role, .thinking)
        XCTAssertEqual(live?.id, closed?.id)
        XCTAssertEqual(live?.id, "c1#thinking:acp-th-1")
        XCTAssertEqual(live?.thinking?.label(turnRunning: true), "Reading the files")
        XCTAssertEqual(closed?.thinking, ThinkingBlock(blockId: "acp-th-1", live: false, title: "Reading the files", text: "Let me read them.", truncated: true, durationMs: 6_200))
        XCTAssertEqual(closed?.thinking?.label(turnRunning: false), "Reading the files · 6s")
    }

    func testAHiddenBlockOpensToItsOneLine() {
        let hidden = message(seq: 3, .thinking(blockId: "b", live: false, title: nil, text: "", hidden: true, truncated: false, durationMs: 3_000))
        XCTAssertEqual(hidden?.thinking?.label(turnRunning: false), "Thought it through · 3s")
        XCTAssertEqual(hidden?.thinking?.body, "The provider kept this reasoning hidden.")
    }

    func testWhatTheCoreCannotTypeIsNoRow() {
        let i = Records.item(MossPhoneCore.SessionItem(id: "c1#4", session: "c1", seq: 4, at: 1, late: false, kind: .other(kind: "thinking_block")))
        XCTAssertEqual(i, .other)
    }
}
