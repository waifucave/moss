import XCTest

/// An open thread, for someone who doesn't tap beside its messages: its way out has a name, and its message box is in reach. (Escape isn't pressed here:
/// a test's Escape reaches nothing in the simulator, not even the message box with the cursor in it. It is tried by hand, on an iPad with a keyboard.)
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
        // The chat behind it isn't read out. (The bot's bar over it still is found: hiding it changes nothing there, iOS 27.2.)
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Reply to: '")).firstMatch.exists)
        let close = app.buttons["Close thread"]
        XCTAssertTrue(close.exists)
        close.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.1)).tap()
        XCTAssertTrue(thread.waitForNonExistence(timeout: 10))
        let line = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Reply to: '")).firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 10))
        // Just over the line, in the gap to the message above it: that is the line's too.
        line.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).withOffset(CGVector(dx: 0, dy: -17)).tap()
        XCTAssertTrue(thread.waitForExistence(timeout: 10))
    }
}
