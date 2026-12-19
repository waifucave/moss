import XCTest

/// MOSS Code's tab bar, on the fake, headless in a simulator: the system's own tab bar with at most four session tabs and the
/// search tab; a tap switches the session in place; the bar's actions are on a session's row in the sidebar (a system tab has
/// no menu of its own).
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
    /// The system tab bar's buttons: the session tabs and Search.
    private func tabs(_ app: XCUIApplication) -> XCUIElementQuery { app.tabBars.firstMatch.buttons }
    private func tab(_ app: XCUIApplication, _ title: String) -> XCUIElement {
        app.tabBars.firstMatch.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", title)).firstMatch
    }
    private func text(_ app: XCUIApplication, containing words: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS[c] %@", words)).firstMatch
    }
    private func row(_ app: XCUIApplication, _ title: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'list-row' AND label BEGINSWITH %@", title)).firstMatch
    }

    /// At the largest accessibility text size the last answer ends above the composer and the composer above the bar, where the
    /// conversation opens and after it is scrolled to its end. The measured edges are printed (`EDGES ...`).
    func testTheLastAnswerIsNotUnderTheComposerOrTheBarAtTheLargestTextSize() {
        let app = launch(["-screen", "session", "-open", "c1", "-scenario", "tabBar", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        let answer = text(app, containing: "running it fifty times now")
        XCTAssertTrue(answer.waitForExistence(timeout: 30), "the last answer is drawn")
        let composer = app.descendants(matching: .any).matching(identifier: "chrome-composer").firstMatch
        let bar = app.tabBars.firstMatch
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
            XCTAssertLessThanOrEqual(composer.frame.maxY, bar.frame.minY + 1, "the composer ends above the bar (\(when))")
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
        XCTAssertEqual(tabs(app).count, 5, "four sessions and Search")
        XCTAssertTrue(tab(app, "Move the settings page").isSelected, "the shown session is the selected tab")
        tab(app, "Fix the flaky pairing test").tap()
        XCTAssertTrue(text(app, containing: "running it fifty times now").waitForExistence(timeout: 15), "session c1 is shown")
        XCTAssertTrue(tab(app, "Fix the flaky pairing test").isSelected)
        XCTAssertFalse(tab(app, "Move the settings page").isSelected)
        // Replaced, not stacked: no Back; the sessions list is the sidebar, and the bar is still there.
        XCTAssertFalse(app.navigationBars.buttons["Back"].exists)
        app.buttons["sidebar-open"].firstMatch.tap()
        XCTAssertTrue(row(app, "Rebuild the landing page header").waitForExistence(timeout: 15), "the list")
        XCTAssertEqual(tabs(app).count, 5)
    }

    func testASessionOffTheBarOpensInTheSearchTab() {
        let app = launch(["-screen", "session", "-open", "c5", "-scenario", "tabBar"])
        XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 30))
        XCTAssertTrue(tab(app, "Search").waitForExistence(timeout: 15))
        XCTAssertTrue(tab(app, "Search").isSelected, "a session not on the bar is shown in the search tab")
    }

    /// The row that holds the cap: a stored bar of seven draws four session tabs (and Search).
    func testTheBarNeverHoldsMoreThanFourSessions() {
        let app = launch(["-screen", "session", "-open", "c1", "-scenario", "tabBarMany"])
        XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 30))
        sleep(2)
        XCTAssertEqual(tabs(app).count, 5, "four session tabs and Search, never more")
    }

    func testTheBarsActionsAreOnASessionsRowInTheSidebar() {
        let app = launch(["-screen", "sessions", "-scenario", "tabBar"])
        let off = row(app, "Rebuild the landing page header")
        XCTAssertTrue(off.waitForExistence(timeout: 30))
        // The bar is full: a fifth is refused with a plain line.
        off.press(forDuration: 1.2)
        XCTAssertTrue(text(app, containing: "The bar holds 4 sessions").waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["Add to bar"].exists)
        let on = row(app, "Read the failing CI log")
        XCTAssertTrue(on.waitForExistence(timeout: 10))
        // A tap on the dimmed ground under the menu closes it (the status bar's strip doesn't).
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.92)).tap()
        XCTAssertTrue(text(app, containing: "The bar holds 4 sessions").waitForNonExistence(timeout: 10), "the menu closed")
        // A session on the bar: its menu holds the bar's actions; removing takes it off.
        on.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(forDuration: 1.2)
        XCTAssertTrue(app.buttons["Change icon"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["Edit bar…"].exists)
        print("IW BAR before remove: \(tabs(app).allElementsBoundByIndex.map(\.label))")
        app.buttons["Remove from bar"].tap()
        XCTAssertFalse(tab(app, "Read the failing CI log").waitForExistence(timeout: 3))
        XCTAssertEqual(tabs(app).count, 4)
        // Room again: the other one is added.
        off.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(forDuration: 1.2)
        let add = app.buttons["Add to bar"]
        XCTAssertTrue(add.waitForExistence(timeout: 10))
        add.tap()
        // Five tabs again (the bar's four and Search), the added session among them; what the bar holds is printed.
        let five = NSPredicate { _, _ in self.tabs(app).count == 5 }
        _ = XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: five, object: nil)], timeout: 10)
        print("IW BAR after add: \(tabs(app).allElementsBoundByIndex.map(\.label))")
        XCTAssertEqual(tabs(app).count, 5)
        XCTAssertTrue(tab(app, "Rebuild the landing page header").exists)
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
