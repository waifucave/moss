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
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 20))
        top(app, says: "Alpha")
    }

    func testAFileFromAnotherAppGoesToTheOpenBotAndOnToAnother() {
        let app = launch(["-screen", "home", "-scenario", "quiet", "-handedFile"])
        let change = app.buttons["handed-change"]
        guard change.waitForExistence(timeout: 30) else {
            // One line for the log, in pieces it does not cut: what stands there instead.
            for kind in [app.alerts, app.buttons, app.staticTexts] {
                for one in kind.allElementsBoundByIndex.prefix(25) { print("IW DOORS \(one.elementType.rawValue) '\(one.identifier)' '\(one.label.prefix(80))' \(one.frame)") }
            }
            return XCTFail("the file is not in the message box")
        }
        XCTAssertTrue(app.buttons["Remove Notes.txt"].waitForExistence(timeout: 10))
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "a file from another app"; shot.lifetime = .keepAlways
        add(shot)
        change.tap()
        let pip = app.buttons["place-pip"]
        XCTAssertTrue(pip.waitForExistence(timeout: 10))
        pip.tap()
        top(app, says: "Pip")
        XCTAssertTrue(app.buttons["Remove Notes.txt"].waitForExistence(timeout: 20))
        XCTAssertTrue(change.exists)
    }
}
