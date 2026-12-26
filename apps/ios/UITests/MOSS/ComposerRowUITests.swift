import XCTest

/// The composer's one row at the largest accessibility text size (AX5): what can be seen in it (the field, the plus, the send
/// and voice buttons) lies inside the row's frame. The frames are printed with the prefix `IW ` (the one the workflow's log filter keeps).
final class ComposerRowUITests: XCTestCase {
    func testEverythingInTheComposerRowLiesInsideIt() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        // (No card waits: that one has the box, and scrolls in it.)
        app.launchArguments = ["-screen", "conversation", "-scenario", "quiet"] + ["-stillMotion", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        app.launch()
        let row = app.descendants(matching: .any).matching(identifier: "chrome-composer").firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 30), "the composer's bar is drawn")
        // Steady: the same frame twice, half a second apart.
        var last = CGRect.zero
        for _ in 0..<20 { if row.frame == last { break }; last = row.frame; Thread.sleep(forTimeInterval: 0.5) }
        let box = row.frame
        print("IW composer bar: \(box)")
        var seen = 0
        for e in row.descendants(matching: .any).allElementsBoundByIndex where e.exists && !e.frame.isEmpty && e.frame != box {
            let f = e.frame
            seen += 1
            print("IW composer part: \(e.elementType.rawValue) '\(e.label)' \(f)")
            XCTAssertGreaterThanOrEqual(f.minX, box.minX - 1, "'\(e.label)' starts inside the row")
            XCTAssertLessThanOrEqual(f.maxX, box.maxX + 1, "'\(e.label)' ends inside the row")
            XCTAssertGreaterThanOrEqual(f.minY, box.minY - 1, "'\(e.label)' is not above the row")
            XCTAssertLessThanOrEqual(f.maxY, box.maxY + 1, "'\(e.label)' is not below the row")
        }
        XCTAssertGreaterThan(seen, 0, "the row has parts to measure")
    }
}
