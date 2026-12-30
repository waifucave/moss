import XCTest

@MainActor
final class CodePluginUITests: XCTestCase {
    private let bundle = "com.waifucave.moss.code.ios"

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
    }

    func testAnOlderEnvironmentDoesNotOfferItsLog() {
        let app = SettingsTabsChecks.launch(bundle, ["-scenario", "quiet", "-settingsTab", "plugins|weather"])
        XCTAssertTrue(app.switches["settings-plugin-switch"].firstMatch.waitForExistence(timeout: 40))
        XCTAssertFalse(SettingsTabsChecks.element(app, "plugin-log").exists)
    }
}
