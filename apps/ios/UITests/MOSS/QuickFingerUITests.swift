import XCTest

/// What a quick finger did counts by its own time. A class of its own for its place, as with `NewBotUITests`: it measures time, and among the first
/// tests of a part it failed in 3 of 17 runs.
@MainActor
final class QuickFingerUITests: XCTestCase {
    private func launch(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation", "-stillMotion"] + extra
        app.launch()
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    /// The app is busy for longer than a hold takes, just after the finger went down: what the finger did meanwhile counts, by its own time. A swipe
    /// answers or opens the side panel, a drag scrolls, and none of them is a hold.
    func testAQuickFingerIsUnderstoodWhenTheAppIsBusyJustAfterTheTouch() {
        for way in [CGVector(dx: -120, dy: 0), CGVector(dx: 120, dy: 0), CGVector(dx: 0, dy: -160)] {
            let app = launch(["-scenario", "quiet", "-scrollTop", "-holdAfterTouch", "600"])
            let bubble = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'You: Can you ship the docs fix tonight?'")).firstMatch
            XCTAssertTrue(bubble.waitForExistence(timeout: 30))
            AuditRunner.settle(app, name: "swipe", size: nil)
            let before = bubble.frame.minY, from = bubble.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            from.press(forDuration: 0.01, thenDragTo: from.withOffset(way), withVelocity: .fast, thenHoldForDuration: 0)
            if way.dx < 0 { XCTAssertTrue(element(app, "reply-thread").waitForExistence(timeout: 10), "a swipe to the left answers") }
            if way.dx > 0 { XCTAssertTrue(app.buttons["Close the side panel"].waitForExistence(timeout: 10), "one to the right opens the panel") }
            if way.dx == 0 {
                AuditRunner.settle(app, name: "swipe", size: nil)
                XCTAssertTrue(!bubble.exists || bubble.frame.minY < before - 60, "a drag scrolls")
            }
            XCTAssertFalse(app.buttons["Copy"].exists, "no hold")
            app.terminate()
        }
    }

    /// The app is busy for the first half of a drag, or for all of it: the conversation still goes as far as the finger went.
    func testTheConversationGoesAsFarAsTheFinger() {
        continueAfterFailure = true
        for busy in ["250", "1000"] { goes(launch(["-scenario", "quiet", "-scrollTop", "-holdAfterTouch", busy]), busy) }
    }
    private func goes(_ app: XCUIApplication, _ busy: String) {
        let bubble = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'You: Can you ship the docs fix tonight?'")).firstMatch
        XCTAssertTrue(bubble.waitForExistence(timeout: 30))
        AuditRunner.settle(app, name: "drag", size: nil)
        let before = bubble.frame.minY, from = bubble.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        // (It lies still at the end: nothing goes on by itself.)
        from.press(forDuration: 0.01, thenDragTo: from.withOffset(CGVector(dx: 0, dy: -90)), withVelocity: 250, thenHoldForDuration: 0.4)
        AuditRunner.settle(app, name: "drag", size: nil)
        XCTAssertEqual(before - bubble.frame.minY, 90, accuracy: 22, "busy for \(busy) ms")
        app.terminate()
    }
}
