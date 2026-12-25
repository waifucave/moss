import XCTest

/// The ways in from outside, on MOSS Code's real icon and in its real message box.
final class OutsideDoorsCodeUITests: XCTestCase {
    private func launch(_ args: [String]) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = args + ["-stillMotion"]
        app.launch()
        return app
    }
    private func top(_ app: XCUIApplication, says title: String, line: UInt = #line) {
        let named = app.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'session-title' AND label BEGINSWITH %@", title)).firstMatch
        XCTAssertTrue(named.waitForExistence(timeout: 30), title, line: line)
    }
    /// Puts the app away, presses long on its icon and chooses a row.
    private func choose(_ label: String, for app: XCUIApplication, line: UInt = #line) {
        XCUIDevice.shared.press(.home)
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let icon = springboard.icons["MOSS Code"].firstMatch
        XCTAssertTrue(icon.waitForExistence(timeout: 20), line: line)
        icon.press(forDuration: 1.5)
        let row = springboard.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", label)).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), label, line: line)
        row.tap()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 20), line: line)
    }

    func testALongPressOnTheIconOpensTheStartPageAndASession() {
        let app = launch(["-screen", "session", "-scenario", "quiet", "-open", "c3"])
        top(app, says: "Read the failing CI log")
        choose("New session", for: app)
        XCTAssertTrue(app.staticTexts["What shall we work on?"].waitForExistence(timeout: 20))
        choose("Move the settings page", for: app)
        top(app, says: "Move the settings page to the new form")
    }

    func testAFileFromAnotherAppGoesToTheNewestSessionAndOnToAnother() {
        let app = launch(["-screen", "home", "-scenario", "quiet", "-handedFile"])
        top(app, says: "Fix the flaky pairing test")
        let change = app.buttons["handed-change"], remove = app.buttons["Remove Notes.txt"]
        XCTAssertTrue(change.waitForExistence(timeout: 20))
        XCTAssertTrue(remove.waitForExistence(timeout: 10))
        change.tap()
        let other = app.buttons["place-c3"]
        XCTAssertTrue(other.waitForExistence(timeout: 10))
        other.tap()
        top(app, says: "Read the failing CI log")
        XCTAssertTrue(remove.waitForExistence(timeout: 20))
    }
}
