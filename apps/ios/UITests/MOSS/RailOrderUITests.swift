import XCTest

/// The bots of the side panel in the person's own order: hold one and drag it. A hold without a drag opens its menu
/// (`FirstScreenUITests`), and a plain swipe still scrolls.
@MainActor
final class RailOrderUITests: XCTestCase {
    private func launch() -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "home", "-rail"]
        app.launch()
        XCTAssertTrue(app.buttons["rail-settings"].waitForExistence(timeout: 30))
        return app
    }
    /// The panel's bots from top to bottom, read in one look at the screen: asked for one by one, with their faces moving, they
    /// took this file's rows to the limit of five minutes on a busy runner.
    private func rows(_ app: XCUIApplication) -> [XCUIElementSnapshot] {
        guard let screen = try? app.snapshot() else { XCTFail("the screen can't be read"); return [] }
        let all = AuditRunner.descendants(screen).filter { $0.elementType == .button }
        guard let top = all.first(where: { $0.identifier == "new" })?.frame.maxY, let bottom = all.first(where: { $0.identifier == "bot-search" })?.frame.minY
        else { XCTFail("the panel isn't open"); return [] }
        return all.filter { $0.identifier.hasPrefix("rail-bot-") && $0.frame.midY > top && $0.frame.midY < bottom }.sorted { $0.frame.midY < $1.frame.midY }
    }
    private func names(_ rows: [XCUIElementSnapshot]) -> [String] { rows.map(\.label) }
    private func pinned(_ rows: [XCUIElementSnapshot]) -> [String] {
        rows.filter { ($0.value as? String)?.contains("pinned") == true }.map(\.label)
    }
    private func middle(_ row: XCUIElementSnapshot, _ app: XCUIApplication, past: CGFloat = 0) -> XCUICoordinate {
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: row.frame.midX, dy: row.frame.midY + past))
    }
    private func drag(_ from: XCUIElementSnapshot, to: XCUIElementSnapshot, past: CGFloat, _ app: XCUIApplication) {
        middle(from, app).press(forDuration: 0.7, thenDragTo: middle(to, app, past: past), withVelocity: .slow, thenHoldForDuration: 0.4)
        Thread.sleep(forTimeInterval: 0.6)
    }

    func testAHeldBotIsDraggedToItsPlaceAndOverTheLine() {
        let app = launch()
        let start = rows(app), before = names(start), top = pinned(start)
        print("IW ORDER \(before) pinned \(top)")
        XCTAssertGreaterThan(before.count, top.count + 3); XCTAssertGreaterThan(top.count, 1)
        // The third of the others goes in front of the first.
        let moved = before[top.count + 2], first = before[top.count]
        drag(start[top.count + 2], to: start[top.count], past: -8, app)
        var now = rows(app), after = names(now)
        print("IW ORDER \(after) moved \(moved)")
        XCTAssertEqual(after.firstIndex(of: moved), top.count)
        XCTAssertEqual(after.firstIndex(of: first), top.count + 1)
        XCTAssertEqual(pinned(now), top)
        XCTAssertTrue(app.buttons["rail-settings"].exists, "the lift of the finger picks nobody")
        // Over the line, between the first two pinned ones.
        drag(now[top.count], to: now[1], past: -8, app)
        now = rows(app); after = names(now)
        print("IW ORDER \(after) pinned \(pinned(now))")
        XCTAssertEqual(after.firstIndex(of: moved), 1)
        XCTAssertEqual(pinned(now).count, top.count + 1)
        // And out of it again.
        drag(now[1], to: now[top.count + 1], past: 8, app)
        now = rows(app)
        XCTAssertFalse(pinned(now).contains(moved))
        // A tap still opens a bot.
        middle(now[0], app).tap()
        XCTAssertTrue(app.buttons["rail-settings"].waitForNonExistence(timeout: 10))
    }

    /// The menu of a bot that is held in the side panel, the first of its launch too, rests while it stands open; choosing in it works, and once it is gone the
    /// panel's bots are picked again and its next menu opens.
    func testAHeldBotsMenuRestsWhileItIsOpen() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("calm-\(UUID().uuidString)")
        defer {
            for l in ((try? String(contentsOf: file, encoding: .utf8)) ?? "").split(separator: "\n") { print("IW HELD \(l.prefix(220))") }
            try? FileManager.default.removeItem(at: file)
        }
        app.launchArguments = ["-screen", "home", "-rail", "-stillMotion", "-calmWatch", file.path]
        app.launch()
        let bot = app.buttons["rail-bot-alpha"].firstMatch, pin = app.buttons["rail-pin-alpha"].firstMatch
        XCTAssertTrue(bot.waitForExistence(timeout: 40))
        XCTAssertFalse(String(describing: bot.value).contains(", pinned"))
        let began = Date()
        print("IW HELD it is pressed now: \(Date())")
        bot.press(forDuration: 0.8)
        XCTAssertLessThan(Date().timeIntervalSince(began), 45, "it never rested while the menu was open")
        Thread.sleep(forTimeInterval: 8)
        let said = ((try? String(contentsOf: file, encoding: .utf8)) ?? "").split(separator: "\n").suffix(3)
        print("IW REST menu of a held bot: " + said.map { String($0.prefix(110)) }.joined(separator: " | "))
        XCTAssertTrue(pin.exists, "the menu is open")
        XCTAssertEqual(said.count, 3)
        for second in said { XCTAssertTrue(second.contains(" open=0"), String(second.prefix(300))) }
        XCTAssertEqual(["rail-look-alpha", "rail-settings-alpha", "rail-pin-alpha"].map { app.buttons[$0].firstMatch.label }, ["Customize", "Bot settings", "Pin"])
        // Beside it, and it is gone: nothing was chosen.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)).tap()
        XCTAssertTrue(pin.waitForNonExistence(timeout: 15))
        bot.press(forDuration: 0.8)
        XCTAssertTrue(pin.waitForExistence(timeout: 15), "it opens a second time")
        pin.tap()
        XCTAssertTrue(pin.waitForNonExistence(timeout: 15))
        XCTAssertEqual(XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate(format: "value CONTAINS ', pinned'"), object: bot)], timeout: 15), .completed, "it was pinned: \(String(describing: bot.value))")
        XCTAssertTrue(app.buttons["rail-settings"].exists, "the panel is still open")
        // With no menu there a press picks a bot.
        bot.tap()
        XCTAssertTrue(app.buttons["rail-settings"].waitForNonExistence(timeout: 15), "a bot is picked")
        app.terminate()
    }

    /// What `Scripts/pictures.sh` films (`rail-order`): the panel opens, its bots live, one is moved, one is held.
    func testFilm() throws {
        let flag = FileManager.default.temporaryDirectory.appendingPathComponent("moss-rail-order")
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "home"]
        app.launch()
        XCTAssertTrue(app.buttons["drawer-open"].waitForExistence(timeout: 30))
        try Data().write(to: flag)
        defer { try? FileManager.default.removeItem(at: flag) }
        Thread.sleep(forTimeInterval: 2.5)
        app.buttons["drawer-open"].tap()
        XCTAssertTrue(app.buttons["rail-settings"].waitForExistence(timeout: 10))
        Thread.sleep(forTimeInterval: 4)
        let list = rows(app)
        drag(list[list.count - 2], to: list[0], past: 10, app)
        Thread.sleep(forTimeInterval: 2)
        middle(rows(app)[2], app).press(forDuration: 1)
        Thread.sleep(forTimeInterval: 2)
    }

    func testTheListGoesOnAtItsEdgeAndAPlainSwipeOnlyScrolls() {
        let app = launch()
        let before = names(rows(app))
        let list = app.coordinate(withNormalizedOffset: CGVector(dx: 0.09, dy: 0.6))
        list.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.09, dy: 0.2)))
        Thread.sleep(forTimeInterval: 1)
        let there = rows(app), scrolled = names(there)
        print("IW ORDER \(before) scrolled \(scrolled)")
        XCTAssertNotEqual(scrolled.first, before.first, "a swipe scrolls")
        // The last one is held at the top edge until the list is at its start.
        let last = there.last!, name = last.label
        middle(last, app)
            .press(forDuration: 0.7, thenDragTo: app.buttons["new"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 1)).withOffset(CGVector(dx: 0, dy: 12)),
                   withVelocity: .slow, thenHoldForDuration: 3)
        Thread.sleep(forTimeInterval: 0.8)
        let after = names(rows(app))
        print("IW ORDER \(after) held \(name)")
        XCTAssertEqual(after.first, name)
        XCTAssertEqual(Array(after.dropFirst().prefix(3)), Array(before.prefix(3)), "the others stand as they stood")
    }

    func testABotDraggedDownTakesTheListToItsEnd() {
        let app = launch()
        let start = rows(app), before = names(start)
        // Just above the search button, where the panel's last whole row stands, until the list is at its end.
        middle(start[0], app)
            .press(forDuration: 0.7, thenDragTo: app.buttons["bot-search"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0)).withOffset(CGVector(dx: 0, dy: -40)),
                   withVelocity: .slow, thenHoldForDuration: 3)
        Thread.sleep(forTimeInterval: 0.8)
        let end = rows(app), after = names(end)
        print("IW ORDER \(before) dragged down \(after)")
        XCTAssertEqual(after.last, before[0])
        XCTAssertFalse(after.contains(before[1]), "the list went on: its start is out of sight")
        XCTAssertFalse(pinned(end).contains(before[0]), "over the line it is let go")
    }
}
