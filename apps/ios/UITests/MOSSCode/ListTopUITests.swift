import XCTest

/// MOSS Code's sessions list: the top row (Settings, the bell, search and plus) stays fixed at the top while the list scrolls under it.
/// The list is drawn at a large text size so it is taller than the screen; the frames are printed (`LISTTOP …`).
final class ListTopUITests: XCTestCase {
    func testTheTopStaysInPlaceWhileTheListScrolls() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "sessions", "-stillMotion", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"]
        app.launch()
        let top = app.descendants(matching: .any).matching(identifier: "list-top").firstMatch
        XCTAssertTrue(top.waitForExistence(timeout: 30), "the top is drawn")
        let row = app.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'list-row' AND label BEGINSWITH %@", "Fix the flaky pairing test")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 30), "the row is drawn")
        sleep(2)
        let top0 = top.frame, row0 = row.frame
        let window = app.windows.firstMatch
        window.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.8))
            .press(forDuration: 0.05, thenDragTo: window.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.55)), withVelocity: .slow, thenHoldForDuration: 0.4)
        sleep(2)
        let top1 = top.frame, row1 = row.exists ? row.frame : .null
        print("LISTTOP MOSSCode top \(top0) -> \(top1), row \(row0) -> \(row1)")
        XCTAssertTrue(row1.isNull || row1.minY < row0.minY - 40, "the list scrolled: the row moved up (\(row0.minY) -> \(row1.minY))")
        XCTAssertTrue(top.exists, "the top is still there after the scroll")
        XCTAssertEqual(top1.minY, top0.minY, accuracy: 0.5, "the top did not move")
        XCTAssertEqual(top1.height, top0.height, accuracy: 0.5, "the top kept its size")
        // Back at the top, the first row starts below the top.
        window.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3))
            .press(forDuration: 0.05, thenDragTo: window.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95)), withVelocity: .fast, thenHoldForDuration: 0.2)
        sleep(2)
        XCTAssertGreaterThanOrEqual(row.frame.minY, top.frame.maxY - 1, "scrolled back, the row is below the top")
        // Scrolled again, a tap on Settings (where the top draws it) opens Settings.
        window.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.8))
            .press(forDuration: 0.05, thenDragTo: window.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.55)), withVelocity: .slow, thenHoldForDuration: 0.4)
        sleep(2)
        let settings = app.buttons["Settings"].firstMatch
        XCTAssertTrue(settings.exists, "Settings is still in the top")
        window.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: settings.frame.midX, dy: settings.frame.midY)).tap()
        XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 10), "a tap on Settings opens Settings while the list is scrolled")
        app.terminate()
    }
}
