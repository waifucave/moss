import XCTest
@testable import MossPhoneKit

final class ReplyStyleTests: XCTestCase {
    func testInMossCodeAnAnswerHasNoBubbleAndSpansTheReadingWidth() {
        let style = ReplyStyle.of(.codingSession)
        XCTAssertFalse(style.hasBubble)
        XCTAssertEqual(style.sideMargin, 24)
    }
    func testMessageSpacingAndStructuredReplies() {
        let base = ChatRhythm.sameSpeaker
        XCTAssertEqual(base + ChatRhythm.extra(after: .bot, before: .bot), 4)
        XCTAssertEqual(base + ChatRhythm.extra(after: .user, before: .user), 4)
        XCTAssertEqual(base + ChatRhythm.extra(after: .bot, before: .user), 16)
        XCTAssertEqual(base + ChatRhythm.extra(after: .user, before: .question), 16)
        XCTAssertEqual(base + ChatRhythm.extra(after: .note, before: .bot), 8)
        XCTAssertEqual(base + ChatRhythm.extra(after: .user, before: .bot, followsSeen: true), 5)
        // In a bot's chat: whatever the bot does next stands under the seen message as its reply would (none: its bubble, or what it asks for), and a question that
        // was answered in its card had the person's last word.
        func asked(_ state: AskedQuestion.State) -> ChatMessage { ChatMessage(id: "q", role: .question, text: "Which folder?", at: 2, question: AskedQuestion(callId: "q", parts: [], state: state)) }
        let said = ChatMessage(id: "u", role: .user, text: "Keep them", at: 1), reply = ChatMessage(id: "b", role: .bot, text: "Done.", at: 3)
        for next in [reply, asked(.open), nil] {
            XCTAssertEqual(base + ChatRhythm.extra(after: said, before: next, seen: "u"), 5)
            XCTAssertEqual(base + ChatRhythm.extra(after: said, before: next, seen: nil), 16)
        }
        for next in [reply, nil] {
            XCTAssertEqual(base + ChatRhythm.extra(after: asked(.answered), before: next, seen: nil), 16)
            XCTAssertEqual(base + ChatRhythm.extra(after: asked(.skipped), before: next, seen: nil), 16)
            XCTAssertEqual(base + ChatRhythm.extra(after: asked(.open), before: next, seen: nil), 4)
        }
        XCTAssertEqual(base + ChatRhythm.extra(after: asked(.answered), before: said, seen: nil), 16)
        XCTAssertEqual(ChatRhythm.endGap, 16)
        XCTAssertEqual(ChatRhythm.horizontal, 16)
        XCTAssertEqual(ChatRhythm.vertical, 13)
        XCTAssertEqual(ChatRhythm.radius, 24)
        XCTAssertFalse(ChatRhythm.wide(Markdown.blocks("A plain reply.")))
        XCTAssertTrue(ChatRhythm.wide(Markdown.blocks("- First\n- Second")))
        XCTAssertTrue(ChatRhythm.wide(Markdown.blocks("```swift\nlet n = 1\n```")))
    }

    func testBotRepliesShareTheComposerMargins() {
        let bot = ReplyStyle.of(.bot)
        XCTAssertTrue(bot.hasBubble)
        XCTAssertEqual(bot.sideMargin, ComposerMetrics.chatSide)
        XCTAssertEqual(bot.sideMargin, 24)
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
