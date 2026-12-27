import XCTest

/// The two app targets share this check. Launch arguments override this test process's preference only.
@MainActor
final class PhoneLanguageUITests: XCTestCase {
    func testNativeTitleAndPhoneTabUseJapanese() {
        let app = XCUIApplication()
        app.launchArguments = ["-screen", "settings", "-stillMotion", "-moss.phone.language", "ja"]
        app.launch()
        let tab = SettingsTabsChecks.element(app, "settings-tab-phone")
        XCTAssertTrue(tab.waitForExistence(timeout: 10))
        XCTAssertTrue(["このスマートフォン", "このiPad"].contains(tab.label), tab.label)
        XCTAssertTrue(app.navigationBars["設定"].waitForExistence(timeout: 5))
        tab.tap()
        XCTAssertTrue(app.staticTexts["言語"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["環境を追加"].waitForExistence(timeout: 5))
    }
}
