import XCTest

@MainActor
final class CodeReplyUITests: XCTestCase {
    private func launch(_ page: String) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "session", "-scenario", "quiet", "-open", "c2",
                               "-settingsTab", "widgets-" + page, "-stillMotion"]
        app.launch()
        XCTAssertTrue(app.descendants(matching: .any)["visual-reply-reply"].waitForExistence(timeout: 30))
        return app
    }

    func testCodeFormSubmitsCurrentValues() {
        let app = launch("controls")
        let stable = app.buttons["Stable"].firstMatch
        XCTAssertTrue(stable.waitForExistence(timeout: 10))
        stable.tap()
        let submit = app.buttons["Draft schedule"].firstMatch
        XCTAssertTrue(submit.waitForExistence(timeout: 10))
        submit.tap()
        let message = "You: Channel: Stable\nCity: Porto\nPublish on: 2027-01-14\nNotify reviewers: Yes"
        let sent = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", message))
        XCTAssertTrue(sent.firstMatch.waitForExistence(timeout: 10))
        XCTAssertEqual(sent.count, 1)
    }

    func testStudyToolsStayLocal() {
        let app = launch("study")
        let pick = app.buttons["Buenos días"].firstMatch
        XCTAssertTrue(pick.waitForExistence(timeout: 10))
        pick.tap()
        app.buttons["Check answer"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Correct"].firstMatch.waitForExistence(timeout: 10))
        app.buttons["Show answer"].firstMatch.tap()
        let done = app.buttons["Got it"].firstMatch
        XCTAssertTrue(done.waitForExistence(timeout: 10))
        if !done.isHittable { app.swipeUp() }
        done.tap()
        XCTAssertTrue(app.staticTexts["Review complete"].firstMatch.waitForExistence(timeout: 10))
        XCTAssertEqual(app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'You: '")).count, 1)
    }
}
