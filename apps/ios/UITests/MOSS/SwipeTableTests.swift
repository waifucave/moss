import XCTest

/// Try only: which swipes open and close the side panel.
@MainActor
final class SwipeTableTests: XCTestCase {
    private func launch(_ extra: [String]) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation", "-stillMotion"] + extra
        app.launch()
        _ = app.scrollViews["conversation-transcript"].firstMatch.waitForExistence(timeout: 60)
        return app
    }
    private func drag(_ app: XCUIApplication, _ x: CGFloat, _ y: CGFloat, _ way: CGVector, _ speed: CGFloat, _ rest: TimeInterval) {
        let from = app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: x, dy: y))
        NSLog("IWPAN --- %.2f,%.2f by %.0f,%.0f at %.0f after %.2f", x, y, way.dx, way.dy, speed, rest)
        from.press(forDuration: rest, thenDragTo: from.withOffset(way), withVelocity: XCUIGestureVelocity(rawValue: speed), thenHoldForDuration: 0)
    }
    private func pair(_ app: XCUIApplication, _ tag: String, _ x: CGFloat, _ y: CGFloat, _ dx: CGFloat, _ dy: CGFloat, _ speed: CGFloat, _ rest: TimeInterval) {
        let close = app.buttons["Close the side panel"]
        drag(app, x, y, CGVector(dx: dx, dy: dy), speed, rest)
        let opened = close.waitForExistence(timeout: 4)
        if !opened { app.buttons["drawer-open"].firstMatch.tap(); _ = close.waitForExistence(timeout: 10) }
        drag(app, 0.8, y, CGVector(dx: -dx, dy: dy), speed, rest)
        let closed = close.waitForNonExistence(timeout: 4)
        if !closed { app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap(); _ = close.waitForNonExistence(timeout: 10) }
        print("IW SWIPE \(tag) from \(x),\(y) by \(dx),\(dy) speed \(speed) rest \(rest): opened \(opened) closed \(closed)")
        fflush(stdout)
    }

    /// The app busy once, right after the finger went down on a message (or beside it). What came of it.
    private func busy(_ tag: String, _ ms: Int, old: Bool, x: CGFloat, way: CGVector) {
        for n in 1...3 {
            let app = launch(["-scenario", "quiet", "-scrollTop", "-holdAfterTouch", "\(ms)"] + (old ? ["-oldSwipeClock", "YES"] : []))
            let bubble = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'You: Can you ship the docs fix tonight?'")).firstMatch
            XCTAssertTrue(bubble.waitForExistence(timeout: 30)); sleep(2)
            let was = bubble.frame, from = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x < 0 ? was.midX : x, dy: was.midY))
            from.press(forDuration: 0.01, thenDragTo: from.withOffset(way), withVelocity: XCUIGestureVelocity(rawValue: 1200), thenHoldForDuration: 0)
            sleep(2)
            let menu = app.buttons["Copy"].exists, panel = app.buttons["Close the side panel"].exists, thread = app.descendants(matching: .any)["reply-thread"].exists
            print("IW BUSY \(tag) \(ms) \(old ? "old" : "new") \(n): menu \(menu) panel \(panel) thread \(thread) moved \(bubble.exists ? "\(Int(bubble.frame.minY - was.minY))" : "away")")
            fflush(stdout); app.terminate()
        }
    }
    func testUp() { for ms in [0, 600] { busy("up on message", ms, old: true, x: -1, way: CGVector(dx: 0, dy: -160)) } }
    func testLeft() { for old in [true, false] { busy("left on message", 600, old: old, x: -1, way: CGVector(dx: -120, dy: 0)) } }
    func testRight() { for old in [true, false] { busy("right on message", 600, old: old, x: -1, way: CGVector(dx: 120, dy: 0)) } }
    func testRightBeside() { for old in [true, false] { busy("right beside", 600, old: old, x: 60, way: CGVector(dx: 140, dy: 0)) } }
}
