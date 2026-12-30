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
}
