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

    func testSharedPhoneOpensHomeWithoutAskingForAnotherCode() {
        let app = launch(["-scenario", "sharedPhone"])
        let home = app.otherElements["phone-tabs"].buttons["Home"]
        XCTAssertTrue(home.waitForExistence(timeout: 30))
        XCTAssertTrue(home.isSelected)
        XCTAssertFalse(app.buttons["Get started"].exists)
        XCTAssertFalse(app.buttons["Scan a code"].exists)
    }

    func testUnavailableOffersRecoveryInsteadOfSetup() {
        let app = launch(["-scenario", "threeHosts", "-settingsTab", "daybreak-unavailable"])
        XCTAssertTrue(app.buttons["Try again"].waitForExistence(timeout: 20))
        XCTAssertTrue(app.staticTexts["Can’t reach Studio"].exists)
        let others = app.buttons["Switch environment"]
        XCTAssertTrue(others.waitForExistence(timeout: 8))
        others.tap()
        XCTAssertTrue(app.buttons["Pair another environment"].waitForExistence(timeout: 8))
        XCTAssertFalse(app.buttons["Get started"].exists)
    }

    func testAPairingThatIsGoneSaysSoAndOffersToPairAgain() {
        let app = launch(["-scenario", "threeHosts", "-settingsTab", "daybreak-unpaired"])
        let again = app.buttons["Pair again"]
        XCTAssertTrue(again.waitForExistence(timeout: 20))
        XCTAssertTrue(app.staticTexts["Studio isn’t paired with this phone"].exists)
        XCTAssertFalse(app.staticTexts["Can’t reach Studio"].exists)
        XCTAssertTrue(app.buttons["Try again"].exists)
        XCTAssertLessThan(again.frame.midY, app.buttons["Try again"].frame.midY)
        XCTAssertTrue(app.buttons["Switch environment"].exists)
    }
}
