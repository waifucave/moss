import XCTest

/// The app a person runs, on the runner's engine (EngineTests/harness): paired by the code typed in, its bot sends a message with a connector's page, the
/// page is drawn under the words, and a touch of its button tells the bot. The page tries it with no touch first, and is refused.
@MainActor
final class ConnectorPageOnEngineUITests: XCTestCase {
    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }

    private struct Stopped: Error {}

    // A failed assertion, tap or wait records its own issue. Leave XCTest's
    // exception-based stopping off and unwind the async test through Swift.
    private func stopIfFailed() throws {
        guard testRun?.totalFailureCount == 0 else { throw Stopped() }
    }

    private func checked<T>(_ step: () -> T) throws -> T {
        let result = step()
        try stopIfFailed()
        return result
    }

    /// Whether the cursor comes within 30 seconds. On a busy Mac XCTest can take longer than that for one look: what it saw then still counts.
    private func cursor(in field: XCUIElement) async throws -> Bool {
        let end = Date(timeIntervalSinceNow: 30)
        while Date() < end {
            if try checked({ field.exists && field.value(forKey: "hasKeyboardFocus") as? Bool == true }) { return true }
            try await Task.sleep(for: .milliseconds(200))
        }
        return false
    }

    func testABotsMessageWithAConnectorsPageIsDrawnAndItsButtonTellsTheBot() async throws {
        guard ProcessInfo.processInfo.environment["MOSS_IW_ENGINE"] == "1" else { throw XCTSkip("no engine on this machine (MOSS_IW_ENGINE=1)") }
        continueAfterFailure = true
        let harness = Harness()
        try await harness.open()
        defer { harness.close() }
        let bot = try await harness.run("makeBot", ["name": "Alpha"]) as? [String: Any]
        let session = try XCTUnwrap(bot?["mainSession"] as? String)
        let begun = try await harness.run("begin") as? [String: Any]
        let pairing = try XCTUnwrap(begun?["pairingId"] as? String)

        // (Nothing of the screen is said on a failure until the code is off it.)
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        try checked { app.launch() }
        let start = app.buttons["Get started"]
        try checked { XCTAssertTrue(start.waitForExistence(timeout: 90), "the welcome") }
        try checked { start.tap() }
        let enter = app.buttons["Enter a code"]
        try checked { XCTAssertTrue(enter.waitForExistence(timeout: 20), "the way to type the code") }
        try checked { enter.tap() }
        let field = app.secureTextFields["pair-entry"]
        try checked { XCTAssertTrue(field.wait(for: \.isHittable, toEqual: true, timeout: 20), "the code's field") }
        // A person types once the cursor stands in the field, and taps again when it has gone: on a busy Mac the system's keyboard program can answer
        // too late, and then the system itself takes the cursor back. That is said here; `DaybreakUITests` allows the page one tap only.
        try checked { field.tap() }
        if try await !cursor(in: field) {
            print("IW the code's field: no cursor after the first tap, tapped again")
            try checked { field.tap() }
            let there = try await cursor(in: field)
            try checked { XCTAssertTrue(there, "the cursor in the code's field") }
        }
        let code = try XCTUnwrap(begun?["qr"] as? String)
        try checked { field.typeText(code) }
        try checked { app.buttons["Join"].firstMatch.tap() }
        let response = try await harness.run("words", ["pairingId": pairing]) as? [String]
        let words = try XCTUnwrap(response)
        let shown = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "The four words: \(words.joined(separator: ", "))")).firstMatch
        try checked { XCTAssertTrue(shown.waitForExistence(timeout: 30), "the engine's own four words") }
        _ = try await harness.run("confirm", ["pairingId": pairing, "words": words])
        let ask = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Don’t Allow"]

        // Once on this phone, before anything can be sent.
        let agree = app.buttons["Agree and continue"]
        try checked { XCTAssertTrue(agree.waitForExistence(timeout: 90), app.debugDescription) }
        if try checked({ ask.exists }) { try checked { ask.tap() } }
        // The opening lies over it for a moment and takes what is pressed.
        for _ in 0..<10 where try checked({ agree.exists }) { try checked { agree.tap() }; try await Task.sleep(for: .seconds(1)) }
        let name = element(app, "bot-top-name")
        try checked { XCTAssertTrue(name.waitForExistence(timeout: 90), app.debugDescription) }
        if try checked({ ask.exists }) { try checked { ask.tap() } }
        if try checked({ name.label }) != "Alpha" {
            try checked { app.buttons["Open the side panel"].firstMatch.tap() }
            let id = try XCTUnwrap(bot?["id"] as? String)
            let row = element(app, "rail-bot-\(id)")
            try checked { XCTAssertTrue(row.waitForExistence(timeout: 20), app.debugDescription) }
            try checked { row.tap() }
        }
        print("IW page: paired, with the bot's conversation open")

        try await harness.run("appSend", ["session": session, "text": "show me the page"])
        try checked { XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Here is the page.")).firstMatch.waitForExistence(timeout: 60), app.debugDescription) }
        let page = app.webViews.firstMatch
        func says(_ text: String) -> XCUIElement { page.descendants(matching: .any).matching(NSPredicate(format: "label == %@", text)).firstMatch }
        // The system's part first (its web view's own programs), then ours: the page's start and what it says go to the engine and back.
        let began = Date()
        try checked { XCTAssertTrue(element(app, "connector-page-up").waitForExistence(timeout: 120), "the system's web view didn't start: \(app.debugDescription)") }
        let up = Date()
        try checked { XCTAssertTrue(says("by itself refused").waitForExistence(timeout: 40), app.debugDescription) }
        print("IW page: the system's web view up after \(Int(up.timeIntervalSince(began))) s, the page drawn and refused \(Int(Date().timeIntervalSince(up))) s later")
        try checked { XCTAssertTrue(app.staticTexts["walks"].firstMatch.exists, "nobody says whose page it is") }
        var told = try await harness.run("pageTold") as? Int
        try checked { XCTAssertEqual(told, 0) }
        try checked { page.buttons["Tell the bot"].firstMatch.tap() }
        try checked { XCTAssertTrue(says("pressed told").waitForExistence(timeout: 30), app.debugDescription) }
        for _ in 0..<100 where told != 1 { try await Task.sleep(for: .milliseconds(200)); told = try await harness.run("pageTold") as? Int }
        try checked { XCTAssertEqual(told, 1, "the press reached the bot, once") }
        // What only the bot is told isn't in its chat: the page's words to it neither.
        let toldWords = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "the person pressed the page")).firstMatch
        try checked { XCTAssertFalse(toldWords.waitForExistence(timeout: 3), "the page's words to the bot stand in its chat") }
        try XCUIScreen.main.screenshot().pngRepresentation.write(to: FileManager.default.temporaryDirectory.appendingPathComponent("moss-engine-page.png"), options: .atomic)
        print("IW page: drawn, refused by itself, and after the touch the bot was told once")
    }
}
