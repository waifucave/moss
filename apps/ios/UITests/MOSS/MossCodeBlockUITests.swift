import XCTest

/// The MOSS Code block under a bot's own: this device has MOSS alone, so a press says what is missing and the page stays.
@MainActor
final class MossCodeBlockUITests: XCTestCase {
    func testWithoutMossCodeANoteSaysSo() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation", "-open", "ember", "-settingsTab", "more", "-stillMotion"]
        app.launch()
        let block = app.buttons["open-moss-code"]
        XCTAssertTrue(block.waitForExistence(timeout: 30))
        XCTAssertEqual(block.label, "MOSS Code")
        block.tap()
        XCTAssertTrue(app.alerts["MOSS Code isn’t on this phone"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.alerts.staticTexts["Install it to work with your coding agents from here."].exists)
        app.alerts.buttons["OK"].tap()
        XCTAssertTrue(block.waitForExistence(timeout: 10) && block.isHittable)
        XCTAssertEqual(app.state, .runningForeground)
    }
}
