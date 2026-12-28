import XCTest

/// A coding session's message box on the phone: a typed `/`, the messages that wait, and the side chat `/btw` begins.
@MainActor
final class MessageBoxUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")

    private func launch(_ scenario: String, _ session: String, draft: String) -> XCUIElement {
        app.launchArguments = ["-screen", "session", "-open", session, "-scenario", scenario, "-draft", draft, "-focus", "-stillMotion"]
        app.launch()
        let bar = app.descendants(matching: .any)["chrome-composer"]
        XCTAssertTrue(bar.waitForExistence(timeout: 30))
        return bar.textViews.firstMatch.exists ? bar.textViews.firstMatch : bar.textFields.firstMatch
    }
    private func says(_ field: XCUIElement, _ words: String, _ line: UInt = #line) {
        // An empty box reads its placeholder, or nothing.
        let done = expectation(for: NSPredicate { _, _ in ((field.value as? String) ?? "") == words || (words.isEmpty && (field.value as? String) == field.placeholderValue) }, evaluatedWith: field)
        XCTAssertEqual(XCTWaiter().wait(for: [done], timeout: 30), .completed, "the box says \(field.value ?? "")", line: line)
    }

    func testAPressOnACommandFillsItInAndBtwOpensASideChat() {
        let field = launch("quiet", "c3", draft: "/b")
        let btw = app.buttons["command-btw"]
        XCTAssertTrue(btw.waitForExistence(timeout: 15))
        btw.tap()
        says(field, "/btw ")
        XCTAssertFalse(btw.exists)
        field.typeText("how long does it take?")
        app.buttons["Send"].firstMatch.tap()
        XCTAssertTrue(app.descendants(matching: .any)["You: how long does it take?"].firstMatch.waitForExistence(timeout: 15))
        XCTAssertTrue(app.staticTexts["side-chats-title"].exists)
    }

    func testSendingFromEarlierGoesToTheNewMessage() {
        app.launchArguments = ["-screen", "session", "-open", "c2", "-scenario", "bottomEdge", "-scrollTo", "intro", "-draft", "Please check the totals again."]
        app.launch()
        let bar = app.descendants(matching: .any)["chrome-composer"]
        let send = bar.buttons["Send"].firstMatch
        XCTAssertTrue(send.waitForExistence(timeout: 30))
        AuditRunner.settle(app, name: "reading earlier", size: nil)
        let intro = app.descendants(matching: .any)["You: Can you check my notes?"].firstMatch
        XCTAssertTrue(intro.isHittable)
        send.tap()
        let mine = app.descendants(matching: .any)["You: Please check the totals again."].firstMatch
        XCTAssertTrue(mine.waitForExistence(timeout: 10))
        AuditRunner.settle(app, name: "after sending", size: nil)
        XCTAssertFalse(intro.isHittable)
        XCTAssertTrue(mine.isHittable)
        XCTAssertLessThanOrEqual(mine.frame.maxY, bar.frame.minY + 1)
    }

    func testHoldingSendQueuesAndAWaitingMessageIsTakenBack() {
        let field = launch("messageBox", "c1", draft: "Use the short name")
        let send = app.buttons["send-while-working"]
        XCTAssertTrue(send.waitForExistence(timeout: 15))
        // The keyboard comes up with the page and takes the box along: pressed on its way, the finger holds what was there before.
        AuditRunner.settle(app, name: "message box", size: nil)
        send.press(forDuration: 1)
        let queue = app.buttons["Queue"].firstMatch
        XCTAssertTrue(queue.waitForExistence(timeout: 10))
        queue.tap()
        says(field, "")
        XCTAssertTrue(app.staticTexts["Use the short name"].waitForExistence(timeout: 10), "it stands over the box")
        app.buttons["Take back"].firstMatch.tap()
        says(field, "Then run the whole file once more")
    }
}
