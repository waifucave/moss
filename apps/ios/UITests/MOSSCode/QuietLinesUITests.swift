import XCTest

/// MOSS Code's quiet lines in a running session: each is one line that opens in place, and the working line says the request is tried again.
@MainActor
final class QuietLinesUITests: XCTestCase {
    private func text(_ words: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
    }

    func testAMessageToAnotherAgentShowsItsSummary() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "session", "-open", "c3", "-scenario", "quiet", "-sentMessages", "-stillMotion"]
        app.launch()
        XCTAssertTrue(text("Ask how many crates of spring pears are still in the shed", in: app).waitForExistence(timeout: 40))
        XCTAssertTrue(text("Messaged an agent", in: app).exists)
        XCTAssertTrue(text("Ask for the labels", in: app).exists)
        XCTAssertFalse(text("SendMessage", in: app).exists)
    }

    func testTheLinesAndWhatTheyOpen() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "session", "-open", "c1", "-scenario", "quietLines", "-stillMotion"]
        app.launch()
        let connection = app.buttons["connection-problem"], tasks = app.buttons["finished-tasks"]
        XCTAssertTrue(connection.waitForExistence(timeout: 40))
        XCTAssertEqual(connection.label, "Connection problem")
        XCTAssertEqual(tasks.label, "Check the labels on the spring pear harvest failed, 2 tasks completed")
        XCTAssertTrue(text("Compacted session · from 317.8K tokens", in: app).exists)
        XCTAssertEqual(app.descendants(matching: .any)["session-turn-dots"].firstMatch.label, "Request failed · Retrying (3/10)")
        XCTAssertFalse(text("Two labels were missing from crate 4.", in: app).exists)
        XCTAssertGreaterThanOrEqual(connection.frame.height, 34)

        tasks.tap()
        XCTAssertTrue(text("Two labels were missing from crate 4.", in: app).waitForExistence(timeout: 10))
        // The one whose output can still be had opens it; the others are only told.
        let crates = app.buttons["finished-task-crates"]
        XCTAssertTrue(crates.waitForExistence(timeout: 10))
        XCTAssertEqual(crates.label, "Count the empty crates · finished")
        XCTAssertFalse(app.buttons["finished-task-labels"].exists)
        crates.tap()
        let output = app.descendants(matching: .any)["task-output"].firstMatch
        XCTAssertTrue(output.waitForExistence(timeout: 10))
        XCTAssertEqual(output.label, "14 empty crates")
        app.buttons["Done"].firstMatch.tap()
        XCTAssertTrue(output.waitForNonExistence(timeout: 10))
        connection.tap()
        XCTAssertTrue(text("MOSS tried the request again.", in: app).waitForExistence(timeout: 10))
        tasks.tap()
        XCTAssertTrue(text("Two labels were missing from crate 4.", in: app).waitForNonExistence(timeout: 10))
    }
}
