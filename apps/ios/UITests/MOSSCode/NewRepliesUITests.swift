import XCTest

/// What came in a coding session since the person last saw it: counted on the way down, and marked in the conversation.
final class NewRepliesUITests: XCTestCase {
    func testTheWayDownCountsWhatIsNewAndGoesToItsBeginning() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "session", "-open", "c1", "-scenario", "newReplies", "-scrollTo", "c1#2", "-stillMotion"]
        app.launch()
        let down = app.buttons["jump-to-end"]
        XCTAssertTrue(down.waitForExistence(timeout: 20))
        XCTAssertEqual(down.label, "2 new replies")
        down.tap()
        let line = app.descendants(matching: .any)["new-line"].firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 10))
        XCTAssertTrue(line.isHittable, "the line over the first new answer is on the screen")
        let read = expectation(for: NSPredicate { _, _ in !down.exists || down.label == "Thinking, go to the end" }, evaluatedWith: nil)
        wait(for: [read], timeout: 10)
    }
}
