import XCTest

/// The new session page, which only MOSS Code has: the same microphone there.
extension DictationUITests {
    func testTheNewSessionPageHasItToo() {
        app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "home", "-stillMotion", "-dictation", "speak"]
        app.launch()
        XCTAssertTrue(microphone.waitForExistence(timeout: 30))
        picture("dictation-new-session-before-light")
        microphone.tap()
        holds(words, "the words appear")
        picture("dictation-new-session-light")
        microphone.tap()
        says(microphone, "Dictate", "another tap stops it")
        XCTAssertTrue(app.buttons["Start and send"].exists, "nothing started by itself")
    }
}
