import XCTest

/// The app a person runs, on the runner's engine (EngineTests/harness): paired by the code typed in, its bot sends a message with a connector's page, the
/// page is drawn under the words, and a touch of its button tells the bot. The page tries it with no touch first, and is refused.
@MainActor
final class ConnectorPageOnEngineUITests: XCTestCase {
    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }

    func testABotsMessageWithAConnectorsPageIsDrawnAndItsButtonTellsTheBot() async throws {
        guard ProcessInfo.processInfo.environment["MOSS_IW_ENGINE"] == "1" else { throw XCTSkip("no engine on this machine (MOSS_IW_ENGINE=1)") }
        continueAfterFailure = false
        let harness = Harness()
        try await harness.open()
        defer { harness.close() }
        let bot = try await harness.run("makeBot", ["name": "Alpha"]) as! [String: Any], session = bot["mainSession"] as! String
        let begun = try await harness.run("begin") as! [String: Any], pairing = begun["pairingId"] as! String

        // (Nothing of the screen is said on a failure until the code is off it.)
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launch()
        let start = app.buttons["Get started"]
        XCTAssertTrue(start.waitForExistence(timeout: 90), "the welcome")
        start.tap()
        let enter = app.buttons["Enter a code"]
        XCTAssertTrue(enter.waitForExistence(timeout: 20), "the way to type the code")
        enter.tap()
        let field = app.secureTextFields["pair-entry"]
        XCTAssertTrue(field.wait(for: \.isHittable, toEqual: true, timeout: 20), "the code's field")
        field.tap()
        // A person types once the cursor stands in the field. On a busy Mac it comes late, and what is typed before is lost or refused.
        let writes = expectation(for: NSPredicate(format: "hasKeyboardFocus == true"), evaluatedWith: field)
        await fulfillment(of: [writes], timeout: 30)
        field.typeText(begun["qr"] as! String)
        app.buttons["Join"].firstMatch.tap()
        let words = try await harness.run("words", ["pairingId": pairing]) as! [String]
        let shown = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "The four words: \(words.joined(separator: ", "))")).firstMatch
        XCTAssertTrue(shown.waitForExistence(timeout: 30), "the engine's own four words")
        _ = try await harness.run("confirm", ["pairingId": pairing, "words": words])
        let ask = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Don’t Allow"]

        let name = element(app, "bot-top-name")
        XCTAssertTrue(name.waitForExistence(timeout: 90), app.debugDescription)
        if ask.exists { ask.tap() }
        if name.label != "Alpha" {
            app.buttons["Open the side panel"].firstMatch.tap()
            let row = element(app, "rail-bot-\(bot["id"] as! String)")
            XCTAssertTrue(row.waitForExistence(timeout: 20), app.debugDescription)
            row.tap()
        }
        print("IW page: paired, with the bot's conversation open")

        try await harness.run("appSend", ["session": session, "text": "show me the page"])
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Here is the page.")).firstMatch.waitForExistence(timeout: 60), app.debugDescription)
        let page = app.webViews.firstMatch
        func says(_ text: String) -> XCUIElement { page.descendants(matching: .any).matching(NSPredicate(format: "label == %@", text)).firstMatch }
        // The system's part first (its web view's own programs), then ours: the page's start and what it says go to the engine and back.
        let began = Date()
        XCTAssertTrue(element(app, "connector-page-up").waitForExistence(timeout: 120), "the system's web view didn't start: \(app.debugDescription)")
        let up = Date()
        XCTAssertTrue(says("by itself refused").waitForExistence(timeout: 40), app.debugDescription)
        print("IW page: the system's web view up after \(Int(up.timeIntervalSince(began))) s, the page drawn and refused \(Int(Date().timeIntervalSince(up))) s later")
        XCTAssertTrue(app.staticTexts["walks"].firstMatch.exists, "nobody says whose page it is")
        var told = try await harness.run("pageTold") as? Int
        XCTAssertEqual(told, 0)
        page.buttons["Tell the bot"].firstMatch.tap()
        XCTAssertTrue(says("pressed told").waitForExistence(timeout: 30), app.debugDescription)
        for _ in 0..<100 where told != 1 { try await Task.sleep(for: .milliseconds(200)); told = try await harness.run("pageTold") as? Int }
        XCTAssertEqual(told, 1, "the press reached the bot, once")
        // What only the bot is told isn't in its chat: the page's words to it neither.
        let toldWords = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "the person pressed the page")).firstMatch
        XCTAssertFalse(toldWords.waitForExistence(timeout: 3), "the page's words to the bot stand in its chat")
        try XCUIScreen.main.screenshot().pngRepresentation.write(to: FileManager.default.temporaryDirectory.appendingPathComponent("moss-engine-page.png"), options: .atomic)
        print("IW page: drawn, refused by itself, and after the touch the bot was told once")
    }
}
