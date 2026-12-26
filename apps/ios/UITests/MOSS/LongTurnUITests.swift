import XCTest

/// The bot has called hundreds of tools since the last message, and goes on: the messages before that stay in sight.
@MainActor
final class LongTurnUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")

    override func record(_ issue: XCTIssue) {
        var issue = issue
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = "screen at failure"; shot.lifetime = .keepAlways
        issue.add(shot)
        super.record(issue)
    }
    private func message(_ n: Int) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Message \(n).")).firstMatch
    }
    private var start: XCUIElement { app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "This is the start of your conversation")).firstMatch }

    func testTheLatestMessagesStayAndEarlierOnesComeWhileATurnWorksLong() {
        continueAfterFailure = false
        app.launchArguments = ["-screen", "conversation", "-open", "alpha", "-scenario", "longTurn", "-stillMotion"]
        app.launch()
        XCTAssertTrue(message(129).waitForExistence(timeout: 30), "the last message, behind 900 events of work")
        XCTAssertFalse(start.exists)
        // The turn goes on and the conversation is read again every three seconds.
        Thread.sleep(forTimeInterval: 10)
        XCTAssertTrue(message(129).isHittable, "still in sight after it was read again")
        XCTAssertFalse(start.exists)

        let page = app.scrollViews["conversation-transcript"], button = app.buttons["Show earlier messages"], top = app.descendants(matching: .any)["bot-top"].firstMatch
        // Clear of the bar with the bot's name, which takes the press while the button is still behind it (as in LongConversationUITests).
        func clear() -> Bool { button.exists && button.frame.midY - 8 > top.frame.maxY + 14 }
        for _ in 0..<15 where !clear() { page.swipeDown(velocity: .fast) }
        XCTAssertTrue(clear(), "the button is at the top: \(button.frame) under \(top.frame)")
        XCTAssertTrue(message(70).exists, "the page begins here")
        XCTAssertFalse(message(69).exists)
        button.tap()
        Thread.sleep(forTimeInterval: 3)
        page.swipeDown(velocity: .slow)
        XCTAssertTrue(message(69).waitForExistence(timeout: 15), "the earlier ones came")
        // Read again meanwhile, they stay.
        Thread.sleep(forTimeInterval: 7)
        XCTAssertTrue(message(69).exists)
    }
}
