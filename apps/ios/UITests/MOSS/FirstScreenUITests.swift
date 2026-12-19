import XCTest

/// MOSS's first screen on the system's own parts: the navigation bar (the rail's button, the bell while something waits, plus;
/// no search on top), search at the bottom, the host rail revealed behind the page (a mark per host, the profile at its bottom),
/// and Pin on a row's right-to-left swipe (left to right opens the rail).
final class FirstScreenUITests: XCTestCase {
    private var running: XCUIApplication?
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
    private func launch(_ args: [String]) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = args + ["-stillMotion"]
        app.launch()
        running = app
        return app
    }
    private func row(_ app: XCUIApplication, _ name: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'list-row' AND label BEGINSWITH %@", name + ".")).firstMatch
    }
    private func hosts(_ app: XCUIApplication) -> XCUIElementQuery {
        app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'rail-host-'"))
    }

    func testTheBarHasTheRailButtonAndPlusAndSearchIsAtTheBottom() {
        let app = launch(["-screen", "home"])
        let bar = app.navigationBars.firstMatch
        XCTAssertTrue(bar.waitForExistence(timeout: 30), "the system's navigation bar")
        let drawer = app.buttons["drawer-open"], plus = app.buttons["new"]
        XCTAssertTrue(drawer.waitForExistence(timeout: 10))
        XCTAssertTrue(drawer.isHittable); XCTAssertTrue(plus.isHittable)
        XCTAssertEqual(drawer.label, "Open the side panel"); XCTAssertEqual(plus.label, "New bot")
        if app.buttons["bell"].exists { XCTAssertTrue(app.buttons["bell"].label.contains("need"), "the bell says what waits") }
        XCTAssertFalse(bar.buttons["Search"].exists, "no search on top")
        // Search at the bottom: the system's own, and the list filters.
        let window = app.windows.firstMatch.frame
        let search = app.searchFields.firstMatch
        XCTAssertGreaterThan(search.frame.width, window.width * 0.7)
        XCTAssertTrue(search.exists, "search is at the bottom")
        print("IW search at \(search.frame) in \(window)")
        XCTAssertGreaterThan(search.frame.midY, window.height * 0.7, "search sits at the bottom")
        search.tap()
        let field = app.searchFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        field.typeText("Ember")
        XCTAssertTrue(row(app, "Ember").waitForExistence(timeout: 10), "the match is listed")
        XCTAssertFalse(row(app, "Alpha").exists, "the others are filtered out")
        XCTAssertTrue(app.keyboards.firstMatch.exists)
        print("IW search field with the keyboard at \(field.frame)")
    }

    func testTheRailShowsEachHostAndTheProfileAndSwitches() {
        let app = launch(["-screen", "home", "-scenario", "threeHosts"])
        XCTAssertTrue(row(app, "Ember").waitForExistence(timeout: 30))
        app.buttons["drawer-open"].tap()
        let settings = app.buttons["rail-settings"]
        XCTAssertTrue(settings.waitForExistence(timeout: 10), "the rail opens")
        XCTAssertEqual(hosts(app).count, 3, "one mark per host")
        for h in hosts(app).allElementsBoundByIndex {
            XCTAssertTrue(h.isHittable, "\(h.label) can be tapped")
            XCTAssertLessThan(h.frame.maxY, settings.frame.minY, "the hosts are above the profile")
        }
        XCTAssertTrue(app.buttons["rail-host-workstation"].label.hasPrefix("Switch to Workstation"))
        XCTAssertGreaterThan(settings.frame.minY, app.windows.firstMatch.frame.height * 0.7, "the profile is at the bottom")
        // Another host: the list shows its bots, and the rail closes.
        app.buttons["rail-host-workstation"].tap()
        XCTAssertTrue(row(app, "Rowan").waitForExistence(timeout: 15), "the other host's bots")
        XCTAssertTrue(settings.waitForNonExistence(timeout: 10), "the rail closed")
        XCTAssertFalse(row(app, "Ember").exists, "hosts are not merged")
        // The profile opens Settings.
        app.buttons["drawer-open"].tap()
        XCTAssertTrue(settings.waitForExistence(timeout: 10))
        settings.tap()
        XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 10), "the profile opens Settings")
    }

    func testRailMatchesThePageBarsBelowTheStatusBar() throws {
        let app = launch(["-screen", "home"])
        let drawer = app.buttons["drawer-open"]
        XCTAssertTrue(drawer.waitForExistence(timeout: 30))
        let top = drawer.frame
        let search = app.searchFields.firstMatch.frame
        let statusBottom = app.navigationBars.firstMatch.frame.minY
        drawer.tap()
        let host = hosts(app).firstMatch
        XCTAssertTrue(host.waitForExistence(timeout: 10))
        XCTAssertGreaterThanOrEqual(host.frame.minY, statusBottom)
        XCTAssertEqual(host.frame.midY, top.midY, accuracy: 1)
        XCTAssertEqual(app.buttons["rail-settings"].frame.midY, search.midY, accuracy: 1)
    }

    func testWithOneHostTheRailShowsOne() {
        let app = launch(["-screen", "home"])
        XCTAssertTrue(app.buttons["drawer-open"].waitForExistence(timeout: 30))
        app.buttons["drawer-open"].tap()
        XCTAssertTrue(app.buttons["rail-settings"].waitForExistence(timeout: 10))
        XCTAssertEqual(hosts(app).count, 1)
    }

    func testPinIsARightToLeftSwipeAndLeftToRightOpensTheRail() {
        let app = launch(["-screen", "home"])
        let ember = row(app, "Ember")
        XCTAssertTrue(ember.waitForExistence(timeout: 30))
        ember.swipeLeft()
        let pin = app.buttons["Pin"]
        XCTAssertTrue(pin.waitForExistence(timeout: 10), "a right-to-left swipe shows Pin")
        pin.tap()
        XCTAssertFalse(ember.waitForExistence(timeout: 3), "pinned: it left the rows for the faces at the top")
        // Left to right from the screen's edge over a row: the rail opens, no row action shows.
        let alpha = row(app, "Alpha")
        XCTAssertTrue(alpha.waitForExistence(timeout: 10))
        let w = app.windows.firstMatch
        let y = alpha.frame.midY / w.frame.height
        w.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: y)).press(forDuration: 0.05, thenDragTo: w.coordinate(withNormalizedOffset: CGVector(dx: 0.6, dy: y)))
        XCTAssertTrue(app.buttons["rail-settings"].waitForExistence(timeout: 10), "the rail opens")
        XCTAssertFalse(app.buttons["Pin"].exists || app.buttons["Unpin"].exists, "no row action")
    }
}
