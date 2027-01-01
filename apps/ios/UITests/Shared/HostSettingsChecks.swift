import XCTest

/// Settings' own pages of the paired environment, pressed as a person does, in both apps.
@MainActor
enum HostSettingsChecks {
    static func open(_ app: XCUIApplication, _ id: String, _ title: String) {
        let row = SettingsTabsChecks.element(app, id)
        var tries = 0
        // The search field lies over the list's foot: a row under it would give the press to it.
        let search = SettingsTabsChecks.search(app)
        func free() -> Bool { row.exists && row.isHittable && (!search.exists || search.frame.minY < 200 || row.frame.maxY < search.frame.minY - 24) }
        while !free() && tries < 6 { app.swipeUp(); tries += 1 }
        XCTAssertTrue(row.waitForExistence(timeout: 10), "\(id) is listed, on screen: \(app.staticTexts.allElementsBoundByIndex.prefix(30).map(\.label).joined(separator: " | "))")
        row.tap()
        XCTAssertTrue(app.navigationBars[title].waitForExistence(timeout: 10), "\(title) is open")
    }

    /// Removing a plugin shows the engine's one card over Settings, and only its yes removes the plugin.
    static func removingAPluginAsksOnTheEnginesCard(_ bundle: String) {
        let app = SettingsTabsChecks.launch(bundle, ["-scenario", "quiet"])
        open(app, "settings-tab-plugins", "Plugins")
        open(app, "settings-plugin-weather", "Weather")
        let remove = SettingsTabsChecks.element(app, "settings-plugin-remove")
        var tries = 0
        while !(remove.exists && remove.isHittable) && tries < 6 { app.swipeUp(); tries += 1 }
        remove.tap()
        XCTAssertTrue(app.navigationBars["Needs you"].waitForExistence(timeout: 10), "the card is over Settings")
        XCTAssertEqual(app.staticTexts.matching(NSPredicate(format: "label == %@", "Remove this plugin?")).count, 1, "one card\n\(app.debugDescription)")
        XCTAssertFalse(app.buttons["loose-card"].exists, "Settings already presents the card")
        XCTAssertEqual(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Allow")).count, 1)
        app.navigationBars["Needs you"].buttons["Close"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Look for the card to confirm."].waitForExistence(timeout: 10), "put away, the row says what it waits for")
        XCTAssertTrue(app.navigationBars["Weather"].exists, "nothing is removed before the answer")
    }

    /// One tool of a plugin is set alone.
    static func oneToolIsSetAlone(_ bundle: String) {
        let app = SettingsTabsChecks.launch(bundle, ["-scenario", "quiet"])
        open(app, "settings-tab-tools", "Tools")
        open(app, "settings-tools-web", "Web")
        open(app, "settings-tool-WebFetch", "Read a page")
        app.buttons["What it may do"].firstMatch.tap()
        app.buttons["Always block"].firstMatch.tap()
        let menu = app.buttons["What it may do"].firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 10))
        let kept = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", "Always block"), object: menu)
        XCTAssertEqual(XCTWaiter().wait(for: [kept], timeout: 10), .completed)
        app.navigationBars["Read a page"].buttons.firstMatch.tap()
        let other = SettingsTabsChecks.element(app, "settings-tool-WebSearch")
        XCTAssertTrue(other.waitForExistence(timeout: 10))
        XCTAssertTrue((other.value as? String ?? "").contains("Always allow"), "the other tool stays as it was")
    }

    /// A connector's page has its tools in the engine's two groups: a whole group is set at once, one tool alone, in its own row.
    static func aConnectorsToolsAreSetOnItsPage(_ bundle: String) {
        let app = SettingsTabsChecks.launch(bundle, ["-scenario", "quiet"])
        open(app, "settings-tab-plugins", "Plugins")
        open(app, "settings-plugin-mcp-notes", "Notes")
        XCTAssertTrue(app.staticTexts["Read only"].waitForExistence(timeout: 10), "what only reads stands first")
        let all = app.buttons["Read only: all 11 tools"].firstMatch, search = app.buttons["Search"].firstMatch
        XCTAssertEqual(all.value as? String, "Mixed", "one of them was set apart")
        XCTAssertEqual(search.value as? String, "Always allow", "a tool that only reads starts so")
        func pick(_ menu: XCUIElement, _ title: String) {
            menu.tap()
            let choice = app.buttons[title].firstMatch
            XCTAssertTrue(choice.waitForExistence(timeout: 10))
            choice.tap()
            let kept = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", title), object: menu)
            XCTAssertEqual(XCTWaiter().wait(for: [kept], timeout: 10), .completed,
                           "\(title) was pressed for \(menu.label): it says \(menu.value as? String ?? "nothing"), its menu is \(choice.exists ? "still open" : "closed")")
        }
        pick(all, "Always block")
        XCTAssertEqual(search.value as? String, "Always block", "the group's choice is each tool's")
        pick(search, "Ask")
        XCTAssertEqual(all.value as? String, "Mixed")
    }

    /// A private place is added and taken off again.
    static func aPrivatePlaceIsAdded(_ bundle: String) {
        let app = SettingsTabsChecks.launch(bundle, ["-scenario", "quiet"])
        open(app, "settings-tab-privacy", "Private files")
        let field = SettingsTabsChecks.element(app, "settings-private-field")
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        field.tap(); field.typeText("~/Journal")
        SettingsTabsChecks.element(app, "settings-private-add").tap()
        let remove = app.buttons["Remove ~/Journal"].firstMatch
        XCTAssertTrue(remove.waitForExistence(timeout: 10), "the place is listed")
        remove.tap()
        XCTAssertTrue(remove.waitForNonExistence(timeout: 10), "and taken off")
    }

    /// A device's name is changed on its page.
    static func aDeviceIsRenamed(_ bundle: String) {
        let app = SettingsTabsChecks.launch(bundle, ["-scenario", "quiet"])
        open(app, "settings-tab-devices", "Devices")
        open(app, "settings-device-laptop0000000002", "Laptop")
        let field = SettingsTabsChecks.element(app, "settings-device-name")
        field.tap(); field.typeText(" 2")
        SettingsTabsChecks.element(app, "settings-device-save").tap()
        XCTAssertTrue(app.navigationBars["Laptop 2"].waitForExistence(timeout: 10), "the new name is the page's")
    }
}
