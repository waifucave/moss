import XCTest

/// The card about a question of macOS with the largest letters: its answers stand under its words, and each is reached by scrolling.
final class QuestionCardUITests: XCTestCase {
    func testEveryAnswerIsReachedWithTheLargestLetters() throws {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation", "-scenario", "macosAsks", "-open", "alpha", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        app.launch()
        let title = app.staticTexts["Answer macOS on Studio?"].firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 30))
        sleep(4)
        XCTAssertTrue(title.isHittable, "it stands from its heading")
        for answer in ["Cancel", "Open", "Always allow", "Not now"] {
            let button = app.buttons[answer].firstMatch
            for _ in 0..<25 where !(button.exists && button.isHittable) {
                let window = app.windows.firstMatch
                window.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.6)).press(forDuration: 0.05, thenDragTo: window.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45)))
                usleep(400_000)
            }
            XCTAssertTrue(button.isHittable && button.isEnabled, "\(answer) is reached")
        }
        app.buttons["Not now"].firstMatch.tap()
        XCTAssertTrue(title.waitForNonExistence(timeout: 10), "answered: the card goes")
    }
}
