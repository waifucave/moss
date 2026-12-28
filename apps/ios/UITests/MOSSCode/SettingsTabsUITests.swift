import XCTest

/// MOSS Code's Settings as a first page of tabs (`SettingsTabsChecks`).
@MainActor
final class SettingsTabsCodeUITests: XCTestCase {
    private let bundle = "com.waifucave.moss.code.ios"

    func testTheFirstPageListsThisPhoneThenTheEnginesTabsInOrder() {
        SettingsTabsChecks.firstPageListsTheTabs(bundle, ids: ["phone", "account", "keys", "devices", "appearance", "notifications", "plugins", "tools", "opensky", "privacy", "telemetry", "levels"],
                                                 names: ["This phone", "Account", "Keys and sign-ins", "Devices", "Appearance", "Notifications", "Plugins", "Tools", "OpenSky", "Private files", "Telemetry", "Approval level"])
    }

    func testATabOpensItsPage() {
        SettingsTabsChecks.aTabOpensItsPage(bundle, tab: "appearance", title: "Appearance", holds: "Text size")
    }

    func testTheSearchFindsASettingAndOpensItsTab() {
        SettingsTabsChecks.theSearchFindsASettingAndOpensItsTab(bundle, words: "relay", hit: "links.relay", tab: "Devices")
    }
}
