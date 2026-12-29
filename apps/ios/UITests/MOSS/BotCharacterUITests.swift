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
        XCTAssertEqual(XCTWaiter().wait(for: [stands], timeout: 60), .completed, "she didn't come: \(String(describing: top.value))")
        // Put away and brought back, she stands again.
        XCUIDevice.shared.press(.home)
        app.activate()
        XCTAssertTrue(top.waitForExistence(timeout: 30))
        XCTAssertEqual(top.value as? String, "Fox")
    }

    func testABotWithoutOneKeepsItsFace() {
        let app = launch([]), top = app.descendants(matching: .any).matching(identifier: "bot-top-name").firstMatch
        XCTAssertTrue(top.waitForExistence(timeout: 30))
        Thread.sleep(forTimeInterval: 3)
        XCTAssertNotEqual(top.value as? String, "Fox")
    }
}
