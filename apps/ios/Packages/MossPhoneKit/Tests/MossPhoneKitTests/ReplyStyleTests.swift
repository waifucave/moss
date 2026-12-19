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
        XCTAssertEqual(bot.sideMargin, 22)
        XCTAssertEqual(code.sideMargin, 16)
        XCTAssertEqual(bot.trailingInset, 64)
        XCTAssertLessThanOrEqual(code.trailingInset, bot.trailingInset, "and MOSS Code's is never narrower")
    }

    // MOSS Code's reading column: a table or chart takes it all, a form a readable width, any other card its content.
    func testATableOrAChartTakesTheWholeColumn() {
        XCTAssertEqual(VisualWidth.of(SampleData.visualTrip), .fill, "the trip card has a table and a chart")
        XCTAssertEqual(VisualWidth.of(#"root = Card([BarChart(["a"], [Series("s", [1])])])"#), .fill)
        XCTAssertEqual(VisualWidth.of(#"root = Card([LineChart(["a"], [Series("s", [1])])])"#), .fill)
        XCTAssertEqual(VisualWidth.of(#"root = Card([t])\nt = Table(["a"], [[1]])\nf = Form("x", Buttons([]), [])"#), .fill, "a table wins over a form")
    }
    func testAFormKeepsAReadableWidthAndAnyOtherCardItsContent() {
        XCTAssertEqual(VisualWidth.of(SampleData.visualForm), .readable)
        XCTAssertEqual(VisualWidth.of(SampleData.visualChoice), .readable)
        XCTAssertEqual(VisualWidth.of(SampleData.visualTip), .fill, "the tip card has a chart")
        XCTAssertEqual(VisualWidth.of(#"root = Card([CardHeader("Note"), Buttons([Button("OK")])])"#), .content)
        XCTAssertEqual(VisualWidth.of(#"root = Card([TextContent("A Table( in words")])"#), .fill, "known limit: a component's name inside a string counts")
        XCTAssertEqual(VisualWidth.of(#"root = Card([MyTable(1)])"#), .content, "only a whole name counts")
        XCTAssertEqual(VisualWidth.readableMax, 560)
    }
}
