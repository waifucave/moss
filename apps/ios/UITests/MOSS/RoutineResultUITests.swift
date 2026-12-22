import XCTest

final class RoutineResultUITests: XCTestCase {
    func testRoutineReadsAsOneNamedReply() {
        let app = XCUIApplication()
        app.launchArguments = ["-screen", "conversation", "-open", "wren", "-stillMotion"]
        app.launch()
        let replies = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "Morning brief:"))
        XCTAssertTrue(replies.firstMatch.waitForExistence(timeout: 10))
        XCTAssertEqual(replies.count, 1)
        let words = replies.firstMatch.label
        XCTAssertTrue(words.contains("Two updates"))
        XCTAssertTrue(words.contains("The release checks passed."))
        XCTAssertTrue(words.contains("Three new issues need review."))
        XCTAssertTrue(words.contains("weekly report"))
        XCTAssertFalse(words.contains("**"))
        XCTAssertFalse(words.contains("]("))
    }
}
