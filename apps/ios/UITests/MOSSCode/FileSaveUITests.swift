import XCTest

@MainActor
final class FileSaveUITests: XCTestCase {
    private let bundle = "com.waifucave.moss.code.ios"

    func testLeavingAFileKeepsWordsTypedDuringSave() {
        let app = XCUIApplication(bundleIdentifier: bundle)
        app.launchArguments = CodePanels.session + ["-saveWhileTyping"]
        app.launch()
        CodePanels(app: app).open("Files")
        app.buttons["Sources"].firstMatch.tap()
        let file = app.buttons["Retry.swift"].firstMatch
        XCTAssertTrue(file.waitForExistence(timeout: 10))
        file.tap()
        let edit = app.buttons["edit-file"].firstMatch
        XCTAssertTrue(edit.wait(for: \.isHittable, toEqual: true, timeout: 10))
        edit.tap()
        leave(app, editor: "file-editor", cancel: "edit-close", save: "edit-save")
    }

    func testLeavingTheSettingsFileKeepsWordsTypedDuringSave() {
        let app = SettingsTabsChecks.launch(bundle, ["-scenario", "work", "-settingsTab", "account|file", "-saveWhileTyping"])
        leave(app, editor: "settings-file-text", cancel: "settings-file-cancel", save: "settings-file-save")
    }

    private func leave(_ app: XCUIApplication, editor: String, cancel: String, save: String) {
        let field = app.textViews[editor].firstMatch
        XCTAssertTrue(field.wait(for: \.isHittable, toEqual: true, timeout: 20))
        field.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.7)).tap()
        field.typeText(" ")
        let button = app.buttons[save].firstMatch
        XCTAssertTrue(button.wait(for: \.isEnabled, toEqual: true, timeout: 10))
        app.buttons[cancel].firstMatch.tap()
        let yes = app.buttons.matching(NSPredicate(format: "label == 'Save' AND identifier != %@", save)).firstMatch
        XCTAssertTrue(yes.wait(for: \.isHittable, toEqual: true, timeout: 10))
        yes.tap()
        XCTAssertTrue(button.wait(for: \.isEnabled, toEqual: false, timeout: 10))
        field.tap()
        field.typeText("Z")
        XCTAssertTrue(button.wait(for: \.isEnabled, toEqual: true, timeout: 10))
        XCTAssertTrue((field.value as? String)?.contains("Z") == true)
    }
}
