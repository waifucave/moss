import XCTest
@testable import MossPhoneKit

final class ReplyStyleTests: XCTestCase {
    func testInMossCodeAnAnswerHasNoBubbleAndSpansTheReadingWidth() {
        let style = ReplyStyle.of(.codingSession)
        XCTAssertFalse(style.hasBubble)
        XCTAssertEqual(style.trailingInset, 0, "nothing is kept free at its right")
    }
    func testInMossCodeACardSpansTheReadingWidth() {
        // Words and interactive blocks share one column: with no inset on it, a card, table, chart or form runs the full width.
        XCTAssertEqual(ReplyStyle.of(.codingSession).trailingInset, 0)
    }
    func testInMossAnAnswerKeepsItsBubble() {
        let style = ReplyStyle.of(.bot)
        XCTAssertTrue(style.hasBubble)
        XCTAssertGreaterThan(style.trailingInset, 0)
    }
    func testInMossAWideCardIsNotNarrowerThanTheBubbleColumn() {
        // The block's column is the bubble's column: the same inset, so a card is exactly as wide as the bubbles above it.
        let bot = ReplyStyle.of(.bot), code = ReplyStyle.of(.codingSession)
        XCTAssertEqual(bot.trailingInset, 64)
        XCTAssertLessThanOrEqual(code.trailingInset, bot.trailingInset, "and MOSS Code's is never narrower")
    }
}
