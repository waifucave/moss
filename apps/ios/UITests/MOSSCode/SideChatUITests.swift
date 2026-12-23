import XCTest

/// A coding session's side chats on the phone: listed in the session, read and answered there.
final class SideChatUITests: XCTestCase {
    func testASideChatThatAsksIsAnsweredFromItsSession() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "session", "-open", "c1", "-scenario", "sideChats", "-stillMotion"]
        app.launch()
        let waits = app.buttons["side-chat-waits"]
        XCTAssertTrue(waits.waitForExistence(timeout: 20))
        waits.tap()
        XCTAssertTrue(app.staticTexts["Which runs do you mean?"].firstMatch.waitForExistence(timeout: 15))
        app.buttons["side-chats-back"].tap()
        let other = app.buttons["side-chat-side2"]
        XCTAssertTrue(other.waitForExistence(timeout: 10))
        other.tap()
        XCTAssertTrue(app.descendants(matching: .any)["You: Why does the test wait at all?"].firstMatch.waitForExistence(timeout: 15))
        app.buttons["Done"].firstMatch.tap()
        // The session's menu lists them too.
        app.buttons["session-more"].tap()
        let all = app.buttons["Side chats"].firstMatch
        XCTAssertTrue(all.waitForExistence(timeout: 10))
        all.tap()
        XCTAssertTrue(app.buttons["side-chat-side1"].waitForExistence(timeout: 10))
    }
}
