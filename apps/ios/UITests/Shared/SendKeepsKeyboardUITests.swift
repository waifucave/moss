import XCTest

/// Both apps: sending a message leaves the keyboard up (the owner, 2026-12-22: "sending a message shouldnt close the keyboard").
/// The composer stays open and empty with the cursor in it, the new message stands above it, and only the swipe down or a tap on
/// the conversation closes it. With the keyboard down a send opens nothing, and a send that fails keeps the words and the keyboard.
@MainActor
final class SendKeepsKeyboardUITests: XCTestCase {
    private var app: XCUIApplication!
    override func setUp() { continueAfterFailure = false }

    private var bar: XCUIElement { app.descendants(matching: .any).matching(identifier: "chrome-composer").firstMatch }
    private var field: XCUIElement { bar.textViews.firstMatch.exists ? bar.textViews.firstMatch : bar.textFields.firstMatch }
    private var keys: XCUIElement { app.keyboards.firstMatch }
    private var text: String { (field.value as? String) ?? "" }

    private func launch(_ scenario: String, _ more: [String] = []) {
        let code = Bundle(for: Self.self).bundleURL.lastPathComponent.contains("MOSSCode")
        app = XCUIApplication(bundleIdentifier: code ? "com.waifucave.moss.code.ios" : "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", code ? "session" : "conversation", "-open", code ? "c2" : "alpha", "-scenario", scenario, "-stillMotion"] + more
        app.launch()
        XCTAssertTrue(bar.waitForExistence(timeout: 30))
    }
    private func steady(_ e: XCUIElement) -> CGRect {
        var last = CGRect.zero
        for _ in 0..<20 { if e.frame == last { break }; last = e.frame; Thread.sleep(forTimeInterval: 0.4) }
        return e.frame
    }
    private func message(_ words: String) -> XCUIElement {
        app.scrollViews["conversation-transcript"].firstMatch.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "You: " + words)).firstMatch
    }
    private func send(_ words: String) {
        field.typeText(words)
        XCTAssertTrue(bar.buttons["Send"].waitForExistence(timeout: 5))
        bar.buttons["Send"].tap()
        XCTAssertTrue(message(words).waitForExistence(timeout: 10), "the message is sent")
    }

    func testTheKeyboardStaysForTheNextMessage() {
        launch("quiet")
        let resting = steady(bar)
        field.tap()
        XCTAssertTrue(keys.waitForExistence(timeout: 10))
        let open = steady(bar), up = keys.frame
        send("First message")
        let after = steady(bar)
        print("IW send: bar resting \(resting) open \(open) after \(after) keyboard \(up) message \(message("First message").frame)")
        XCTAssertTrue(keys.exists, "the keyboard stays up")
        XCTAssertEqual(keys.frame.minY, up.minY, accuracy: 1)
        XCTAssertEqual(text, "", "the field is empty")
        XCTAssertEqual(after.height, open.height, accuracy: 1, "the composer stays open, at its smallest")
        XCTAssertEqual(after.maxY, open.maxY, accuracy: 1)
        XCTAssertLessThanOrEqual(message("First message").frame.maxY, after.minY + 1, "the message stands above it")
        // No tap into the field: the cursor is still there.
        app.typeText("Second")
        XCTAssertEqual(text, "Second")

        // It closes as before: a tap on the conversation, and the swipe down.
        app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.04, dy: 0.3)).tap()
        XCTAssertTrue(keys.waitForNonExistence(timeout: 10), "a tap on the conversation closes it")
        XCTAssertEqual(steady(bar).height, resting.height, accuracy: 1)
        field.tap()
        XCTAssertTrue(keys.waitForExistence(timeout: 10))
        let start = bar.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.12))
        start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: 110)))
        XCTAssertTrue(keys.waitForNonExistence(timeout: 10), "the swipe down closes it")
    }

    func testWithTheKeyboardDownASendOpensNothing() {
        launch("quiet", ["-draft", "From the rest"])
        XCTAssertTrue(bar.buttons["Send"].waitForExistence(timeout: 10))
        let resting = steady(bar)
        bar.buttons["Send"].tap()
        XCTAssertTrue(message("From the rest").waitForExistence(timeout: 10))
        Thread.sleep(forTimeInterval: 1.5)
        XCTAssertFalse(keys.exists, "no keyboard comes up")
        XCTAssertEqual(steady(bar).height, resting.height, accuracy: 1)
    }

    func testASendThatFailsKeepsTheWordsAndTheKeyboard() {
        launch("sendFails")
        field.tap()
        XCTAssertTrue(keys.waitForExistence(timeout: 10))
        field.typeText(" Please")
        let words = text   // in MOSS, behind the line this scenario has already failed to send
        XCTAssertTrue(words.contains(" Please"))
        bar.buttons["Send"].tap()
        XCTAssertTrue(app.staticTexts["Your message wasn't sent. It is still here."].waitForExistence(timeout: 10))
        Thread.sleep(forTimeInterval: 1.5)
        XCTAssertEqual(text, words)
        XCTAssertTrue(keys.exists, "the keyboard stays up")
    }
}
