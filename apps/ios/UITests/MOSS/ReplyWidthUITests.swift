import XCTest

/// How wide an interactive reply block is drawn, on the fake: in MOSS it fills the bubble column (the width less the 22 pt
/// margins and the 64 pt kept free at the right), never narrower.
final class ReplyWidthUITests: XCTestCase {
    func testAWideCardIsAsWideAsTheBubbleColumn() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation", "-scenario", "visualReply", "-scrollTo", "v2", "-stillMotion"]
        app.launch()
        let blocks = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Interface from the bot"))
        XCTAssertTrue(blocks.firstMatch.waitForExistence(timeout: 30))
        let window = app.windows.firstMatch.frame.width
        let widest = blocks.allElementsBoundByIndex.map { $0.frame.width }.max() ?? 0
        print("WIDTH moss: window \(window), widest block \(widest)")
        XCTAssertGreaterThanOrEqual(widest, window - 44 - 64 - 2, "not narrower than the bubble column")
        XCTAssertLessThanOrEqual(widest, window - 44 - 64 + 2, "and held to it: MOSS keeps its bubbles")
    }
}
