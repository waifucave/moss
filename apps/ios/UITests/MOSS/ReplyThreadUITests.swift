import XCTest

/// An open thread, for someone who doesn't tap beside its messages: its way out has a name, and its message box is in reach.
@MainActor
final class ReplyThreadUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
    private var thread: XCUIElement { app.descendants(matching: .any).matching(identifier: "reply-thread").firstMatch }

    private func open() {
        app.launchArguments = ["-screen", "conversation", "-open", "ember", "-stillMotion"]
        app.launch()
        let line = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Reply to: '")).firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 40))
        line.tap()
        XCTAssertTrue(thread.waitForExistence(timeout: 10))
    }

    func testItsWayOutHasANameAndTheBoxStaysInReach() {
        open()
        XCTAssertEqual(thread.label, "Thread")
        let box = app.descendants(matching: .any)["chrome-composer"]
        XCTAssertTrue(box.isHittable)
        XCTAssertTrue(box.descendants(matching: .any).matching(NSPredicate(format: "label == 'Reply'")).firstMatch.exists)
        // The chat behind it isn't read out.
        XCTAssertFalse(app.descendants(matching: .any)["bot-top-name"].exists)
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Reply to: '")).firstMatch.exists)
        let close = app.buttons["Close thread"]
        XCTAssertTrue(close.exists)
        close.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.1)).tap()
        XCTAssertTrue(thread.waitForNonExistence(timeout: 10))
        XCTAssertTrue(app.descendants(matching: .any)["bot-top-name"].waitForExistence(timeout: 10))
    }

    func testEscapeClosesIt() {
        open()
        // The search answers its key first: then the keys reach the app here, and what follows says something about Escape.
        app.typeKey("k", modifierFlags: .command)
        let search = app.descendants(matching: .any).matching(identifier: "search-tabs").firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 10), "the keys reach the app")
        app.typeKey(.escape, modifierFlags: [])
        XCTAssertTrue(search.waitForNonExistence(timeout: 10))
        XCTAssertTrue(thread.exists)
        app.typeKey(.escape, modifierFlags: [])
        XCTAssertTrue(thread.waitForNonExistence(timeout: 10))
    }
}
