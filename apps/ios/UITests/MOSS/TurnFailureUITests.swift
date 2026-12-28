import XCTest

@MainActor
final class TurnFailureUITests: XCTestCase {
    func testRetryHasItsOwnLineAboveTheDraftAtTheLargestSize() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation", "-scenario", "sendFails", "-stillMotion",
                               "-UIPreferredContentSizeCategoryName", AuditRunner.largest]
        app.launch()
        defer { app.terminate() }
        let retry = app.buttons["Retry"].firstMatch
        XCTAssertTrue(retry.wait(for: \.isHittable, toEqual: true, timeout: 20))
        let error = app.staticTexts["Your message wasn't sent. It is still here."].firstMatch
        let bar = app.descendants(matching: .any)["chrome-composer"]
        let draft = bar.textViews.firstMatch.exists ? bar.textViews.firstMatch : bar.textFields.firstMatch
        XCTAssertLessThanOrEqual(error.frame.maxY, retry.frame.minY)
        XCTAssertLessThanOrEqual(retry.frame.maxY, draft.frame.minY)
    }

    func testOrdinaryBotFailureLeavesTheComposerWithoutARetryButton() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation", "-scenario", "quiet", "-open", "alpha", "-settingsTab", "provider-words-long", "-stillMotion"]
        app.launch()
        XCTAssertTrue(app.staticTexts["turn-error"].firstMatch.waitForExistence(timeout: 20))
        XCTAssertFalse(app.buttons["shorten-chat"].exists)
        XCTAssertFalse(app.buttons["retry-turn"].exists)
        XCTAssertFalse(app.buttons["Try again"].exists)
    }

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
        XCTAssertFalse(app.buttons["Try again"].exists)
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
