import XCTest

/// The ways in from outside, on the real icon and in the real message box.
final class OutsideDoorsUITests: XCTestCase {
    private func launch(_ args: [String]) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = args + ["-stillMotion"]
        app.launch()
        return app
    }
    private func top(_ app: XCUIApplication, says name: String, line: UInt = #line) {
        let title = app.descendants(matching: .any).matching(identifier: "bot-top-name").firstMatch
        let there = NSPredicate { _, _ in title.exists && title.label == name }
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: there, object: title)], timeout: 30), .completed, line: line)
    }

    func testALongPressOnTheIconOpensABot() {
        let app = launch(["-screen", "home"])
        top(app, says: "Luna")
        XCUIDevice.shared.press(.home)
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let icon = springboard.icons["MOSS"].firstMatch
        XCTAssertTrue(icon.waitForExistence(timeout: 20))
        icon.press(forDuration: 1.5)
        let alpha = springboard.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Alpha'")).firstMatch
        XCTAssertTrue(alpha.waitForExistence(timeout: 10), springboard.debugDescription)
        XCTAssertTrue(springboard.buttons.matching(NSPredicate(format: "label BEGINSWITH 'New message'")).firstMatch.exists)
        alpha.tap()
        // One wait for both, as long as the two were one after the other.
        let name = app.descendants(matching: .any).matching(identifier: "bot-top-name").firstMatch
        let there = NSPredicate { _, _ in app.state == .runningForeground && name.exists && name.label == "Alpha" }
        XCTAssertEqual(XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: there, object: nil)], timeout: 50), .completed, "the app is \(app.state.rawValue)")
    }

    private func keep(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name; shot.lifetime = .keepAlways
        add(shot)
    }

    /// Luna waits for an answer: her question stands in the chat, so the file shows in her message box as in Pip's.
    func testAFileFromAnotherAppGoesToTheOpenBotAndOnToAnother() {
        let app = launch(["-screen", "home", "-scenario", "quiet", "-handedFile"])
        let change = app.buttons["handed-change"]
        XCTAssertTrue(change.waitForExistence(timeout: 30))
        XCTAssertTrue(app.staticTexts["For Luna"].exists)
        XCTAssertTrue(app.buttons["Remove Notes.txt"].waitForExistence(timeout: 20))
        keep(app, "a file beside a question")
        change.tap()
        let pip = app.buttons["place-pip"]
        XCTAssertTrue(pip.waitForExistence(timeout: 10))
        pip.tap()
        top(app, says: "Pip")
        XCTAssertTrue(app.buttons["Remove Notes.txt"].waitForExistence(timeout: 20))
        XCTAssertTrue(app.staticTexts["For Pip"].exists)
        keep(app, "a file in the message box")
    }
}
