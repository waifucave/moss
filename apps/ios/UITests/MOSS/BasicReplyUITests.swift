import XCTest

@MainActor
final class BasicReplyUITests: XCTestCase {
    private func launch(_ page: String) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation", "-scenario", "quiet", "-open", "alpha", "-settingsTab", "basic-" + page, "-stillMotion"]
        app.launch()
        return app
    }
    func testAChoiceSendsExactlyItsWords() {
        let app = launch("choices")
        let choice = app.buttons["Before lunch"]
        XCTAssertTrue(choice.waitForExistence(timeout: 20))
        choice.tap()
        XCTAssertTrue(app.descendants(matching: .any)["You: Before lunch"].waitForExistence(timeout: 10))
    }
    /// What a new bot should do is written while making it, and is there afterwards on the Instructions tab of its settings.
    func testANewBotIsToldWhatItShouldDoAndTheWordsAreInItsSettings() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "home", "-scenario", "quiet", "-newBot", "-stillMotion"]
        app.launch()
        let name = app.textFields["Name"].firstMatch
        XCTAssertTrue(name.waitForExistence(timeout: 20))
        name.tap(); name.typeText("Cook")
        let task = app.descendants(matching: .any)["new-bot-task"].firstMatch
        XCTAssertTrue(task.waitForExistence(timeout: 5))
        task.tap(); task.typeText("Plan our meals")
        app.buttons["Create"].tap()
        let face = app.descendants(matching: .any)["bot-top-name"].firstMatch
        XCTAssertTrue(face.waitForExistence(timeout: 15))
        face.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.32)).press(forDuration: 0.8)
        let tab = app.segmentedControls.buttons["Instructions"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 10))
        tab.tap()
        let words = app.descendants(matching: .any)["bot-instructions"].firstMatch
        XCTAssertTrue(words.waitForExistence(timeout: 10))
        XCTAssertEqual(words.value as? String, "Plan our meals")
    }
    func testOneTapOpensThePairedSessionInAChat() {
        let app = launch("session")
        let session = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Move the settings page")).firstMatch
        XCTAssertTrue(session.waitForExistence(timeout: 20))
        session.tap()
        XCTAssertTrue(app.staticTexts["Move the settings page to the new form"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.buttons["Done"].exists)
    }
    func testPhotoChangesLocally() {
        let app = launch("photos")
        let next = app.buttons["Next photo"]
        XCTAssertTrue(next.waitForExistence(timeout: 20))
        next.tap()
        XCTAssertTrue(app.staticTexts["One eye closed"].waitForExistence(timeout: 6))
    }
}
