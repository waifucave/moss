import XCTest

/// What a bot can't say itself: a card in its chat until the next message, and a line behind the bell until it is over or dismissed.
@MainActor
final class WarningUITests: XCTestCase {
    private func launch(_ arguments: [String]) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = arguments + ["-stillMotion"]
        app.launch()
        return app
    }

    func testTheNextMessageTakesTheCardsAway() {
        let app = launch(["-screen", "conversation", "-scenario", "warnings", "-open", "alpha", "-draft", "And now?"])
        let red = app.staticTexts["warning-red"].firstMatch, orange = app.staticTexts.matching(identifier: "warning-orange")
        XCTAssertTrue(red.waitForExistence(timeout: 40))
        XCTAssertEqual(orange.count, 4)
        app.buttons["Send"].firstMatch.tap()
        XCTAssertTrue(red.waitForNonExistence(timeout: 20))
        XCTAssertEqual(orange.count, 0)
        AuditRunner.printScreen("warnings-gone", header: nil)
    }

    func testARefusedDismissalLeavesTheNoticeAndSaysWhy() {
        let app = launch(["-screen", "cards", "-scenario", "warnings", "-dismissRefused"])
        let line = app.buttons["MOSS: MOSS Cloud is used up for today"].firstMatch
        XCTAssertTrue(line.wait(for: \.isHittable, toEqual: true, timeout: 40))
        line.tap()
        let dismiss = app.buttons["Dismiss"].firstMatch
        XCTAssertTrue(dismiss.waitForExistence(timeout: 10))
        dismiss.tap()
        XCTAssertTrue(app.staticTexts["That notice is still needed."].waitForExistence(timeout: 10))
        XCTAssertTrue(line.exists)
    }

    func testBehindTheBellALineOpensAndIsDismissed() {
        let app = launch(["-screen", "cards", "-scenario", "warnings"])
        let line = app.buttons["MOSS: MOSS Cloud is used up for today"].firstMatch
        XCTAssertTrue(line.wait(for: \.isHittable, toEqual: true, timeout: 40))
        XCTAssertTrue(app.buttons["MOSS: No internet"].exists)
        line.tap()
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Your messages wait'")).firstMatch.waitForExistence(timeout: 5))
        AuditRunner.printScreen("warnings-bell-open", header: nil)
        app.buttons["Dismiss"].firstMatch.tap()
        XCTAssertTrue(line.waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.buttons["MOSS: No internet"].exists)
    }
}
