import XCTest

@MainActor
final class BasicReplyUITests: XCTestCase {
    private func launch(_ page: String) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation", "-scenario", "quiet", "-open", "alpha", "-settingsTab", "basic-" + page, "-stillMotion"]
        app.launch()
        return app
    }
    /// A bot asks with a question card since 2026-12-24; choices in an older reply are read as its words.
    func testChoicesOfAnOlderReplyAreItsWords() {
        let app = launch("choices")
        for words in ["Before lunch", "After 3 pm", "Friday instead"] { XCTAssertTrue(app.staticTexts["• " + words].waitForExistence(timeout: 20), words) }
        XCTAssertFalse(app.buttons["Before lunch"].exists)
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
    /// Photos stand side by side, and a swipe brings the last one in.
    func testPhotosAreSwipedThrough() {
        let app = launch("photos")
        let first = app.buttons["Harbour house, Two rooms, right at the water"], last = app.buttons["Dune cabin"]
        XCTAssertTrue(first.waitForExistence(timeout: 20))
        XCTAssertTrue(first.isHittable)
        let before = first.frame, page = app.windows.firstMatch.frame
        // Swiped at the place the first stood: the first itself is out of sight after one.
        let row = app.windows.firstMatch.coordinate(withNormalizedOffset: .zero)
        for _ in 0..<2 {
            row.withOffset(CGVector(dx: page.maxX - 60, dy: before.midY)).press(forDuration: 0.05, thenDragTo: row.withOffset(CGVector(dx: 60, dy: before.midY)))
        }
        // One swipe more than there are photos answers nothing.
        XCTAssertFalse(app.descendants(matching: .any).matching(identifier: "reply-thread").firstMatch.waitForExistence(timeout: 2))
        XCTAssertFalse(app.buttons["Cancel reply"].exists)
        XCTAssertTrue(last.wait(for: \.isHittable, toEqual: true, timeout: 6))
        XCTAssertLessThan(first.frame.minX, before.minX)
        XCTAssertLessThanOrEqual(last.frame.maxX, page.maxX + 1)
    }
}
