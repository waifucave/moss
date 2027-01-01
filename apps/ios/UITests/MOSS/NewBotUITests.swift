import XCTest

/// Making a bot. A class of its own for its place: a part's tests run in the order of their names, and as one of the first, while the new simulator
/// still starts its widgets, this one waited in vain in 5 of 18 runs.
@MainActor
final class NewBotUITests: XCTestCase {
    /// What a new bot should do is written while making it, and is there afterwards on the Instructions tab of its settings.
    func testANewBotIsToldWhatItShouldDoAndTheWordsAreInItsSettings() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "home", "-scenario", "quiet", "-stillMotion"]
        app.launch()
        // Opened as a person opens it: a form that is up already as the app starts is now and then closed again by iOS (10 of 40 starts).
        let drawer = app.buttons["drawer-open"].firstMatch
        XCTAssertTrue(drawer.waitForExistence(timeout: 20)); drawer.tap()
        let plus = app.buttons["New bot"].firstMatch
        XCTAssertTrue(plus.waitForExistence(timeout: 10)); plus.tap()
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
}
