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
    private func rows(_ app: XCUIApplication) -> [XCUIElement] {
        let top = app.buttons["new"].frame.maxY, bottom = app.buttons["bot-search"].frame.minY
        return app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'rail-bot-'")).allElementsBoundByIndex
            .filter { $0.frame.midY > top && $0.frame.midY < bottom }.sorted { $0.frame.midY < $1.frame.midY }
    }
    private func names(_ app: XCUIApplication) -> [String] { rows(app).map(\.label) }
    private func pinned(_ app: XCUIApplication) -> [String] {
        rows(app).filter { ($0.value as? String)?.contains("pinned") == true }.map(\.label)
    }
    private func drag(_ from: XCUIElement, to: XCUIElement, past: CGFloat) {
        from.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            .press(forDuration: 0.7, thenDragTo: to.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).withOffset(CGVector(dx: 0, dy: past)),
                   withVelocity: .slow, thenHoldForDuration: 0.4)
        Thread.sleep(forTimeInterval: 0.6)
    }

    func testAHeldBotIsDraggedToItsPlaceAndOverTheLine() {
        let app = launch()
        let before = names(app), top = pinned(app)
        print("IW ORDER \(before) pinned \(top)")
        XCTAssertGreaterThan(before.count, top.count + 3); XCTAssertGreaterThan(top.count, 1)
        // The third of the others goes in front of the first.
        let moved = before[top.count + 2], first = before[top.count]
        drag(rows(app)[top.count + 2], to: rows(app)[top.count], past: -8)
        var after = names(app)
        print("IW ORDER \(after) moved \(moved)")
        XCTAssertEqual(after.firstIndex(of: moved), top.count)
        XCTAssertEqual(after.firstIndex(of: first), top.count + 1)
        XCTAssertEqual(pinned(app), top)
        XCTAssertTrue(app.buttons["rail-settings"].exists, "the lift of the finger picks nobody")
        // Over the line, between the first two pinned ones.
        drag(rows(app)[top.count], to: rows(app)[1], past: -8)
        after = names(app)
        print("IW ORDER \(after) pinned \(pinned(app))")
        XCTAssertEqual(after.firstIndex(of: moved), 1)
        XCTAssertEqual(pinned(app).count, top.count + 1)
        // And out of it again.
        drag(rows(app)[1], to: rows(app)[top.count + 1], past: 8)
        XCTAssertFalse(pinned(app).contains(moved))
        // A tap still opens a bot.
        rows(app)[0].tap()
        XCTAssertTrue(app.buttons["rail-settings"].waitForNonExistence(timeout: 10))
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
        drag(list[list.count - 2], to: list[0], past: 10)
        Thread.sleep(forTimeInterval: 2)
        rows(app)[2].press(forDuration: 1)
        Thread.sleep(forTimeInterval: 2)
    }

    func testTheListGoesOnAtItsEdgeAndAPlainSwipeOnlyScrolls() {
        let app = launch()
        let before = names(app)
        let list = app.coordinate(withNormalizedOffset: CGVector(dx: 0.09, dy: 0.6))
        list.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.09, dy: 0.2)))
        Thread.sleep(forTimeInterval: 1)
        let scrolled = names(app)
        print("IW ORDER \(before) scrolled \(scrolled)")
        XCTAssertNotEqual(scrolled.first, before.first, "a swipe scrolls")
        // The last one is held at the top edge until the list is at its start.
        let last = rows(app).last!, name = last.label
        last.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            .press(forDuration: 0.7, thenDragTo: app.buttons["new"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 1)).withOffset(CGVector(dx: 0, dy: 12)),
                   withVelocity: .slow, thenHoldForDuration: 3)
        Thread.sleep(forTimeInterval: 0.8)
        let after = names(app)
        print("IW ORDER \(after) held \(name)")
        XCTAssertEqual(after.first, name)
        XCTAssertEqual(Array(after.dropFirst().prefix(3)), Array(before.prefix(3)), "the others stand as they stood")
    }

    func testABotDraggedDownTakesTheListToItsEnd() {
        let app = launch()
        let before = names(app), first = rows(app)[0]
        // Just above the search button, where the panel's last whole row stands, until the list is at its end.
        first.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            .press(forDuration: 0.7, thenDragTo: app.buttons["bot-search"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0)).withOffset(CGVector(dx: 0, dy: -40)),
                   withVelocity: .slow, thenHoldForDuration: 3)
        Thread.sleep(forTimeInterval: 0.8)
        let after = names(app)
        print("IW ORDER \(before) dragged down \(after)")
        XCTAssertEqual(after.last, before[0])
        XCTAssertFalse(after.contains(before[1]), "the list went on: its start is out of sight")
        XCTAssertFalse(pinned(app).contains(before[0]), "over the line it is let go")
    }
}
