import XCTest

@MainActor
final class CodeOrganizationUITests: XCTestCase {
    private func menu(_ id: String, _ scenario: String, extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "session", "-open", id, "-scenario", scenario, "-stillMotion"] + extra
        app.launch()
        XCTAssertTrue(app.buttons["session-more"].waitForExistence(timeout: 40))
        app.buttons["session-more"].tap()
        return app
    }

    func testRefusedRenameShowsTheEnvironmentsWords() {
        let app = menu("c2", "quiet", extra: ["-refuseOrganization"])
        let rename = app.buttons["Rename"].firstMatch
        XCTAssertTrue(rename.waitForExistence(timeout: 10))
        rename.tap()
        let field = app.alerts.textFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        field.tap()
        field.typeText(" notes")
        app.alerts.buttons["Save"].tap()
        XCTAssertTrue(app.alerts.staticTexts["That session is busy."].waitForExistence(timeout: 10))
    }

    func testBranchBesideTheSessionID() {
        let app = menu("c2", "branches")
        let organize = app.buttons["Organize"].firstMatch
        XCTAssertTrue(organize.waitForExistence(timeout: 10))
        organize.tap()
        XCTAssertTrue(app.buttons["Copy branch"].firstMatch.waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["Copy session ID"].firstMatch.exists)
        AuditRunner.printScreen("code-branch", header: nil)
    }

    func testChatOptionsAndExport() {
        let app = menu("chat1", "chats")
        let options = app.buttons["Options"].firstMatch
        XCTAssertTrue(options.waitForExistence(timeout: 10))
        options.tap()
        XCTAssertTrue(SettingsTabsChecks.element(app, "session-label").waitForExistence(timeout: 15))
        XCTAssertTrue(app.buttons["Mark unread"].firstMatch.exists)
        AuditRunner.printScreen("chat-options", header: nil)
        let export = app.buttons["Export session"].firstMatch
        XCTAssertTrue(export.waitForExistence(timeout: 10))
        export.tap()
        XCTAssertTrue(app.buttons["Save to Files"].firstMatch.waitForExistence(timeout: 15))
    }
}
