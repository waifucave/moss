import XCTest

@MainActor
final class BasicReplyUITests: XCTestCase {
    private func launch(_ page: String) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation", "-scenario", "quiet", "-open", "alpha", "-settingsTab", "basic-" + page, "-stillMotion"]
        app.launch()
        return app
    }
    func testAChoiceSendsExactlyItsWords() {
        let app = launch("choices")
        let choice = app.buttons["Before lunch"]
        XCTAssertTrue(choice.waitForExistence(timeout: 20))
        choice.tap()
        XCTAssertTrue(app.descendants(matching: .any)["You: Before lunch"].waitForExistence(timeout: 10))
    }
    func testOneTapOpensThePairedSessionInAChat() {
        let app = launch("session")
        let session = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Open session")).firstMatch
        XCTAssertTrue(session.waitForExistence(timeout: 20))
        session.tap()
        XCTAssertTrue(app.staticTexts["Move the settings page to the new form"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.buttons["Done"].exists)
    }
    func testPhotoChangesLocally() {
        let app = launch("photos")
        let next = app.buttons["Next photo"]
        XCTAssertTrue(next.waitForExistence(timeout: 20))
        next.tap()
        XCTAssertTrue(app.staticTexts["One eye closed"].waitForExistence(timeout: 6))
    }
}
