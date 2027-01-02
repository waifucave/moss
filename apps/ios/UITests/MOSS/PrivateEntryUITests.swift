import XCTest

@MainActor
final class PrivateEntryUITests: XCTestCase {
    func testWhereTheKeyGoesIsBehindHelp() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation", "-scenario", "privateEntry", "-open", "alpha", "-stillMotion"]
        app.launch()
        let help = app.buttons["Where it is kept"]
        XCTAssertTrue(help.waitForExistence(timeout: 40))
        let words = app.staticTexts["Kept in your keychain, not in the chat."]
        XCTAssertFalse(words.exists)
        help.tap()
        XCTAssertTrue(words.waitForExistence(timeout: 10))
    }

    func testNotNowTakesTheCardAway() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation", "-scenario", "privateEntry", "-open", "alpha", "-stillMotion"]
        app.launch()
        let field = app.secureTextFields["private-entry-field"]
        XCTAssertTrue(field.waitForExistence(timeout: 40))
        XCTAssertTrue(app.staticTexts["Save Weather service key?"].exists)
        XCTAssertFalse(app.buttons["Save"].isEnabled)
        app.buttons["Not now"].tap()
        XCTAssertTrue(field.waitForNonExistence(timeout: 10))
        XCTAssertFalse(app.buttons["Save"].exists)
    }

    /// Typed, saved, and the app goes on: the field goes from the card while its keyboard is up.
    func testSaveTakesTheKeyAndTheAppGoesOn() {
        for round in 1...3 {
            let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
            app.launchArguments = ["-screen", "conversation", "-scenario", "privateEntry", "-open", "alpha", "-stillMotion"]
            app.launch()
            let field = app.secureTextFields["private-entry-field"]
            XCTAssertTrue(field.waitForExistence(timeout: 40))
            let card = app.descendants(matching: .any).matching(identifier: "private-entry-card").firstMatch
            XCTAssertTrue(card.exists, "round \(round)")
            field.tap()
            field.typeText("sample-value-\(round)")
            app.buttons["Save"].tap()
            XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "private-entry-saved").element(boundBy: 1).waitForExistence(timeout: 30))
            XCTAssertTrue(card.waitForNonExistence(timeout: 30), "round \(round)")
            XCTAssertEqual(app.state, .runningForeground, "round \(round)")
            XCTAssertFalse(field.exists)
        }
    }
}
