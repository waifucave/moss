import XCTest

@MainActor
final class CodePluginUITests: XCTestCase {
    private let bundle = "com.waifucave.moss.code.ios"

    func testARefusedUpdateShowsWhy() {
        let app = SettingsTabsChecks.launch(bundle, ["-scenario", "work", "-settingsTab", "plugins", "-updateRefused"])
        let catalogue = app.buttons["Catalogue and updates"].firstMatch
        XCTAssertTrue(catalogue.waitForExistence(timeout: 20))
        catalogue.tap()
        let browse = SettingsTabsChecks.element(app, "plugin-browse")
        XCTAssertTrue(browse.waitForExistence(timeout: 10))
        browse.tap()
        app.buttons["Updates"].firstMatch.tap()
        let update = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Update weather'")).firstMatch
        XCTAssertTrue(update.waitForExistence(timeout: 10))
        update.tap()
        XCTAssertTrue(app.staticTexts["The new version is incomplete."].waitForExistence(timeout: 10))
    }

    func testPluginLogAndVersionFromSettings() {
        let app = SettingsTabsChecks.launch(bundle, ["-scenario", "work", "-settingsTab", "plugins|weather"])
        let log = SettingsTabsChecks.element(app, "plugin-log")
        XCTAssertTrue(log.waitForExistence(timeout: 40))
        AuditRunner.printScreen("plugin-settings", header: nil)
        log.tap()
        let started = app.staticTexts["Started Weather"].firstMatch
        XCTAssertTrue(started.waitForExistence(timeout: 12))
        app.buttons["Refresh"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Ready"].firstMatch.waitForExistence(timeout: 10))
        AuditRunner.printScreen("plugin-log", header: nil)
        app.navigationBars["Plugin log"].buttons.firstMatch.tap()
        let details = SettingsTabsChecks.element(app, "plugin-access")
        XCTAssertTrue(details.waitForExistence(timeout: 10))
        details.tap()
        XCTAssertTrue(SettingsTabsChecks.element(app, "plugin-version").waitForExistence(timeout: 10))
        AuditRunner.printScreen("plugin-access", header: nil)
        // A file the person picked for it on the computer: named here, and taken back.
        let back = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Take back'")).firstMatch
        for _ in 0..<6 where !(back.exists && back.isHittable) { app.swipeUp() }
        XCTAssertTrue(back.isHittable)
        AuditRunner.printScreen("plugin-files", header: nil)
        let file = app.buttons[back.label].firstMatch
        file.tap()
        XCTAssertTrue(file.waitForNonExistence(timeout: 10))
    }

    func testAnOlderEnvironmentDoesNotOfferItsLog() {
        let app = SettingsTabsChecks.launch(bundle, ["-scenario", "quiet", "-settingsTab", "plugins|weather"])
        XCTAssertTrue(app.switches["settings-plugin-switch"].firstMatch.waitForExistence(timeout: 40))
        XCTAssertFalse(SettingsTabsChecks.element(app, "plugin-log").exists)
    }
}
