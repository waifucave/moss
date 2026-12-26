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

        let page = app.scrollViews["conversation-transcript"], button = app.buttons["Show earlier messages"]
        for _ in 0..<15 where !(button.exists && button.isHittable) { page.swipeDown(velocity: .fast) }
        XCTAssertTrue(button.isHittable, "the button is at the top")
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
