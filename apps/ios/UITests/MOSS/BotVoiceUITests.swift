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

    /// The fake engine and its silent audio device run the same Start, Mute and End actions as a call.
    func testLiveBotCallShowsEndAndCanMute() throws {
        let device = ProcessInfo.processInfo.environment["MOSS_VOICE_PICTURES"]
        let app = XCUIApplication()
        let looks = device == nil ? ["light"] : ["light", "dark"]
        let sizes = device == nil ? ["normal"] : ["normal", "largest"]
        for look in looks {
            for size in sizes {
                app.launchArguments = ["-screen", "conversation", "-scenario", "quiet", "-open", "alpha", "-botVoiceSheet", "-stillMotion"]
                if look == "dark" { app.launchArguments.append("-dark") }
                if size == "largest" {
                    app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
                }
                app.launch()
                func picture(_ state: String) throws {
                    guard let device else { return }
                    let name = "moss-bot-voice-\(device)-\(state)-\(size)-\(look).png"
                    try XCUIScreen.main.screenshot().pngRepresentation.write(to: FileManager.default.temporaryDirectory.appendingPathComponent(name), options: .atomic)
                }
                let start = app.buttons["Start voice conversation"].firstMatch
                XCTAssertTrue(start.waitForExistence(timeout: 45))
                start.tap()
                let end = app.buttons["End"].firstMatch
                let mute = app.buttons["Mute"].firstMatch
                XCTAssertTrue(mute.waitForExistence(timeout: 15))
                XCTAssertTrue(end.waitForExistence(timeout: 10))
                XCTAssertTrue(app.staticTexts["Listening"].firstMatch.exists)
                XCTAssertTrue(end.isHittable)
                XCTAssertFalse(app.navigationBars.buttons["Done"].exists)
                XCTAssertFalse(app.buttons["End voice conversation"].exists)
                try picture("connected")
                mute.tap()
                let unmute = app.buttons["Unmute"].firstMatch
                XCTAssertTrue(unmute.waitForExistence(timeout: 10))
                XCTAssertTrue(app.staticTexts["Microphone muted"].firstMatch.exists)
                XCTAssertTrue(end.isHittable)
                try picture("muted")
                unmute.tap()
                XCTAssertTrue(mute.waitForExistence(timeout: 10))
                end.tap()
                XCTAssertTrue(end.waitForNonExistence(timeout: 10))
                XCTAssertTrue(app.buttons["bot-voice"].firstMatch.waitForExistence(timeout: 10))
            }
        }
    }
}
