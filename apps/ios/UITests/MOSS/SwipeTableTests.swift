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

    /// The app busy once after the finger went down.
    func testBusy() {
        for old in [true, false] {
            for ms in [0, 200, 400, 700] {
                for n in 1...2 {
                    let app = launch(["-scrollTop", "-holdAfterTouch", "\(ms)"] + (old ? ["-oldSwipeClock", "YES"] : []))
                    pair(app, "busy \(ms) \(old ? "old" : "new") \(n)", 0.3, 0.5, 140, 0, 2000, 0.01)
                    app.terminate()
                }
            }
        }
    }
    private func table(_ tag: String, _ old: Bool, _ extra: [String] = []) {
        let app = launch(extra + (old ? ["-oldSwipeClock", "YES"] : []))
        for y in [0.25, 0.5, 0.7] as [CGFloat] { for x in [0.06, 0.3, 0.6] as [CGFloat] { pair(app, tag, x, y, 140, 0, 1000, 0.05) } }
        for speed in [150, 400, 3000] as [CGFloat] { pair(app, tag, 0.3, 0.5, 140, 0, speed, 0.05) }
        for rest in [0.2, 0.3, 0.45] { pair(app, tag, 0.3, 0.5, 140, 0, 1000, rest) }
        for dy in [-60, 60, 90, 120] as [CGFloat] { pair(app, tag, 0.3, 0.5, 140, dy, 1000, 0.05) }
        for dx in [25, 40, 70] as [CGFloat] { pair(app, tag, 0.3, 0.5, dx, 0, 1000, 0.05) }
    }
    func testTableNew() { table("top", false, ["-scrollTop"]) }
    func testTableEnd() { table("end", false) }
    func testTableQuiet() { table("quiet", false, ["-scenario", "quiet"]) }
    func testLoadOld() { for n in 1...3 { let app = launch(["-scrollTop", "-oldSwipeClock", "YES"]); for _ in 1...5 { pair(app, "load old \(n)", 0.3, 0.5, 140, 0, 2000, 0.01) } } }
    func testLoadNew() { for n in 1...3 { let app = launch(["-scrollTop"]); for _ in 1...5 { pair(app, "load new \(n)", 0.3, 0.5, 140, 0, 2000, 0.01) } } }
}
