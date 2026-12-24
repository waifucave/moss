import XCTest

/// Answers keep coming in above a card that waits: it stays where it is, touched or not.
final class CardHoldUITests: XCTestCase {
    func testACardStaysWhereItIsWhileAnswersComeIn() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "session", "-open", "c1", "-scenario", "heldCard", "-stillMotion"]
        app.launch()
        let deny = app.buttons["Deny"]
        XCTAssertTrue(deny.waitForExistence(timeout: 20))
        func section(_ n: Int) -> XCUIElement { app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Section \(n) is done")).firstMatch }
        XCTAssertTrue(section(1).waitForExistence(timeout: 20))
        let stood = deny.frame
        XCTAssertTrue(section(2).waitForExistence(timeout: 20))
        XCTAssertEqual(deny.frame.minY, stood.minY, accuracy: 1, "nobody touches it")
        // On its question, where a press answers nothing.
        app.staticTexts["Delete a folder?"].firstMatch.press(forDuration: 4)
        XCTAssertTrue(section(3).waitForExistence(timeout: 20))
        XCTAssertEqual(deny.frame.minY, stood.minY, accuracy: 1, "a finger was on it")
    }

    func testTheAnswersOfACardWhoseEnvironmentIsThereCanBePressed() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "session", "-open", "c1", "-scenario", "heldCard", "-stillMotion"]
        app.launch()
        XCTAssertTrue(app.buttons["Deny"].waitForExistence(timeout: 20))
        sleep(3)
        XCTAssertTrue(app.buttons["Deny"].isEnabled)
        XCTAssertTrue(app.buttons["Allow"].isEnabled)
    }

    func testTheAnswersRestWhileTheEnvironmentIsAway() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "session", "-open", "c1", "-scenario", "cardAway", "-stillMotion"]
        app.launch()
        XCTAssertTrue(app.buttons["Deny"].waitForExistence(timeout: 20))
        XCTAssertTrue(app.descendants(matching: .any)["card-away"].firstMatch.exists)
        // Longer than a card new to the screen holds its answers back.
        sleep(3)
        XCTAssertFalse(app.buttons["Allow"].isEnabled)
        XCTAssertFalse(app.buttons["Deny"].isEnabled)
    }
}
