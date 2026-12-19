import XCTest

/// MOSS Code's sessions panel on the system's own parts: the navigation bar (the bell while something waits, plus), search at
/// the bottom, the hosts and the profile at its bottom edge; no row has a left-to-right swipe.
final class FirstScreenCodeUITests: XCTestCase {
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
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = args + ["-stillMotion"]
        app.launch()
        running = app
        return app
    }
    private func row(_ app: XCUIApplication, _ title: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'list-row' AND label BEGINSWITH %@", title)).firstMatch
    }

    func testThePanelHasTheSystemBarAndTheHostsAtItsBottom() {
        let app = launch(["-screen", "sessions", "-scenario", "threeHosts"])
        XCTAssertTrue(row(app, "Fix the flaky pairing test").waitForExistence(timeout: 30))
        // UIKit may retain the scroll container to preserve the reading position.
        // Its text and actions must be inaccessible beneath the modal panel.
        let transcript = app.scrollViews["conversation-transcript"].firstMatch
        XCTAssertFalse(transcript.exists && transcript.isHittable)
        XCTAssertFalse(transcript.descendants(matching: .staticText).matching(NSPredicate(format: "label != ''")).firstMatch.exists)
        XCTAssertFalse(transcript.descendants(matching: .button).firstMatch.exists)
        let plus = app.buttons["new"]
        XCTAssertTrue(plus.isHittable); XCTAssertEqual(plus.label, "New session")
        XCTAssertTrue(app.navigationBars.firstMatch.exists)
        let settings = app.buttons["rail-settings"]
        XCTAssertTrue(settings.exists && settings.isHittable, "the profile at the panel's bottom edge")
        let hosts = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'rail-host-'"))
        XCTAssertEqual(hosts.count, 3)
        XCTAssertGreaterThan(settings.frame.minY, app.windows.firstMatch.frame.height * 0.6)
        // Another host: its sessions, and the panel closes.
        app.buttons["rail-host-workstation"].tap()
        XCTAssertTrue(settings.waitForNonExistence(timeout: 10), "the panel closed")
        XCTAssertFalse(row(app, "Fix the flaky pairing test").exists)
    }

    func testPanelSearchIsAFieldAboveTheHomeIndicator() {
        let app = launch(["-screen", "sessions", "-scenario", "threeHosts"])
        let search = app.searchFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 30))
        let profile = app.buttons["rail-settings"]
        XCTAssertFalse(search.frame.intersects(profile.frame))
        XCTAssertEqual(profile.frame.midY, search.frame.midY, accuracy: 1)
        XCTAssertLessThan(app.buttons["rail-host-workstation"].frame.maxY, profile.frame.minY)
        XCTAssertGreaterThan(search.frame.width, app.windows.firstMatch.frame.width * 0.5)
        XCTAssertGreaterThan(search.frame.midY, app.windows.firstMatch.frame.height * 0.7)
        search.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10))
        search.typeText("flaky")
        XCTAssertTrue(row(app, "Fix the flaky pairing test").waitForExistence(timeout: 10))
    }

    func testProfileOpensSettings() {
        let app = launch(["-screen", "sessions"])
        let profile = app.buttons["rail-settings"]
        XCTAssertTrue(profile.waitForExistence(timeout: 30))
        profile.tap()
        XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 10))
    }

    func testASessionRowHasNoLeftToRightSwipe() {
        let app = launch(["-screen", "sessions", "-scenario", "tabBar"])
        let r = row(app, "Fix the flaky pairing test")
        XCTAssertTrue(r.waitForExistence(timeout: 30))
        r.swipeRight()
        sleep(1)
        XCTAssertFalse(app.buttons["Pin"].exists || app.buttons["Unpin"].exists, "no row action from the left")
    }
}
