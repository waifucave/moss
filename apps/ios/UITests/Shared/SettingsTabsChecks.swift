import XCTest

/// Settings as a first page of tabs, in both apps: this phone's tab first, then the engine's tabs in its order; a tab's page
/// holds its settings; the search finds a setting, names its tab and opens it. Each check prints `SETTABS …` lines.
@MainActor
enum SettingsTabsChecks {
    static func launch(_ bundle: String, _ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: bundle)
        app.launchArguments = ["-screen", "settings", "-stillMotion"] + extra
        app.launch()
        return app
    }

    static func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    /// Everything on the screen, in one look: asked for one by one, each question goes through the whole screen again, and on a busy runner
    /// one of them passed the system's own limit while the app stood idle.
    static func look(_ app: XCUIApplication) -> [XCUIElementSnapshot] { (try? app.snapshot()).map(AuditRunner.descendants) ?? [] }

    /// Looks until something fits; the last look's answer.
    static func find(_ app: XCUIApplication, within seconds: TimeInterval, _ fits: (XCUIElementSnapshot) -> Bool) -> XCUIElementSnapshot? {
        let end = Date().addingTimeInterval(seconds)
        while true {
            if let it = look(app).first(where: fits) { return it }
            if Date() > end { return nil }
            Thread.sleep(forTimeInterval: 0.25)
        }
    }

    /// Taps what fits once it stands still.
    static func tap(_ app: XCUIApplication, within seconds: TimeInterval, _ what: String, _ fits: (XCUIElementSnapshot) -> Bool) {
        var last: CGRect?
        for _ in 0..<40 {
            guard let it = find(app, within: seconds, fits) else { return XCTFail(what) }
            if it.frame == last {
                return app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: it.frame.midX, dy: it.frame.midY)).tap()
            }
            last = it.frame
            Thread.sleep(forTimeInterval: 0.25)
        }
        XCTFail("\(what), and stands still")
    }

    private static func named(_ id: String) -> (XCUIElementSnapshot) -> Bool { { $0.identifier == id && !$0.label.isEmpty } }

    /// The first page lists the tabs top to bottom in `ids` order, each read by VoiceOver as its name. (No line of explanation stands under one
    /// since 2026-12-24; a short value only where one says something.)
    static func firstPageListsTheTabs(_ bundle: String, ids: [String], names: [String]) {
        let app = launch(bundle)
        XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 20), "Settings is open")
        XCTAssertNotNil(find(app, within: 10, named("settings-tab-\(ids[0])")), "the \(names[0]) tab is listed")
        var rows: [String: XCUIElementSnapshot] = [:]
        for tries in 0..<5 {
            if tries > 0 { app.swipeUp(); Thread.sleep(forTimeInterval: 0.5) }
            let seen = look(app)
            let here = ids.compactMap { id in seen.first(where: named("settings-tab-\(id)")).map { (id, $0) } }
            // The ones on the same screen are compared with each other.
            let tops = here.map { $0.1.frame.minY }
            XCTAssertEqual(tops, tops.sorted(), "the tabs are in the engine's order")
            for (id, row) in here where rows[id] == nil { rows[id] = row }
            if rows.count == ids.count { break }
        }
        for (id, name) in zip(ids, names) {
            guard let row = rows[id] else { XCTFail("the \(name) tab is listed"); continue }
            XCTAssertEqual(row.label, name, "VoiceOver names the tab")
            let value = row.value as? String ?? ""
            print("SETTABS row \(id) '\(row.label)' value '\(value)' top \(row.frame.minY)")
        }
    }

    /// A tab opens its page, which holds its settings, and Back returns to the first page.
    static func aTabOpensItsPage(_ bundle: String, tab: String, title: String, holds: String) {
        let app = launch(bundle)
        tap(app, within: 20, "the \(title) tab is listed", named("settings-tab-\(tab)"))
        XCTAssertTrue(app.navigationBars[title].waitForExistence(timeout: 10), "the \(title) page is open")
        XCTAssertNotNil(find(app, within: 10) { $0.label == holds }, "the page holds \(holds)")
        print("SETTABS page \(title) holds \(holds)")
        app.navigationBars[title].buttons.firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 10), "Back returns to the first page")
    }

    /// Settings' search: MOSS's own at the page's foot, the system's in MOSS Code.
    static func search(_ app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "elementType == %lu OR identifier == 'settings-search'", XCUIElement.ElementType.searchField.rawValue)).firstMatch
    }

    /// The search finds a setting, says which tab it is in, and opens that tab.
    static func theSearchFindsASettingAndOpensItsTab(_ bundle: String, words: String, hit: String, tab: String) {
        let app = launch(bundle)
        XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 20), "Settings is open")
        let field = search(app)
        XCTAssertTrue(field.waitForExistence(timeout: 10), "a search field on the first page")
        field.tap()
        field.typeText(words)
        guard let row = find(app, within: 10, named("settings-hit-\(hit)")) else { return XCTFail("the search finds \(hit)") }
        print("SETTABS search '\(words)': '\(row.label)' value '\(row.value as? String ?? "")'")
        XCTAssertEqual(row.value as? String, "in \(tab)", "the result names its tab")
        tap(app, within: 10, "the search finds \(hit)", named("settings-hit-\(hit)"))
        XCTAssertTrue(app.navigationBars[tab].waitForExistence(timeout: 10), "the result opens its tab")
    }
}
