import XCTest

/// Where MOSS Code's parts stand on the real screen, in points.
@MainActor
final class CodeMeasuresUITests: XCTestCase {
    private func launch(_ args: [String]) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = args + ["-stillMotion"]
        app.launch()
        return app
    }

    func testCopyAndShareStandCloseAndEachKeepsItsWholeTouch() {
        let app = launch(["-screen", "session", "-open", "c1", "-scenario", "codeLayout"])
        let copy = app.buttons["Copy answer"], share = app.buttons["Share answer"]
        XCTAssertTrue(copy.waitForExistence(timeout: 30))
        print("IW answer marks \(copy.frame) \(share.frame)")
        for one in [copy, share] {
            XCTAssertGreaterThanOrEqual(one.frame.width, 43.9)
            XCTAssertGreaterThanOrEqual(one.frame.height, 43.9)
            XCTAssertTrue(one.isHittable)
        }
        // Each drawing lies three points from the edge the two share.
        XCTAssertEqual(copy.frame.maxX, share.frame.minX, accuracy: 0.5)
        XCTAssertGreaterThanOrEqual(copy.frame.minX, 0)
        XCTAssertEqual(copy.frame.maxX, 45, accuracy: 1)
    }

    /// The side panel's list and the Environments page are one list: the same chips, rows and marks.
    func testTheTwoListsOfSessionsStandAlike() {
        var tops: [CGFloat] = []
        for (screen, row) in [("sessions", "list-row"), ("environments", "environment-c2")] {
            let app = launch(["-screen", screen, "-scenario", "codeLayout"])
            let all = app.buttons["All"].firstMatch
            XCTAssertTrue(all.waitForExistence(timeout: 30))
            let bar = app.navigationBars.firstMatch.frame
            print("IW \(screen) bar \(bar) all \(all.frame)")
            XCTAssertEqual(all.frame.minX, 24, accuracy: 1)
            XCTAssertEqual(all.frame.height, 44, accuracy: 1)
            tops.append(all.frame.minY)
            let one = app.descendants(matching: .any).matching(identifier: row).firstMatch
            XCTAssertTrue(one.waitForExistence(timeout: 10))
            print("IW \(screen) row \(one.frame)")
            XCTAssertEqual(one.frame.minX, 24, accuracy: 1)
            XCTAssertEqual(one.frame.height, 52, accuracy: 1)
            app.terminate()
        }
        XCTAssertEqual(tops[0], tops[1], accuracy: 1)
    }
}
