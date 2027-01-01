import XCTest

/// Settings' own pages of the paired environment (`HostSettingsChecks`).
@MainActor
final class HostSettingsUITests: XCTestCase {
    private let bundle = "com.waifucave.moss.ios"

    func testToolsCanBeReadAgainAfterARefusal() {
        let app = SettingsTabsChecks.launch(bundle, ["-scenario", "quiet", "-listRefused"])
        HostSettingsChecks.open(app, "settings-tab-tools", "Tools")
        XCTAssertTrue(app.staticTexts["That list is busy."].waitForExistence(timeout: 10))
        app.buttons["Try again"].firstMatch.tap()
        XCTAssertTrue(SettingsTabsChecks.element(app, "settings-tools-web").waitForExistence(timeout: 10))
    }

    func testAnIncompleteListExplainsWhatHappenedAndCanBeReadAgain() {
        let app = SettingsTabsChecks.launch(bundle, ["-scenario", "quiet", "-listRefused"])
        HostSettingsChecks.open(app, "settings-tab-keys", "Keys and sign-ins")
        HostSettingsChecks.open(app, "settings-add-provider", "Add a provider")
        XCTAssertTrue(app.staticTexts["That list is busy."].waitForExistence(timeout: 10))
        let missing = SettingsTabsChecks.element(app, "settings-provider-moss/model-mistral#0")
        XCTAssertFalse(missing.exists)
        app.buttons["Try again"].firstMatch.tap()
        XCTAssertTrue(missing.waitForExistence(timeout: 10))
        XCTAssertFalse(app.staticTexts["That list is busy."].exists)
    }

    func testRemovingAPluginAsksOnTheEnginesCard() { HostSettingsChecks.removingAPluginAsksOnTheEnginesCard(bundle) }
    func testOneToolIsSetAlone() { HostSettingsChecks.oneToolIsSetAlone(bundle) }
    func testAConnectorsToolsAreSetOnItsPage() { HostSettingsChecks.aConnectorsToolsAreSetOnItsPage(bundle) }
    func testAPrivatePlaceIsAdded() { HostSettingsChecks.aPrivatePlaceIsAdded(bundle) }
    func testADeviceIsRenamed() { HostSettingsChecks.aDeviceIsRenamed(bundle) }
}
