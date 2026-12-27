import XCTest

/// The MOSS Code block under a bot's own: this device has MOSS alone, so a press says what is missing and the page stays.
@MainActor
final class MossCodeBlockUITests: XCTestCase {
    func testWithoutMossCodeANoteSaysSo() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation", "-open", "ember", "-settingsTab", "more", "-stillMotion"]
        app.launch()
        let block = app.buttons["open-moss-code"]
        XCTAssertTrue(block.waitForExistence(timeout: 30))
        XCTAssertEqual(block.label, "MOSS Code")
        block.tap()
        XCTAssertTrue(app.alerts["MOSS Code isn’t on this phone"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.alerts.staticTexts["Install it to work with your coding agents from here."].exists)
        app.alerts.buttons["OK"].tap()
        XCTAssertTrue(block.waitForExistence(timeout: 10) && block.isHittable)
        XCTAssertEqual(app.state, .runningForeground)
    }

    /// At the largest letters the page is longer than the screen: at its very end the last block and the line under it stand clear of the search field and the
    /// tabs. The picture of it is kept with the run.
    func testAtItsEndTheLastBlockAndTheLineStandClear() {
        for dark in [false, true] {
            let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
            app.launchArguments = ["-screen", "conversation", "-open", "ember", "-settingsTab", "more", "-stillMotion", "-UIPreferredContentSizeCategoryName", AuditRunner.largest] + (dark ? ["-dark"] : [])
            app.launch()
            let block = app.buttons["open-moss-code"], line = app.staticTexts["Tap and hold a block to pin it to the tab bar"], search = app.buttons["places-search"]
            XCTAssertTrue(app.descendants(matching: .any)["place-plugins"].waitForExistence(timeout: 30))
            // To the very end: until a swipe moves nothing any more.
            var last = CGFloat.infinity
            for _ in 0..<12 {
                app.swipeUp()
                AuditRunner.settle(app, name: "places", size: AuditRunner.largest)
                let now = line.exists ? line.frame.maxY : last
                if line.exists, abs(now - last) < 1 { break }
                last = now
            }
            let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            picture.name = "places end largest \(dark ? "dark" : "light")"; picture.lifetime = .keepAlways
            add(picture)
            print("IW PLACES END \(dark ? "dark" : "light"): block \(block.frame), line \(line.frame), search \(search.frame)")
            XCTAssertTrue(search.exists && line.exists && block.exists)
            XCTAssertLessThanOrEqual(line.frame.maxY, search.frame.minY, "the line under the blocks")
            XCTAssertLessThanOrEqual(block.frame.maxY, line.frame.minY + 1, "the last block")
            XCTAssertTrue(block.isHittable)
            app.terminate()
        }
    }
}
