import XCTest

/// The shared icon row, session navigation and readable edges.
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
    private func tab(_ app: XCUIApplication, _ name: String) -> XCUIElement {
        app.otherElements["phone-tabs"].buttons[name.capitalized]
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
        let bar = app.otherElements["phone-tabs"]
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

    func testHomeOpensEmptyAndKeepsItsDraftAcrossTabs() {
        let app = launch(["-screen", "home"])
        XCTAssertTrue(tab(app, "home").waitForExistence(timeout: 30))
        XCTAssertTrue(tab(app, "home").isSelected)
        XCTAssertEqual(app.tabBars.count, 0, "The custom row is the only destination bar")
        XCTAssertFalse(app.scrollViews["conversation-transcript"].exists)
        let field = app.textViews.firstMatch.exists ? app.textViews.firstMatch : app.textFields.firstMatch
        field.tap()
        field.typeText("Review the build")
        XCTAssertTrue(tab(app, "home").waitForNonExistence(timeout: 10))
        app.staticTexts["What shall we work on?"].tap()
        XCTAssertTrue(tab(app, "canvas").waitForExistence(timeout: 10))
        tab(app, "canvas").tap()
        XCTAssertTrue(app.buttons["Fit all"].waitForExistence(timeout: 10))
        tab(app, "home").tap()
        XCTAssertEqual(field.value as? String, "Review the build")
        app.buttons["Start and send"].tap()
        XCTAssertTrue(app.scrollViews["conversation-transcript"].waitForExistence(timeout: 15))
        XCTAssertTrue(text(app, containing: "Review the build").waitForExistence(timeout: 10))
    }

    func testCanvasAndEnvironmentRowsOpenSessions() {
        let app = launch(["-screen", "canvas", "-scenario", "tabBar"])
        let block = app.buttons["block-c1"]
        XCTAssertTrue(block.waitForExistence(timeout: 30))
        app.buttons["Fit all"].tap()
        block.tap()
        XCTAssertTrue(text(app, containing: "running it fifty times now").waitForExistence(timeout: 15))
        tab(app, "environments").tap()
        let row = app.buttons["environment-c2"]
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        XCTAssertTrue(text(app, containing: "Done in 12 files").waitForExistence(timeout: 15))
        XCTAssertTrue(tab(app, "home").isSelected)
    }

    func testManySessionsStillShowThreeDestinations() {
        let app = launch(["-screen", "session", "-open", "c1", "-scenario", "tabBarMany"])
        XCTAssertTrue(tab(app, "home").waitForExistence(timeout: 30))
        for id in ["home", "canvas", "environments"] { XCTAssertTrue(tab(app, id).isHittable) }
        XCTAssertFalse(app.tabBars.firstMatch.exists)
    }

    func testARefusedDesignStaysOpenAndSaysWhy() {
        let app = launch(["-screen", "settings", "-shardRefused"])
        let entry = app.buttons["settings-shard"]
        XCTAssertTrue(entry.waitForExistence(timeout: 30))
        entry.tap()
        let shuffle = app.buttons["shard-shuffle"]
        XCTAssertTrue(shuffle.waitForExistence(timeout: 10))
        shuffle.tap()
        app.buttons["shard-save"].tap()
        XCTAssertTrue(app.staticTexts["That design is unavailable."].waitForExistence(timeout: 10))
        XCTAssertTrue(shuffle.exists)
    }

    func testSaveReopenAndCancelShard() {
        let app = launch(["-screen", "settings"])
        let entry = app.buttons["settings-shard"]
        XCTAssertTrue(entry.waitForExistence(timeout: 30))
        entry.tap()
        let shuffle = app.buttons["shard-shuffle"]
        XCTAssertTrue(shuffle.waitForExistence(timeout: 10))
        shuffle.tap()
        app.buttons["Restore design 1"].tap()
        let egg = app.buttons["shard-shape-egg"]
        egg.tap()
        app.segmentedControls["shard-pieces"].buttons["4"].tap()
        let mint = app.buttons["shard-seam-mint"]
        if !mint.exists || !mint.isHittable { app.swipeUp() }
        mint.tap()
        app.buttons["shard-save"].tap()
        XCTAssertTrue(entry.waitForExistence(timeout: 10))
        entry.tap()
        XCTAssertTrue(egg.waitForExistence(timeout: 10))
        XCTAssertTrue(egg.isSelected)
        XCTAssertTrue(app.segmentedControls["shard-pieces"].buttons["4"].isSelected)
        if !mint.exists { app.swipeUp() }
        XCTAssertTrue(mint.isSelected)
        if !shuffle.isHittable { app.swipeDown() }
        shuffle.tap()
        app.buttons["Cancel"].tap()
        entry.tap()
        XCTAssertTrue(egg.waitForExistence(timeout: 10))
        XCTAssertTrue(egg.isSelected)
    }

    func testSettingsShowsTheSharedShard() {
        let app = launch(["-screen", "settings"])
        let shard = app.buttons["settings-shard"]
        XCTAssertTrue(shard.waitForExistence(timeout: 30))
        shard.tap()
        XCTAssertTrue(app.navigationBars["Shard"].waitForExistence(timeout: 10))
        app.swipeUp()
        for title in ["Conversation header", "Session list", "Home", "Tab row", "Canvas"] {
            XCTAssertTrue(app.staticTexts[title].firstMatch.waitForExistence(timeout: 5))
        }
    }
}

/// MOSS Code draws an answer across the whole reading width, so an interactive block does too.
final class ReplyWidthCodeUITests: XCTestCase {
    func testACardSpansTheReadingWidth() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "session", "-scenario", "visualReply", "-scrollTo", "v2", "-stillMotion"]
        app.launch()
        let blocks = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Interactive reply"))
        XCTAssertTrue(blocks.firstMatch.waitForExistence(timeout: 30))
        let window = app.windows.firstMatch.frame.width
        let widest = blocks.allElementsBoundByIndex.map { $0.frame.width }.max() ?? 0
        print("WIDTH code: window \(window), widest block \(widest)")
        XCTAssertGreaterThanOrEqual(widest, window - 32 - 2, "the full reading width (the 16 pt margins only)")
    }
}
