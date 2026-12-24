import XCTest

/// MOSS's Settings as a first page of tabs (`SettingsTabsChecks`).
@MainActor
final class SettingsTabsUITests: XCTestCase {
    private let bundle = "com.waifucave.moss.ios"

    func testTheFirstPageListsThisPhoneThenTheEnginesTabsInOrder() {
        SettingsTabsChecks.firstPageListsTheTabs(bundle, ids: ["phone", "account", "keys", "devices", "appearance", "notifications", "plugins", "tools", "opensky", "privacy", "levels"],
                                                 names: ["This phone", "Account", "Keys and sign-ins", "Devices", "Appearance", "Notifications", "Plugins", "Tools", "OpenSky", "Private files", "Approval level"])
    }

    func testATabOpensItsPage() {
        SettingsTabsChecks.aTabOpensItsPage(bundle, tab: "devices", title: "Devices", holds: "Relay")
        SettingsTabsChecks.aTabOpensItsPage(bundle, tab: "phone", title: "This phone", holds: "Add an environment")
    }

    func testTheSearchFindsASettingAndOpensItsTab() {
        SettingsTabsChecks.theSearchFindsASettingAndOpensItsTab(bundle, words: "relay", hit: "links.relay", tab: "Devices")
    }
}
