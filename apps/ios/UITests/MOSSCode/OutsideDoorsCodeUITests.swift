import XCTest

/// The ways in from outside, on MOSS Code's real icon and in its real message box.
final class OutsideDoorsCodeUITests: XCTestCase {
    private func launch(_ args: [String]) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = args + ["-stillMotion"]
        app.launch()
        return app
    }
    private func title(_ app: XCUIApplication, _ words: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'session-title' AND label BEGINSWITH %@", words)).firstMatch
    }
    private func top(_ app: XCUIApplication, says words: String, line: UInt = #line) {
        XCTAssertTrue(title(app, words).waitForExistence(timeout: 30), words, line: line)
    }
    /// Puts the app away, presses long on its icon and chooses a row, which brings the app to the front with its page.
    private func choose(_ label: String, for app: XCUIApplication, opens page: XCUIElement, within seconds: TimeInterval, line: UInt = #line) {
        XCUIDevice.shared.press(.home)
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let icon = springboard.icons["MOSS Code"].firstMatch
        XCTAssertTrue(icon.waitForExistence(timeout: 20), line: line)
        icon.press(forDuration: 1.5)
        let row = springboard.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", label)).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), label, line: line)
        row.tap()
        // One wait for both, as long as the two were one after the other: the app needed 35 s to come back on a Mac that stood almost still, and its page was there.
        let there = NSPredicate { _, _ in app.state == .runningForeground && page.exists }
        XCTAssertEqual(XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: there, object: nil)], timeout: seconds), .completed, "\(label): the app is \(app.state.rawValue)", line: line)
    }

    func testALongPressOnTheIconOpensTheStartPageAndASession() {
        let app = launch(["-screen", "session", "-scenario", "quiet", "-open", "c3"])
        top(app, says: "Read the failing CI log")
        choose("New session", for: app, opens: app.staticTexts["What shall we work on?"], within: 40)
        choose("Move the settings page", for: app, opens: title(app, "Move the settings page to the new form"), within: 50)
    }

    /// "New session" while the start page is still being opened: the keyboard comes up with its box, however long that took.
    func testTheKeyboardComesWithAStartPageThatTookItsTime() {
        let app = launch(["-screen", "home", "-scenario", "quiet", "-newSessionDoor", "-slowStart"])
        XCTAssertTrue(app.staticTexts["What shall we work on?"].waitForExistence(timeout: 40))
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 20))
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
