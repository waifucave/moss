import XCTest

@MainActor
final class DaybreakCodeUITests: XCTestCase {
    private func launch(_ arguments: [String]) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "home", "-stillMotion"] + arguments
        app.launch()
        return app
    }

    func testWelcomeOffersPairingWithoutOpeningCamera() {
        let app = launch(["-scenario", "unpaired"])
        let start = app.buttons["Get started"]
        XCTAssertTrue(start.waitForExistence(timeout: 20))
        start.tap()
        XCTAssertTrue(app.buttons["Scan a code"].waitForExistence(timeout: 8))
        XCTAssertFalse(app.buttons["Use a sample code"].exists)
        app.buttons["Enter a code"].tap()
        XCTAssertTrue(app.secureTextFields["pair-entry"].waitForExistence(timeout: 8))
    }

    func testUnavailableOffersRecoveryInsteadOfSetup() {
        let app = launch(["-scenario", "threeHosts", "-settingsTab", "daybreak-unavailable"])
        XCTAssertTrue(app.buttons["Try again"].waitForExistence(timeout: 20))
        XCTAssertTrue(app.buttons["Switch environment"].waitForExistence(timeout: 8))
        XCTAssertTrue(app.buttons["Pair another environment"].exists)
        XCTAssertFalse(app.buttons["Get started"].exists)
    }
}
