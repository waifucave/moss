import XCTest

@MainActor
final class BasicReplyUITests: XCTestCase {
    private func launch(_ page: String) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation", "-scenario", "quiet", "-open", "alpha", "-settingsTab", "basic-" + page, "-stillMotion"]
        app.launch()
        return app
    }
    func testUnreadableReplyKeepsItsWords() {
        let app = launch("reply-read")
        for words in ["**The 9:40 train**", "Coach 4, seats 31 and 32.", "Are the seats together?", "side by side"] {
            XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch.waitForExistence(timeout: 20), words)
        }
    }

    /// A bot asks with a question card since 2026-12-24; choices in an older reply are read as its words.
    func testChoicesOfAnOlderReplyAreItsWords() {
        let app = launch("choices")
        for words in ["Before lunch", "After 3 pm", "Friday instead"] { XCTAssertTrue(app.staticTexts["• " + words].waitForExistence(timeout: 20), words) }
        XCTAssertFalse(app.buttons["Before lunch"].exists)
    }
    func testOneTapOpensThePairedSessionInAChat() {
        let app = launch("session")
        let session = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Move the settings page")).firstMatch
        XCTAssertTrue(session.waitForExistence(timeout: 20))
        session.tap()
        XCTAssertTrue(app.staticTexts["Move the settings page to the new form"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.buttons["Done"].exists)
    }
    /// Photos stand side by side, and a swipe brings the last one in.
    func testPhotosAreSwipedThrough() {
        let app = launch("photos")
        let first = app.buttons["Harbour house, 1 of 3, Two rooms, right at the water"], last = app.buttons["Dune cabin, 3 of 3"]
        XCTAssertTrue(first.waitForExistence(timeout: 20))
        XCTAssertTrue(first.isHittable)
        let before = first.frame, page = app.windows.firstMatch.frame
        // Swiped at the place the first stood: the first itself is out of sight after one.
        let row = app.windows.firstMatch.coordinate(withNormalizedOffset: .zero)
        for _ in 0..<2 {
            row.withOffset(CGVector(dx: page.maxX - 60, dy: before.midY)).press(forDuration: 0.05, thenDragTo: row.withOffset(CGVector(dx: 60, dy: before.midY)))
        }
        // One swipe more than there are photos answers nothing.
        XCTAssertFalse(app.descendants(matching: .any).matching(identifier: "reply-thread").firstMatch.waitForExistence(timeout: 2))
        XCTAssertFalse(app.buttons["Cancel reply"].exists)
        XCTAssertTrue(last.wait(for: \.isHittable, toEqual: true, timeout: 6))
        XCTAssertLessThan(first.frame.minX, before.minX)
        XCTAssertLessThanOrEqual(last.frame.maxX, page.maxX + 1)
    }
}
