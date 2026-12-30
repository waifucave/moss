import XCTest

@MainActor
final class PrivateEntryUITests: XCTestCase {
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
            // The "Saved" note stays five seconds, so a slow look can miss it: the card going is what counts.
            XCTAssertTrue(card.waitForNonExistence(timeout: 30), "round \(round)")
            XCTAssertEqual(app.state, .runningForeground, "round \(round)")
            XCTAssertFalse(field.exists)
        }
    }
}
