import XCTest

/// MOSS Code's tab bar, on the fake, headless in a simulator: a tap switches the session in place, a long press on a
/// session in the list adds it to the bar, and a long press on an item opens its menu.
final class TabBarUITests: XCTestCase {
    private var running: XCUIApplication?
    private func launch(_ args: [String]) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = args + ["-stillMotion"]
        app.launch()
        running = app
        return app
    }
    override func record(_ issue: XCTIssue) {
        var issue = issue
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = "screen at failure"; shot.lifetime = .keepAlways
        issue.add(shot)
        if let app = running, app.state == .runningForeground {
            let tree = XCTAttachment(string: app.debugDescription)
            tree.name = "view hierarchy at failure"; tree.lifetime = .keepAlways
            issue.add(tree)
        }
        super.record(issue)
    }
    private func barItems(_ app: XCUIApplication) -> XCUIElementQuery {
        app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'bar-item-'"))
    }
    private func text(_ app: XCUIApplication, containing words: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS[c] %@", words)).firstMatch
    }

    /// At the largest accessibility text size the last answer ends above the composer and the composer above the bar, where the
    /// conversation opens and after it is scrolled to its end. The measured edges are printed (`EDGES ...`).
    func testTheLastAnswerIsNotUnderTheComposerOrTheBarAtTheLargestTextSize() {
        let app = launch(["-screen", "session", "-open", "c1", "-scenario", "tabBar", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        let answer = text(app, containing: "running it fifty times now")
        XCTAssertTrue(answer.waitForExistence(timeout: 30), "the last answer is drawn")
        let composer = app.descendants(matching: .any).matching(identifier: "chrome-composer").firstMatch
        let bar = app.descendants(matching: .any).matching(identifier: "tab-bar").firstMatch
        XCTAssertTrue(composer.waitForExistence(timeout: 15)); XCTAssertTrue(bar.waitForExistence(timeout: 15))
        func measure(_ when: String) {
            // Steady: the same edges twice, half a second apart (up to 10 s).
            var last = ""
            for _ in 0..<20 {
                let now = "\(Int(answer.frame.maxY)) \(Int(composer.frame.minY)) \(Int(composer.frame.maxY)) \(Int(bar.frame.minY))"
                if now == last { break }
                last = now; Thread.sleep(forTimeInterval: 0.5)
            }
            print("EDGES \(when): answer bottom \(answer.frame.maxY), composer top \(composer.frame.minY), composer bottom \(composer.frame.maxY), bar top \(bar.frame.minY), window \(app.windows.firstMatch.frame.maxY)")
            XCTAssertLessThanOrEqual(answer.frame.maxY, composer.frame.minY + 1, "the last answer is above the composer (\(when))")
            XCTAssertLessThanOrEqual(composer.frame.minY, bar.frame.minY, "the composer's top is above the bar's top (\(when))")
            XCTAssertLessThanOrEqual(composer.frame.maxY, bar.frame.minY + 1, "the composer ends at the bar (\(when))")
        }
        measure("opened")
        let w = app.windows.firstMatch
        w.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(forDuration: 0.05, thenDragTo: w.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2)))
        Thread.sleep(forTimeInterval: 1)
        measure("scrolled to the end")
    }

    func testATapOnTheBarSwitchesTheSessionInPlace() {
        let app = launch(["-screen", "session", "-open", "c2", "-scenario", "tabBar"])
        XCTAssertTrue(text(app, containing: "Done in 12 files").waitForExistence(timeout: 30), "session c2 is shown")
        XCTAssertEqual(barItems(app).count, 4)
        XCTAssertTrue(app.buttons["bar-item-c2"].isSelected, "the shown session is the selected item")
        app.buttons["bar-item-c1"].tap()
        XCTAssertTrue(text(app, containing: "running it fifty times now").waitForExistence(timeout: 15), "session c1 is shown")
        XCTAssertTrue(app.buttons["bar-item-c1"].isSelected)
        XCTAssertFalse(app.buttons["bar-item-c2"].isSelected)
        // Replaced, not stacked: one Back goes to the list, which still has the bar.
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(text(app, containing: "Rebuild the landing page header").waitForExistence(timeout: 15), "the list")
        XCTAssertEqual(barItems(app).count, 4)
    }

    func testALongPressOnASessionInTheListAddsItToTheBar() {
        let app = launch(["-screen", "sessions", "-scenario", "tabBar"])
        let row = text(app, containing: "Rebuild the landing page header")
        XCTAssertTrue(row.waitForExistence(timeout: 30))
        XCTAssertEqual(barItems(app).count, 4)
        row.press(forDuration: 1.2)
        let add = app.buttons["Add to bar"]
        XCTAssertTrue(add.waitForExistence(timeout: 10))
        add.tap()
        XCTAssertTrue(app.buttons["bar-item-c5"].waitForExistence(timeout: 10))
        XCTAssertEqual(barItems(app).count, 5)
    }

    func testALongPressOnAnItemOpensItsMenuAndRemovingTakesItOff() {
        let app = launch(["-screen", "session", "-open", "c2", "-scenario", "tabBar"])
        let item = app.buttons["bar-item-c3"]
        XCTAssertTrue(item.waitForExistence(timeout: 30))
        item.press(forDuration: 1.2)
        XCTAssertTrue(app.buttons["Change icon"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["Edit bar…"].exists)
        app.buttons["Remove from bar"].tap()
        XCTAssertFalse(app.buttons["bar-item-c3"].waitForExistence(timeout: 3))
        XCTAssertEqual(barItems(app).count, 3)
    }
}

/// MOSS Code draws an answer across the whole reading width, so an interactive block does too.
final class ReplyWidthCodeUITests: XCTestCase {
    func testACardSpansTheReadingWidth() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "session", "-scenario", "visualReply", "-scrollTo", "v2", "-stillMotion"]
        app.launch()
        let blocks = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Interface from the bot"))
        XCTAssertTrue(blocks.firstMatch.waitForExistence(timeout: 30))
        let window = app.windows.firstMatch.frame.width
        let widest = blocks.allElementsBoundByIndex.map { $0.frame.width }.max() ?? 0
        print("WIDTH code: window \(window), widest block \(widest)")
        XCTAssertGreaterThanOrEqual(widest, window - 32 - 2, "the full reading width (the 16 pt margins only)")
    }
}
