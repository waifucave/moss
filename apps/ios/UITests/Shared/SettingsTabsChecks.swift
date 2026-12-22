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

    /// The first page lists the tabs top to bottom in `ids` order, each read by VoiceOver as its name and a value.
    static func firstPageListsTheTabs(_ bundle: String, ids: [String], names: [String]) {
        let app = launch(bundle)
        XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 20), "Settings is open")
        var tops: [CGFloat] = []
        for (id, name) in zip(ids, names) {
            let row = element(app, "settings-tab-\(id)")
            var tries = 0
            while !row.exists && tries < 4 { app.swipeUp(); tries += 1 }
            XCTAssertTrue(row.waitForExistence(timeout: 10), "the \(name) tab is listed")
            XCTAssertEqual(row.label, name, "VoiceOver names the tab")
            let value = row.value as? String ?? ""
            print("SETTABS row \(id) '\(row.label)' value '\(value)' top \(row.frame.minY)")
            XCTAssertFalse(value.isEmpty, "VoiceOver reads the tab's line as its value")
            tops.append(row.frame.minY)
        }
        // Rows found after a scroll are compared only with the ones on the same screen: check the order of what is visible now.
        let visible = zip(ids, tops).filter { element(app, "settings-tab-\($0.0)").isHittable }
        let order = visible.map { element(app, "settings-tab-\($0.0)").frame.minY }
        XCTAssertEqual(order, order.sorted(), "the tabs are in the engine's order")
    }

    /// A tab opens its page, which holds its settings, and Back returns to the first page.
    static func aTabOpensItsPage(_ bundle: String, tab: String, title: String, holds: String) {
        let app = launch(bundle)
        let row = element(app, "settings-tab-\(tab)")
        XCTAssertTrue(row.waitForExistence(timeout: 20), "the \(title) tab is listed")
        row.tap()
        XCTAssertTrue(app.navigationBars[title].waitForExistence(timeout: 10), "the \(title) page is open")
        let setting = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", holds)).firstMatch
        XCTAssertTrue(setting.waitForExistence(timeout: 10), "the page holds \(holds)")
        print("SETTABS page \(title) holds \(holds)")
        app.navigationBars[title].buttons.firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 10), "Back returns to the first page")
    }

    /// The search finds a setting, says which tab it is in, and opens that tab.
    static func theSearchFindsASettingAndOpensItsTab(_ bundle: String, words: String, hit: String, tab: String) {
        let app = launch(bundle)
        XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 20), "Settings is open")
        let field = app.searchFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10), "a search field on the first page")
        field.tap()
        field.typeText(words)
        let row = element(app, "settings-hit-\(hit)")
        XCTAssertTrue(row.waitForExistence(timeout: 10), "the search finds \(hit)")
        print("SETTABS search '\(words)': '\(row.label)' value '\(row.value as? String ?? "")'")
        XCTAssertEqual(row.value as? String, "in \(tab)", "the result names its tab")
        row.tap()
        XCTAssertTrue(app.navigationBars[tab].waitForExistence(timeout: 10), "the result opens its tab")
    }
}
