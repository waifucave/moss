import XCTest

/// Wide replies leave equal margins at both edges.
@MainActor
final class ReplyWidthUITests: XCTestCase {
    func testAWideCardIsAsWideAsTheBubbleColumn() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation", "-scenario", "visualReply", "-scrollTo", "v2", "-stillMotion"]
        app.launch()
        let blocks = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Interface from the bot"))
        XCTAssertTrue(blocks.firstMatch.waitForExistence(timeout: 30))
        let window = app.windows.firstMatch.frame.width
        guard let widest = blocks.allElementsBoundByIndex.map { $0.frame }.max(by: { $0.width < $1.width }) else {
            return XCTFail("No wide reply")
        }
        print("IW reply margins \(widest.minX) and \(window - widest.maxX)")
        XCTAssertEqual(widest.minX, 24, accuracy: 2)
        XCTAssertEqual(window - widest.maxX, 24, accuracy: 2)
        XCTAssertEqual(widest.width, window - 48, accuracy: 2)
    }
}
