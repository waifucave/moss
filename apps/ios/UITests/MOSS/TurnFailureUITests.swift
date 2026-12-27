import XCTest

@MainActor
final class TurnFailureUITests: XCTestCase {
    func testOneWarningWithItsOwnActionAndClosedDetails() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation", "-scenario", "quiet", "-open", "alpha", "-settingsTab", "provider-words", "-stillMotion"]
        app.launch()
        let shorten = app.buttons["shorten-chat"].firstMatch
        XCTAssertTrue(shorten.wait(for: \.isHittable, toEqual: true, timeout: 20))
        let lines = app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Nothing was lost'"))
        XCTAssertEqual(lines.count, 1)
        XCTAssertEqual(lines.firstMatch.identifier, "turn-error")
        XCTAssertFalse(app.buttons["retry-turn"].exists)
        let detail = app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'tool_result'")).firstMatch
        XCTAssertFalse(detail.exists)
        app.buttons["Details"].firstMatch.tap()
        XCTAssertTrue(detail.waitForExistence(timeout: 5))
        app.buttons["Hide details"].firstMatch.tap()
        XCTAssertTrue(detail.waitForNonExistence(timeout: 5))
        shorten.tap()
        XCTAssertTrue(app.staticTexts["Chat shortened. Send a message to continue."].waitForExistence(timeout: 5))
        XCTAssertFalse(shorten.exists)
    }
}
