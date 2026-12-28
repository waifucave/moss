import XCTest

/// MOSS's Settings as a first page of tabs (`SettingsTabsChecks`).
@MainActor
final class SettingsTabsUITests: XCTestCase {
    private let bundle = "com.waifucave.moss.ios"

    func testTheFirstPageListsThisPhoneThenTheEnginesTabsInOrder() {
        SettingsTabsChecks.firstPageListsTheTabs(bundle, ids: ["phone", "account", "keys", "devices", "appearance", "notifications", "plugins", "tools", "opensky", "privacy", "telemetry", "levels"],
                                                 names: ["This phone", "Account", "Keys and sign-ins", "Devices", "Appearance", "Notifications", "Plugins", "Tools", "OpenSky", "Private files", "Telemetry", "Approval level"])
    }

    func testATabOpensItsPage() {
        SettingsTabsChecks.aTabOpensItsPage(bundle, tab: "devices", title: "Devices", holds: "Relay")
        SettingsTabsChecks.aTabOpensItsPage(bundle, tab: "phone", title: "This phone", holds: "Add an environment")
    }

    /// All of the app's documents folder shows in Files: after a start it holds nothing of the app's own.
    func testTheMossFolderIsEmptyAfterAStart() {
        SettingsTabsChecks.aTabOpensItsPage(bundle, tab: "phone", title: "This phone", holds: "Open in Files")
        SettingsTabsChecks.aTabOpensItsPage(bundle, tab: "phone", title: "This phone", holds: "MOSS folder, Empty")
    }

    func testTheSearchFindsASettingAndOpensItsTab() {
        SettingsTabsChecks.theSearchFindsASettingAndOpensItsTab(bundle, words: "relay", hit: "links.relay", tab: "Devices")
    }
}
