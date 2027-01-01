import XCTest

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

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    func testOpeningAndSwitchingTranscriptsAndPinning() {
        let app = launch(["-screen", "home"])
        let title = element(app, "bot-top-name")
        XCTAssertTrue(title.waitForExistence(timeout: 30))
        XCTAssertEqual(title.label, "Luna")
        app.buttons["drawer-open"].tap()
        let alpha = app.buttons["rail-bot-alpha"]
        XCTAssertTrue(alpha.waitForExistence(timeout: 10))
        XCTAssertTrue(String(describing: alpha.value).contains("Needs you"))
        alpha.press(forDuration: 1)
        let pin = element(app, "rail-pin-alpha")
        XCTAssertTrue(pin.waitForExistence(timeout: 10))
        XCTAssertEqual(pin.label, "Pin")
        let ready = NSPredicate { _, _ in pin.exists && pin.isHittable }
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: ready, object: pin)], timeout: 10), .completed)
        pin.tap()
        XCTAssertTrue(pin.waitForNonExistence(timeout: 10))
        let pinned = NSPredicate { _, _ in alpha.exists && alpha.isHittable && (alpha.value as? String)?.contains(", pinned") == true }
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: pinned, object: alpha)], timeout: 10), .completed)
        alpha.tap()
        XCTAssertTrue(alpha.waitForNonExistence(timeout: 10))
        XCTAssertEqual(title.label, "Alpha")
        app.buttons["drawer-open"].tap()
        alpha.press(forDuration: 1)
        XCTAssertTrue(pin.waitForExistence(timeout: 10))
        XCTAssertEqual(pin.label, "Unpin")
    }

    func testRailOpensAnotherBotsSettingsWithoutSwitchingTheTranscript() {
        let app = launch(["-screen", "home", "-rail"])
        let alpha = app.buttons["rail-bot-alpha"]
        XCTAssertTrue(alpha.waitForExistence(timeout: 30))
        alpha.press(forDuration: 0.8)
        app.buttons["Bot settings"].firstMatch.tap()
        // (Its look is a page of its own since 2026-12-24, opened by the name over the chat.)
        XCTAssertTrue(app.segmentedControls.buttons["Instructions"].firstMatch.waitForExistence(timeout: 10))
        XCTAssertTrue(app.navigationBars["Alpha"].exists)
        app.buttons["Done"].firstMatch.tap()
        XCTAssertTrue(element(app, "bot-top-name").waitForExistence(timeout: 10))
        XCTAssertEqual(element(app, "bot-top-name").label, "Luna")
    }

    func testRailOpensAnotherBotsLookFirst() {
        let app = launch(["-screen", "home", "-rail"])
        let alpha = app.buttons["rail-bot-alpha"]
        XCTAssertTrue(alpha.waitForExistence(timeout: 30))
        alpha.press(forDuration: 0.8)
        let look = app.buttons["Customize"].firstMatch, settings = app.buttons["Bot settings"].firstMatch
        XCTAssertTrue(look.waitForExistence(timeout: 10))
        XCTAssertLessThan(look.frame.midY, settings.frame.midY)
        look.tap()
        XCTAssertTrue(app.navigationBars["Customize"].waitForExistence(timeout: 10))
    }

    func testRailFollowsTheBarsAndSwitchesHosts() {
        let app = launch(["-screen", "home", "-scenario", "threeHosts"])
        let drawer = app.buttons["drawer-open"]
        XCTAssertTrue(drawer.waitForExistence(timeout: 30))
        let top = drawer.frame
        let chat = app.buttons["Chat"].firstMatch
        XCTAssertTrue(chat.waitForExistence(timeout: 10))
        let bottom = chat.frame
        drawer.tap()
        let plus = app.buttons["new"]
        XCTAssertTrue(plus.waitForExistence(timeout: 10))
        XCTAssertEqual(plus.frame.midY, top.midY, accuracy: 1)
        let settings = app.buttons["rail-settings"]
        // At the panel's foot, level with the tab bar.
        XCTAssertEqual(settings.frame.midY, bottom.midY, accuracy: 12)
        XCTAssertFalse(app.buttons["rail-host-workstation"].exists)
        settings.tap()
        let workstation = app.buttons["settings-host-workstation"]
        XCTAssertTrue(workstation.waitForExistence(timeout: 10))
        XCTAssertEqual(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'settings-host-'")).count, 3)
        workstation.tap()
        let cedar = app.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'bot-top-name' AND label == 'Cedar'")).firstMatch
        XCTAssertTrue(cedar.waitForExistence(timeout: 15))
        drawer.tap()
        XCTAssertFalse(app.buttons["rail-bot-alpha"].exists)
        XCTAssertTrue(app.buttons["rail-bot-rowan"].exists)
        settings.tap()
        XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 10))
    }

    func testOnlyARightwardSwipeOpensTheRailFromTheMiddle() {
        let app = launch(["-screen", "conversation"])
        let drawer = app.buttons["drawer-open"]
        XCTAssertTrue(drawer.waitForExistence(timeout: 30))
        let rail = app.buttons["rail-settings"]
        let middle = app.coordinate(withNormalizedOffset: CGVector(dx: 0.48, dy: 0.52))
        func swipe(_ dx: CGFloat, _ dy: CGFloat) {
            middle.press(forDuration: 0.05, thenDragTo: middle.withOffset(CGVector(dx: dx, dy: dy)))
        }
        swipe(10, -130)
        XCTAssertFalse(rail.exists)
        swipe(-110, 0)
        XCTAssertFalse(rail.exists)
        // (Over a message that swipe opens its thread, which would take the next one: begun anew.)
        app.launch()
        XCTAssertTrue(drawer.waitForExistence(timeout: 30))
        swipe(130, 0)
        XCTAssertTrue(rail.waitForExistence(timeout: 10))
        middle.tap()
        XCTAssertTrue(rail.waitForNonExistence(timeout: 10))
        // A short swipe, held where it ended, opens it all the way: it never stands halfway.
        let chat = app.descendants(matching: .any)["bot-top-name"].firstMatch
        let closed = chat.frame.minX
        middle.press(forDuration: 0.05, thenDragTo: middle.withOffset(CGVector(dx: 45, dy: 0)), withVelocity: .default, thenHoldForDuration: 1)
        XCTAssertTrue(rail.waitForExistence(timeout: 10))
        let open = NSPredicate { _, _ in abs(chat.frame.minX - closed - 76) <= 2 }
        XCTAssertEqual(XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: open, object: nil)], timeout: 10), .completed, "from \(closed) to \(chat.frame.minX)")
    }

    /// A finger that swipes presses nothing: the side panel opens over the card it began on, and the card's session stays closed. A press still opens it.
    func testASwipeThatBeginsOnACardDoesNotPressIt() {
        let app = launch(["-screen", "conversation"])
        let card = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Move the settings page")).firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 30))
        let close = app.buttons["Close the side panel"], opened = app.buttons["Done"]
        let from = card.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.5))
        from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 130, dy: 0)))
        XCTAssertTrue(close.waitForExistence(timeout: 10))
        XCTAssertFalse(opened.waitForExistence(timeout: 3), "the swipe pressed the card too")
        close.tap()
        XCTAssertTrue(close.waitForNonExistence(timeout: 10))
        card.tap()
        XCTAssertTrue(opened.waitForExistence(timeout: 15))
    }

    @MainActor
    func testSearchOpensTheMessageItFound() {
        let app = launch(["-screen", "home"])
        XCTAssertTrue(app.buttons["drawer-open"].waitForExistence(timeout: 30))
        XCTAssertFalse(app.buttons["bot-search"].exists)
        app.buttons["drawer-open"].tap()
        let search = app.buttons["bot-search"]
        XCTAssertTrue(search.waitForExistence(timeout: 30))
        search.tap()
        let field = app.searchFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        field.tap()
        field.typeText("ship the docs fix tonight")
        let match = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'match-'")).firstMatch
        XCTAssertTrue(match.waitForExistence(timeout: 20))
        match.tap()
        let bubble = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'You: Can you ship the docs fix tonight?'")).firstMatch
        // The transcript can contain the match before it has scrolled from the end to that message.
        XCTAssertTrue(bubble.wait(for: \.isHittable, toEqual: true, timeout: 15))
    }

    func testNoBotsOffersCreation() {
        let app = launch(["-screen", "home", "-scenario", "empty"])
        XCTAssertTrue(app.buttons["New bot"].waitForExistence(timeout: 30))
        XCTAssertFalse(element(app, "bot-top-name").exists)
    }
}
