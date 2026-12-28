import XCTest

@MainActor
final class BotVoiceUITests: XCTestCase {
    func testOpeningTheBotSheetOffersStartBeforeAnyMicrophoneRequest() {
        let app = XCUIApplication()
        app.launchArguments = ["-screen", "conversation", "-scenario", "quiet", "-open", "alpha", "-botVoiceReady", "-stillMotion"]
        app.launch()
        let wave = app.buttons["bot-voice"].firstMatch
        XCTAssertTrue(wave.waitForExistence(timeout: 30))
        wave.tap()
        let start = app.buttons["Start voice conversation"].firstMatch
        XCTAssertTrue(start.waitForExistence(timeout: 15))
        XCTAssertTrue(start.isHittable)
        XCTAssertFalse(app.buttons["End voice conversation"].exists)
        app.buttons["Done"].firstMatch.tap()
        XCTAssertTrue(start.waitForNonExistence(timeout: 10))
        XCTAssertTrue(wave.isHittable)
    }
}
