import XCTest

/// MOSS Code's quiet lines in a running session: each is one line that opens in place, and the working line says the request is tried again.
@MainActor
final class QuietLinesUITests: XCTestCase {
    private func text(_ words: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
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
        XCTAssertTrue(text("Count the empty crates · finished", in: app).exists)
        connection.tap()
        XCTAssertTrue(text("MOSS tried the request again.", in: app).waitForExistence(timeout: 10))
        tasks.tap()
        XCTAssertTrue(text("Two labels were missing from crate 4.", in: app).waitForNonExistence(timeout: 10))
    }
}
