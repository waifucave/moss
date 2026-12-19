import XCTest

/// MOSS's Settings as a first page of tabs (`SettingsTabsChecks`).
@MainActor
final class SettingsTabsUITests: XCTestCase {
    private let bundle = "com.waifucave.moss.ios"

    func testTheFirstPageListsThisPhoneThenTheEnginesTabsInOrder() {
        SettingsTabsChecks.firstPageListsTheTabs(bundle, ids: ["phone", "account", "keys", "devices", "appearance", "notifications", "levels", "bot:alpha"],
                                                 names: ["This phone", "Account", "Keys and sign-ins", "Devices", "Appearance", "Notifications", "Approval level", "Alpha"])
    }

    func testATabOpensItsPage() {
        SettingsTabsChecks.aTabOpensItsPage(bundle, tab: "devices", title: "Devices", holds: "Relay")
        SettingsTabsChecks.aTabOpensItsPage(bundle, tab: "phone", title: "This phone", holds: "Add a host")
    }

    func testTheSearchFindsASettingAndOpensItsTab() {
        SettingsTabsChecks.theSearchFindsASettingAndOpensItsTab(bundle, words: "visual", hit: "bot:alpha.visualAnswers", tab: "Alpha")
    }
}
