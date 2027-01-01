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

    /// The question's Confirm really changes the level: iOS takes the question away before its button's task runs.
    func testConfirmingFullyAutomaticChangesTheApprovalLevel() {
        let app = XCUIApplication(bundleIdentifier: bundle)
        app.launchArguments = ["-screen", "settings", "-scenario", "quiet", "-settingsTab", "levels", "-stillMotion"]
        app.launch()
        func level(_ now: String) -> XCUIElement { app.buttons.matching(NSPredicate(format: "label CONTAINS 'level' AND (label CONTAINS %@ OR value CONTAINS %@)", now, now)).firstMatch }
        XCTAssertTrue(level("Fully automatic").waitForExistence(timeout: 20), app.debugDescription)
        level("Fully automatic").tap()
        let lower = app.buttons["Ask if risky"].firstMatch
        XCTAssertTrue(lower.waitForExistence(timeout: 10)); lower.tap()
        XCTAssertTrue(level("Ask if risky").waitForExistence(timeout: 10), app.debugDescription)
        level("Ask if risky").tap()
        let raise = app.buttons["Fully automatic"].firstMatch
        XCTAssertTrue(raise.waitForExistence(timeout: 10)); raise.tap()
        let yes = app.alerts.buttons["Confirm"]
        XCTAssertTrue(yes.waitForExistence(timeout: 10), app.debugDescription); yes.tap()
        XCTAssertTrue(level("Fully automatic").waitForExistence(timeout: 10), app.debugDescription)
    }

    private func customize(_ page: String) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: bundle)
        app.launchArguments = ["-screen", "conversation", "-scenario", "quiet", "-open", "alpha", "-settingsTab", page, "-stillMotion"]
        app.launch()
        let face = app.descendants(matching: .any)["bot-top-name"].firstMatch
        XCTAssertTrue(face.waitForExistence(timeout: 40))
        XCTAssertTrue(app.scrollViews["conversation-transcript"].firstMatch.waitForExistence(timeout: 15))
        face.tap()
        XCTAssertTrue(app.navigationBars["Customize"].waitForExistence(timeout: 10))
        return app
    }

    func testCustomizeShowsTheRefusalAndAllowsAnotherChoice() {
        let app = customize("look-refused")
        let mint = app.buttons["look-color-mint"]
        XCTAssertTrue(mint.waitForExistence(timeout: 10))
        mint.tap()
        XCTAssertTrue(app.staticTexts["That colour is unavailable."].waitForExistence(timeout: 10))
        XCTAssertFalse(mint.isSelected)
        mint.tap()
        XCTAssertTrue(mint.wait(for: \.isSelected, toEqual: true, timeout: 10))
    }

    func testCustomizeCanReadTheListAgainAfterARefusal() {
        let app = customize("look-list")
        XCTAssertTrue(app.staticTexts["Settings are busy."].waitForExistence(timeout: 10))
        app.buttons["Try again"].firstMatch.tap()
        XCTAssertTrue(app.buttons["look-color-mint"].waitForExistence(timeout: 10))
    }

    func testTheSearchFindsASettingAndOpensItsTab() {
        SettingsTabsChecks.theSearchFindsASettingAndOpensItsTab(bundle, words: "relay", hit: "links.relay", tab: "Devices")
    }
}
