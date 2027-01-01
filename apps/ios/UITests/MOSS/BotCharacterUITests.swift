import XCTest

/// A bot's character at the top of its chat, in the whole app: she stands there, and the bot's other places show her picture. Each picture is attached.
@MainActor
final class BotCharacterUITests: XCTestCase {
    private func launch(_ extra: [String]) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation", "-scenario", "quiet"] + extra
        app.launch()
        return app
    }

    func testABotWithACharacterShowsHerAtTheTopOfItsChat() {
        let app = launch(["-character"]), top = app.descendants(matching: .any).matching(identifier: "bot-top-name").firstMatch
        XCTAssertTrue(top.waitForExistence(timeout: 30))
        let stands = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", "Fox"), object: top)
        // (The app itself waits 65 s for her page.)
        XCTAssertEqual(XCTWaiter().wait(for: [stands], timeout: 80), .completed, "she didn't come: \(String(describing: top.value))")
        // Put away and brought back, she stands again.
        XCUIDevice.shared.press(.home)
        app.activate()
        XCTAssertTrue(top.waitForExistence(timeout: 30))
        XCTAssertEqual(top.value as? String, "Fox")
    }

    /// She stands at the top while the card of the computer her bot uses stands at the foot: both whole, and a press reaches each.
    func testSheAndTheComputersCardShareTheChat() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation", "-scenario", "computer", "-open", "ember", "-character"]
        app.launch()
        let card = app.buttons["computer-card"].firstMatch, top = app.descendants(matching: .any).matching(identifier: "bot-top-name").firstMatch
        func stands(_ when: String) {
            XCTAssertEqual(XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", "Fox"), object: top)], timeout: 80), .completed, "\(when): she isn't there: \(String(describing: top.value))")
        }
        XCTAssertTrue(card.waitForExistence(timeout: 60), app.debugDescription)
        stands("beside the card")
        XCTAssertGreaterThan(card.frame.minY, top.frame.maxY, "the card lies under the bot's name")
        XCTAssertLessThan(card.frame.maxY, app.frame.maxY)
        XCTAssertTrue(card.isHittable && top.isHittable)
        card.tap()
        XCTAssertTrue(app.buttons["screen-take-over"].firstMatch.waitForExistence(timeout: 30))
        app.buttons["bot-screen-done"].firstMatch.tap()
        stands("after the computer's page")
    }

    func testABotWithoutOneKeepsItsFace() {
        let app = launch([]), top = app.descendants(matching: .any).matching(identifier: "bot-top-name").firstMatch
        XCTAssertTrue(top.waitForExistence(timeout: 30))
        Thread.sleep(forTimeInterval: 3)
        XCTAssertNotEqual(top.value as? String, "Fox")
    }
}
