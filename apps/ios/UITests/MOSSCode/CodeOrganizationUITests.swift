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

    func testAnAcknowledgedSwitchStaysOnWhenTheListCantBeReadAgain() {
        let app = menu("chat1", "chats", extra: ["-optionsAway"])
        let options = app.buttons["Options"].firstMatch
        XCTAssertTrue(options.waitForExistence(timeout: 10))
        options.tap()
        let row = app.switches["session-awake"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 15))
        let toggle = row.switches.firstMatch.exists ? row.switches.firstMatch : row
        XCTAssertEqual(toggle.value as? String, "0")
        toggle.tap()
        let on = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == '1'"), object: toggle)
        XCTAssertEqual(XCTWaiter().wait(for: [on], timeout: 10), .completed)
    }

    func testARefusedChoiceIsExplained() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "sessions", "-scenario", "threeHosts", "-choiceRefused", "-stillMotion"]
        app.launch()
        let more = app.buttons["sessions-more"].firstMatch
        XCTAssertTrue(more.waitForExistence(timeout: 40))
        more.tap()
        // UIKit drops identifiers in menu sections. Use the same visible choice as FirstScreenUITests.
        let other = app.buttons["Workstation"].firstMatch
        XCTAssertTrue(other.waitForExistence(timeout: 15))
        other.tap()
        XCTAssertTrue(app.alerts["Couldn't switch environment."].firstMatch.waitForExistence(timeout: 10))
    }

    func testConfirmedFoldersStayWhenTheListCantBeReadAgain() {
        let app = menu("chat1b", "chatVersions", extra: ["-folderListAway"])
        let folders = app.buttons["Folders"].firstMatch
        XCTAssertTrue(folders.waitForExistence(timeout: 10))
        folders.tap()
        let add = app.buttons["Add website"].firstMatch
        XCTAssertTrue(add.waitForExistence(timeout: 15))
        add.tap()
        let remove = app.buttons["Remove website"].firstMatch
        XCTAssertTrue(remove.waitForExistence(timeout: 10))
        remove.tap()
        XCTAssertTrue(add.waitForExistence(timeout: 10))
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
