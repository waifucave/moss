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
        // Its name can be changed, as at the computer.
        app.buttons["side-chat-more"].tap()
        app.buttons["side-chat-rename"].firstMatch.tap()
        let name = app.alerts.textFields.firstMatch
        XCTAssertTrue(name.waitForExistence(timeout: 10))
        name.typeText(" again")
        app.alerts.buttons["Save"].tap()
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "identifier == 'side-chats-title' AND label CONTAINS 'again'")).firstMatch.waitForExistence(timeout: 10))
        app.buttons["Done"].firstMatch.tap()
        // The session's menu lists them too.
        app.buttons["session-more"].tap()
        XCTAssertTrue(app.buttons["More"].firstMatch.waitForExistence(timeout: 10))
        app.buttons["More"].firstMatch.tap()
        let all = app.buttons["Side chats"].firstMatch
        XCTAssertTrue(all.waitForExistence(timeout: 10))
        all.tap()
        XCTAssertTrue(app.buttons["side-chat-side1"].waitForExistence(timeout: 10))
        // And has the box to begin another one.
        XCTAssertTrue(app.descendants(matching: .any)["side-ask-field"].firstMatch.exists)
    }

    private func launch(_ session: String, draft: String? = nil) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "session", "-open", session, "-scenario", "branches", "-stillMotion"] + (draft.map { ["-draft", $0, "-focus"] } ?? [])
        app.launch()
        XCTAssertTrue(app.descendants(matching: .any)["session-title"].firstMatch.waitForExistence(timeout: 30))
        return app
    }
    private func ask(_ words: String, _ app: XCUIApplication) {
        let field = app.descendants(matching: .any)["side-ask-field"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        field.tap()
        field.typeText(words)
        app.buttons["side-ask-send"].tap()
    }

    func testTheFirstOneIsBegunFromTheMenu() {
        let app = launch("c2")
        app.buttons["session-more"].tap()
        XCTAssertTrue(app.buttons["More"].firstMatch.waitForExistence(timeout: 10))
        app.buttons["More"].firstMatch.tap()
        let entry = app.buttons["Side chats"].firstMatch
        XCTAssertTrue(entry.waitForExistence(timeout: 10))
        entry.tap()
        XCTAssertTrue(app.staticTexts["side-chat-hint"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["side-ask-send"].isEnabled)
        ask("How long does it take?", app)
        XCTAssertTrue(app.descendants(matching: .any)["You: How long does it take?"].firstMatch.waitForExistence(timeout: 15), app.debugDescription)
        app.buttons["side-chats-back"].tap()
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'side-chat-side'")).firstMatch.waitForExistence(timeout: 10))
    }

    /// Its menu deletes it, after the question every session has; the others are listed again.
    func testASideChatIsDeletedAfterTheQuestion() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "session", "-open", "c1", "-scenario", "sideChats", "-stillMotion"]
        app.launch()
        let waits = app.buttons["side-chat-waits"]
        XCTAssertTrue(waits.waitForExistence(timeout: 30))
        waits.tap()
        let back = app.buttons["side-chats-back"]
        XCTAssertTrue(back.waitForExistence(timeout: 15))
        back.tap()
        let other = app.buttons["side-chat-side2"]
        XCTAssertTrue(other.waitForExistence(timeout: 10))
        other.tap()
        let more = app.buttons["side-chat-more"]
        XCTAssertTrue(more.waitForExistence(timeout: 10))
        more.tap()
        app.buttons["side-chat-delete"].firstMatch.tap()
        let ask = app.alerts["Delete?"]
        XCTAssertTrue(ask.waitForExistence(timeout: 10))
        ask.buttons["Delete"].tap()
        XCTAssertTrue(app.buttons["side-chat-side1"].waitForExistence(timeout: 10))
        XCTAssertFalse(other.exists)
    }

    func testAnAnswerIsHeldAndAskedAbout() {
        let app = launch("c2")
        let answer = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Starting with profile'")).firstMatch
        XCTAssertTrue(answer.waitForExistence(timeout: 20))
        answer.press(forDuration: 1)
        let about = app.buttons["Ask about this in a side chat"].firstMatch
        XCTAssertTrue(about.waitForExistence(timeout: 10))
        about.tap()
        let quoted = app.staticTexts["side-ask-about"]
        XCTAssertTrue(quoted.waitForExistence(timeout: 10))
        XCTAssertTrue(quoted.label.hasPrefix("Starting with profile."), quoted.label)
        ask("Why that one?", app)
        let sent = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'You: ' AND label CONTAINS 'Starting with profile.' AND label CONTAINS 'Why that one?'")).firstMatch
        XCTAssertTrue(sent.waitForExistence(timeout: 15), app.debugDescription)
    }

    func testAnAgentThatCantHoldOneSaysSo() {
        let app = launch("c5", draft: "/bt")
        let row = app.buttons["command-btw"]
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        XCTAssertFalse(row.isEnabled)
        XCTAssertEqual(row.value as? String, "Gemini can't hold a side chat yet.")
    }
}
