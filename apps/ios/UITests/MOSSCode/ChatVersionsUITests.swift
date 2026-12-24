import XCTest

/// A chat's versions: the arrows under the message lead from one to the other, and a message can be written anew from its menu.
final class ChatVersionsUITests: XCTestCase {
    func testTheArrowsLeadFromOneToTheOther() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "session", "-open", "chat1b", "-scenario", "chatVersions", "-stillMotion"]
        app.launch()
        XCTAssertTrue(app.staticTexts["Version 2 of 2"].waitForExistence(timeout: 20))
        XCTAssertFalse(app.buttons["Version after"].isEnabled)
        app.buttons["Version before"].tap()
        XCTAssertTrue(app.staticTexts["Version 1 of 2"].waitForExistence(timeout: 15))
        let mine = app.descendants(matching: .any)["You: And by car?"].firstMatch
        XCTAssertTrue(mine.waitForExistence(timeout: 10))
        mine.press(forDuration: 1)
        let edit = app.buttons["Edit"].firstMatch
        XCTAssertTrue(edit.waitForExistence(timeout: 10))
        edit.tap()
        let cancel = app.buttons["Cancel edit"]
        XCTAssertTrue(cancel.waitForExistence(timeout: 10))
        cancel.tap()
        XCTAssertTrue(cancel.waitForNonExistence(timeout: 10))
    }
}
