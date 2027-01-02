import XCTest

/// The sessions drawer keeps the covered transcript inaccessible and uses the native navigation bar and tab row.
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

    /// The line of a card that is no session's moves the page down: the bar's buttons stay in sight, under it.
    @MainActor
    func testTheLineOfACardOfNoChatLeavesTheBarInSight() {
        let app = launch(["-screen", "home", "-scenario", "looseCard"])
        defer { app.terminate() }
        let line = app.buttons["loose-card"].firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 30))
        for id in ["sidebar-open", "new-project"] {
            let button = app.buttons[id].firstMatch
            XCTAssertTrue(button.wait(for: \.isHittable, toEqual: true, timeout: 10), id)
            XCTAssertGreaterThanOrEqual(button.frame.minY, line.frame.maxY - 1, id)
        }
    }

    @MainActor
    func testNewSessionKeepsBothActionsInTheNavigationBar() {
        for dark in [false, true] {
            for size in [nil, AuditRunner.largest] {
                let letters = size.map { ["-UIPreferredContentSizeCategoryName", $0] } ?? []
                let app = launch(["-screen", "newSession"] + letters + (dark ? ["-dark"] : []))
                defer { app.terminate() }
                let start = app.buttons["Start"].firstMatch, cancel = app.buttons["Cancel"].firstMatch
                XCTAssertTrue(start.wait(for: \.isHittable, toEqual: true, timeout: 30))
                AuditRunner.settle(app, name: "newSession", size: size)
                let tag = "text-com.waifucave.moss.code.ios-newSession-\(size == nil ? "default" : "largest")-\(dark ? "dark" : "light")"
                AuditRunner.printScreen(tag, header: nil)
                let bar = app.navigationBars["New session"].firstMatch
                XCTAssertTrue(bar.exists)
                for button in [start, cancel] {
                    XCTAssertTrue(button.isHittable)
                    XCTAssertTrue(bar.frame.contains(CGPoint(x: button.frame.midX, y: button.frame.midY)))
                }
                XCTAssertLessThan(cancel.frame.maxX, start.frame.minX)
            }
        }
    }
    private func row(_ app: XCUIApplication, _ title: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'list-row' AND label BEGINSWITH %@", title)).firstMatch
    }

    /// A finger that swipes presses nothing: the sessions come in over the card it began on, and the card's details stay closed. A press still opens them.
    func testASwipeThatBeginsOnACardDoesNotPressIt() {
        let app = launch(["-screen", "session", "-open", "c2"])
        let details = app.descendants(matching: .any)["details"].firstMatch
        XCTAssertTrue(details.waitForExistence(timeout: 30))
        XCTAssertEqual(details.value as? String, "Closed")
        let from = details.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 130, dy: 0)))
        let session = row(app, "Move the settings page")
        XCTAssertTrue(session.waitForExistence(timeout: 10))
        session.tap()
        XCTAssertTrue(details.waitForExistence(timeout: 10))
        XCTAssertEqual(details.value as? String, "Closed", "the swipe pressed the card too")
        details.tap()
        let opened = expectation(for: NSPredicate(format: "value == 'Open'"), evaluatedWith: details)
        XCTAssertEqual(XCTWaiter.wait(for: [opened], timeout: 10), .completed)
    }

    func testRenamePinArchiveAndRestore() {
        let app = launch(["-screen", "session", "-scenario", "codeLayout", "-open", "c1"])
        let more = app.buttons["session-more"]
        func choose(_ label: String) {
            XCTAssertTrue(more.waitForExistence(timeout: 20))
            more.tap()
            let action = app.buttons[label].firstMatch
            XCTAssertTrue(action.waitForExistence(timeout: 10))
            action.tap()
        }
        choose("Rename")
        let alert = app.alerts["Rename session"]
        let field = alert.textFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        field.tap()
        field.typeText("Weekend work")
        let name = field.value as? String ?? "Weekend work"
        XCTAssertTrue(name.contains("Weekend work"))
        alert.buttons["Save"].tap()
        let title = app.descendants(matching: .any).matching(
            NSPredicate(format: "identifier == 'session-title' AND label == %@", name)
        ).firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 10))
        choose("Pin")
        app.buttons["sidebar-open"].tap()
        XCTAssertTrue(app.staticTexts["Pinned"].waitForExistence(timeout: 10))
        row(app, name).tap()
        choose("Unpin")
        choose("Archive")
        XCTAssertTrue(app.buttons["sessions-more"].waitForExistence(timeout: 10))
        XCTAssertFalse(row(app, name).exists)
        app.buttons["sessions-more"].tap()
        app.buttons["View"].firstMatch.tap()
        app.buttons["Archived"].firstMatch.tap()
        let old = row(app, name)
        XCTAssertTrue(old.waitForExistence(timeout: 10))
        XCTAssertTrue(old.label.contains("Restore"))
        old.tap()
        XCTAssertTrue(app.navigationBars["Sessions"].waitForExistence(timeout: 10))
        XCTAssertTrue(row(app, name).waitForExistence(timeout: 10))
    }

    @MainActor
    func testThePanelHasTheSystemBarAndHostMenu() {
        let app = launch(["-screen", "sessions", "-scenario", "threeHosts"])
        XCTAssertTrue(row(app, "Fix the flaky pairing test").waitForExistence(timeout: 30))
        // UIKit may retain the scroll container to preserve the reading position.
        // Its text and actions must be inaccessible beneath the modal panel.
        let transcript = app.scrollViews["conversation-transcript"].firstMatch
        XCTAssertFalse(transcript.exists && transcript.isHittable)
        XCTAssertFalse(transcript.descendants(matching: .staticText).matching(NSPredicate(format: "label != ''")).firstMatch.exists)
        XCTAssertFalse(transcript.descendants(matching: .button).firstMatch.exists)
        let plus = app.buttons["New session in moss"]
        XCTAssertTrue(plus.isHittable)
        XCTAssertTrue(app.navigationBars["Sessions"].exists)
        XCTAssertTrue(app.buttons["sessions-back"].isHittable)
        XCTAssertTrue(app.buttons["All"].isSelected)
        let tabs = app.descendants(matching: .any).matching(identifier: "sidebar").firstMatch.otherElements["phone-tabs"]
        XCTAssertTrue(tabs.isHittable)
        XCTAssertGreaterThan(tabs.frame.minY, app.windows.firstMatch.frame.height * 0.7)
        // With three environments the native menu scrolls. Its last actions
        // can exist in the accessibility tree before they are on screen.
        let settings = app.buttons["Settings"].firstMatch
        func openHostMenu() {
            let more = app.buttons["sessions-more"]
            XCTAssertTrue(more.wait(for: \.isHittable, toEqual: true, timeout: 10))
            more.tap()
            XCTAssertTrue(settings.waitForExistence(timeout: 10))
            if !settings.isHittable {
                // Keep both ends inside the menu, starting in the gap above
                // the ordering toggle. An unbounded swipe can dismiss it.
                let start = app.buttons["Newest first"].firstMatch
                    .coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0))
                start.press(forDuration: 0.01, thenDragTo: start.withOffset(CGVector(dx: 0, dy: -240)),
                            withVelocity: .fast, thenHoldForDuration: 0.1)
            }
            XCTAssertTrue(settings.wait(for: \.isHittable, toEqual: true, timeout: 10))
        }

        openHostMenu()
        for name in ["Studio", "Workstation", "Laptop"] {
            XCTAssertTrue(app.buttons[name].firstMatch.exists, "Missing environment " + name)
        }
        // Another host: its sessions, and the panel closes.
        app.buttons["Workstation"].firstMatch.tap()
        XCTAssertTrue(plus.waitForNonExistence(timeout: 10), "the panel closed")
        XCTAssertFalse(row(app, "Fix the flaky pairing test").exists)

        let sidebar = app.buttons["sidebar-open"].firstMatch
        XCTAssertTrue(sidebar.wait(for: \.isHittable, toEqual: true, timeout: 10))
        sidebar.tap()
        openHostMenu()
        settings.tap()
        XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 10))
    }

    /// The rows of the menu that `path` opens, with three environments and every place there is: all in sight as it opens, each once.
    @MainActor
    private func menuHolds(_ rows: [String], at path: [String] = [], file: StaticString = #filePath, line: UInt = #line) throws {
        let app = launch(["-screen", "sessions", "-scenario", "threeHosts", "-everyPlace"])
        XCTAssertTrue(row(app, "Fix the flaky pairing test").waitForExistence(timeout: 30))
        app.buttons["sessions-more"].tap()
        for step in path {
            let way = app.buttons[step].firstMatch
            XCTAssertTrue(way.wait(for: \.isHittable, toEqual: true, timeout: 20), step, file: file, line: line)
            way.tap()
        }
        // It scrolls when it is too long, and its last row then isn't there.
        let last = app.buttons[rows.last!].firstMatch
        XCTAssertTrue(last.wait(for: \.isHittable, toEqual: true, timeout: 20), "\(rows.last!) is out of sight", file: file, line: line)
        let place = last.frame
        AuditRunner.printScreen("code-list-menu-\(path.last ?? "whole")", header: nil)
        // Its rows stand under each other, all as wide; what lies behind the menu doesn't.
        let said = AuditRunner.descendants(try app.snapshot()).filter { $0.elementType == .button && abs($0.frame.minX - place.minX) < 1 && abs($0.frame.width - place.width) < 1 }
        for name in rows { XCTAssertEqual(Set(said.filter { $0.label == name }.map(\.frame.minY)).count, 1, name, file: file, line: line) }
    }
    @MainActor
    func testTheListMenuShowsAllItHoldsAtOnce() throws {
        try menuHolds(["New session", "New project", "Search", "Needs you (1)", "Studio", "Workstation", "Laptop", "View", "More", "Settings"])
    }
    /// After a session was open the way back stands in it too, beside Search in one row: Settings stays in sight.
    @MainActor
    func testTheListMenuHoldsTheWayBackToo() {
        let app = launch(["-screen", "sessions", "-scenario", "threeHosts", "-everyPlace"])
        let session = row(app, "Fix the flaky pairing test")
        XCTAssertTrue(session.wait(for: \.isHittable, toEqual: true, timeout: 30))
        session.tap()
        let list = app.buttons["sidebar-open"].firstMatch
        XCTAssertTrue(list.wait(for: \.isHittable, toEqual: true, timeout: 20))
        list.tap()
        let more = app.buttons["sessions-more"].firstMatch
        XCTAssertTrue(more.wait(for: \.isHittable, toEqual: true, timeout: 20))
        more.tap()
        for name in ["Back", "Search", "New session", "Settings"] {
            let entry = app.buttons.matching(NSPredicate(format: "label == %@", name)).allElementsBoundByIndex
            XCTAssertTrue(entry.contains { $0.isHittable }, "\(name) is out of sight")
        }
        AuditRunner.printScreen("code-list-menu-back", header: nil)
    }
    @MainActor
    func testTheListMenusViewHoldsTheOrders() throws {
        try menuHolds(["Priority", "By folder", "By time", "By label", "Newest first", "Archived", "Session tabs"], at: ["View"])
    }
    @MainActor
    func testTheListMenusMoreHoldsThePlaces() throws {
        try menuHolds(["Library", "Projects", "Routines", "Plugins", "Instructions and memory", "Earlier conversations", "From other agents", "Actions", "Account"], at: ["More"])
    }
    @MainActor
    func testTheListMenusAccountHoldsTheRest() throws {
        try menuHolds(["Usage", "Add environment", "Settings as JSON", "Help", "Feedback", "Phone apps"], at: ["More", "Account"])
    }

    /// The Library opens from this list too, and a swipe goes on from an open photo to the next one there.
    @MainActor
    func testTheLibrarysPhotosAreSwipedThrough() {
        let app = launch(["-screen", "sessions", "-scenario", "keptFiles", "-libraryPhotos"])
        let library = app.buttons["open-library"].firstMatch
        XCTAssertTrue(library.wait(for: \.isHittable, toEqual: true, timeout: 30))
        library.tap()
        let first = app.buttons["library-Photo 1.jpg"].firstMatch
        XCTAssertTrue(first.wait(for: \.isHittable, toEqual: true, timeout: 30))
        first.tap()
        func whole(_ name: String) -> XCUIElement { app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", name)).firstMatch }
        XCTAssertTrue(whole("Picture: Photo 1.jpg").waitForExistence(timeout: 10))
        for name in ["Picture: Photo 2.jpg", "Film: Film 3.mp4", "Picture: Photo 4.jpg"] {
            app.swipeLeft(velocity: .fast)
            XCTAssertTrue(whole(name).wait(for: \.isHittable, toEqual: true, timeout: 10), name)
        }
        app.swipeRight(velocity: .fast)
        XCTAssertTrue(whole("Film: Film 3.mp4").wait(for: \.isHittable, toEqual: true, timeout: 10))
        let close = app.buttons["zoom-close"].firstMatch
        close.tap()
        XCTAssertTrue(close.waitForNonExistence(timeout: 10))
        XCTAssertTrue(first.isHittable, "back in the Library")
    }

    func testPanelSearchFiltersProjectsFromTheMenu() {
        let app = launch(["-screen", "sessions", "-scenario", "threeHosts"])
        let more = app.buttons["sessions-more"]
        XCTAssertTrue(more.waitForExistence(timeout: 30))
        more.tap()
        app.buttons["Search"].tap()
        let search = app.searchFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 10))
        XCTAssertGreaterThan(search.frame.width, app.windows.firstMatch.frame.width * 0.5)
        // It is there from the start of its way up.
        let half = app.windows.firstMatch.frame.height * 0.4, up = NSPredicate { _, _ in search.frame.midY < half }
        XCTAssertEqual(XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: up, object: nil)], timeout: 10), .completed, "\(search.frame) in the upper part")
        search.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10))
        search.typeText("flaky")
        XCTAssertTrue(row(app, "Fix the flaky pairing test").waitForExistence(timeout: 10))
    }

    func testMenuOpensSettings() {
        let app = launch(["-screen", "sessions"])
        let more = app.buttons["sessions-more"]
        XCTAssertTrue(more.waitForExistence(timeout: 30))
        more.tap()
        let profile = app.buttons["Settings"].firstMatch
        XCTAssertTrue(profile.waitForExistence(timeout: 30))
        profile.tap()
        XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 10))
    }

    func testEnvironmentFilterAndProjectDraft() {
        let app = launch(["-screen", "sessions", "-scenario", "codeLayout"])
        let notebook = app.buttons["Notebook"]
        XCTAssertTrue(notebook.waitForExistence(timeout: 30))
        notebook.tap()
        XCTAssertTrue(notebook.isSelected)
        XCTAssertFalse(row(app, "Read the failing CI log").exists)
        app.buttons["New session in website"].tap()
        XCTAssertTrue(app.buttons["Folder, home/Studio/website"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["Notebook"].exists)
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
