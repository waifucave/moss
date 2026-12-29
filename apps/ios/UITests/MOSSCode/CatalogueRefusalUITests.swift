import XCTest

/// The plugin catalogue's page of one plugin, when the environment won't do what was pressed.
@MainActor
final class CatalogueRefusalUITests: XCTestCase {
    /// The environment says why it won't turn a plugin on; the plugin's page says the same.
    func testAPluginThatLacksItsTokenSaysSoWhenItIsTurnedOn() {
        let app = SettingsTabsChecks.launch("com.waifucave.moss.code.ios", ["-scenario", "connectToken", "-everyPlace"])
        HostSettingsChecks.open(app, "settings-tab-plugins", "Plugins")
        let more = app.buttons["Catalogue and updates"].firstMatch
        XCTAssertTrue(more.waitForExistence(timeout: 15))
        more.tap()
        let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'GitHub'")).firstMatch
        for _ in 0..<8 where !(row.exists && row.isHittable) { app.swipeUp() }
        row.tap()
        let on = app.switches["Enabled"].firstMatch
        XCTAssertTrue(on.waitForExistence(timeout: 15))
        on.switches.firstMatch.exists ? on.switches.firstMatch.tap() : on.tap()
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Fill in Token first'")).firstMatch.waitForExistence(timeout: 10))
    }
}
