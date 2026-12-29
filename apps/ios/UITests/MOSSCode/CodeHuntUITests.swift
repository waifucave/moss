import XCTest

/// What a person does in MOSS Code, with the ordinary mishaps: words typed and the page changed under them, a sheet swiped away, a step back.
@MainActor
final class CodeHuntUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")

    /// What the screen held, kept with a failure.
    override func record(_ issue: XCTIssue) {
        var issue = issue
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = "screen at failure"; shot.lifetime = .keepAlways
        issue.add(shot)
        let tree = XCTAttachment(string: app.debugDescription)
        tree.name = "view hierarchy at failure"; tree.lifetime = .keepAlways
        issue.add(tree)
        super.record(issue)
    }
    private func launch(_ arguments: [String]) {
        app.launchArguments = arguments + ["-stillMotion"]
        app.launch()
    }
    /// The box that says `label`, on one line or grown.
    private func box(_ label: String) -> XCUIElement {
        let said = NSPredicate(format: "label == %@", label)
        let tall = app.textViews.matching(said).firstMatch
        return tall.exists ? tall : app.textFields.matching(said).firstMatch
    }

    func testTheStartBoxStaysWithItsWordsWhileAnotherEnvironmentIsRead() {
        launch(["-screen", "home", "-scenario", "codeLayout", "-slowStart"])
        let resting = app.textFields["Message"].firstMatch
        XCTAssertTrue(resting.waitForExistence(timeout: 30))
        resting.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10))
        box("Message").typeText("Read the log")
        let here = app.buttons["Studio"].firstMatch
        XCTAssertTrue(here.waitForExistence(timeout: 10))
        here.tap()
        let other = app.buttons["Notebook"].firstMatch
        XCTAssertTrue(other.waitForExistence(timeout: 10))
        other.tap()
        // The other environment takes three seconds to answer (`-slowStart`): the box is there all along.
        XCTAssertFalse(box("Message").waitForNonExistence(timeout: 2), "the box stays while the other environment is read")
        XCTAssertEqual(box("Message").value as? String, "Read the log")
    }
}
