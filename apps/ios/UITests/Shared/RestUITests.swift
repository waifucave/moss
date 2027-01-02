import XCTest

/// A page nobody touches rests: it uses next to nothing of the processor, and nothing on it keeps moving, before its menu was open and after. An empty page
/// with a menu stands beside them, for what the simulator does by itself.
@MainActor
final class RestUITests: XCTestCase {
    private var code: Bool { Bundle(for: Self.self).bundleURL.lastPathComponent.contains("MOSSCode") }

    /// What the app says of each ten seconds since its start.
    private func says(_ app: XCUIApplication) -> [String] { app.descendants(matching: .any)["rest-watch"].firstMatch.label.split(separator: "\n").map(String.init) }
    private func cpu(_ said: String) -> Double { Double(said.split(separator: "%").first?.split(separator: "=").last ?? "") ?? -1 }

    private func rests(_ name: String, _ arguments: [String], menu: String, held: Bool = false) {
        let app = XCUIApplication(bundleIdentifier: code ? "com.waifucave.moss.code.ios" : "com.waifucave.moss.ios")
        app.launchArguments = arguments + ["-restWatch"]
        app.launch()
        let open = app.buttons[menu].firstMatch
        XCTAssertTrue(open.waitForExistence(timeout: 40), name)
        Thread.sleep(forTimeInterval: 25)
        let before = says(app)
        let began = Date()
        if held { open.press(forDuration: 0.8) } else { open.tap() }
        _ = open.exists
        let opened = Date().timeIntervalSince(began)
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.92)).tap()
        _ = open.exists
        let closed = Date().timeIntervalSince(began) - opened
        Thread.sleep(forTimeInterval: 25)
        let after = says(app)
        print("IW REST \(code ? "code" : "moss") \(name): menu open \(String(format: "%.1f", opened)) s, closed \(String(format: "%.1f", closed)) s")
        for (n, said) in after.enumerated() { print("IW REST \(code ? "code" : "moss") \(name) \(n < before.count ? "before" : n == after.count - 1 ? "after" : "menu") \(n): \(said.prefix(160))") }
        XCTAssertGreaterThanOrEqual(cpu(before.last ?? ""), 0, "\(name) said nothing")
        XCTAssertGreaterThan(after.count, before.count, name)
        app.terminate()
    }

    func testAnEmptyPage() { rests("empty", ["-emptyPage"], menu: "empty-menu") }
    /// How long the app takes to rest with its menu open: an empty page's with one part more of what the sessions' list has, and the list's own.
    func testHowLongAnOpenMenuTakesToRest() throws {
        try XCTSkipUnless(code, "a menu of MOSS Code")
        var pages = ["", "within", "tall", "keys", "drawings", "neighbour", "order"].map { ($0, ["-emptyPage", "-menuPart", $0], "empty-menu") }
        pages += [("the list, quiet", ["-screen", "sessions", "-scenario", "quiet", "-stillMotion"], "sessions-more")]
        for (name, arguments, menu) in pages {
            let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
            app.launchArguments = arguments + ["-restWatch"]
            app.launch()
            let open = app.buttons[menu].firstMatch
            XCTAssertTrue(open.waitForExistence(timeout: 40), name)
            Thread.sleep(forTimeInterval: 6)
            let began = Date()
            open.tap()
            print("IW REST menu \(name.isEmpty ? "plain" : name): rests after \(String(format: "%.1f", Date().timeIntervalSince(began))) s")
            app.terminate()
        }
    }
    /// The list's menu comes to rest while it stands open, and the page under it once it is closed. (One that never does is waited for 60 s each time.)
    func testTheListsMenuComesToRest() throws {
        try XCTSkipUnless(code, "the list of sessions: MOSS Code has it")
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "sessions", "-scenario", "quiet", "-stillMotion"]
        app.launch()
        let open = app.buttons["sessions-more"].firstMatch
        XCTAssertTrue(open.waitForExistence(timeout: 40))
        XCTAssertEqual(open.label, "Session list actions")
        let began = Date()
        open.tap()
        XCTAssertTrue(app.buttons["Settings"].firstMatch.waitForExistence(timeout: 10))
        let opened = Date().timeIntervalSince(began)
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.92)).tap()
        _ = open.exists
        let closed = Date().timeIntervalSince(began) - opened
        print("IW REST menu of the list: open \(String(format: "%.1f", opened)) s, closed \(String(format: "%.1f", closed)) s, button \(open.frame)")
        XCTAssertLessThan(opened, 45, "it never rested while the menu was open")
        XCTAssertLessThan(closed, 45, "it never rested after the menu was closed")
    }
    /// The first menu a row of Settings opens in a launch rests while it stands open: nothing of the page is laid out or drawn, and none of the system's own
    /// animations goes on. Counted by the app itself (`CalmWatch`): a look at it from here would wait for the rest that is asked about.
    func testARowsMenuRestsWhileItIsOpen() {
        let app = XCUIApplication(bundleIdentifier: code ? "com.waifucave.moss.code.ios" : "com.waifucave.moss.ios")
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("calm-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: file) }
        app.launchArguments = ["-screen", "settings", "-scenario", "quiet", "-settingsTab", "plugins|mcp-notes", "-stillMotion", "-calmWatch", file.path]
        app.launch()
        let open = app.buttons["Search"].firstMatch
        XCTAssertTrue(open.waitForExistence(timeout: 40))
        open.tap()
        Thread.sleep(forTimeInterval: 8)
        let said = ((try? String(contentsOf: file, encoding: .utf8)) ?? "").split(separator: "\n").suffix(3)
        XCTAssertTrue(app.buttons["Always block"].firstMatch.exists, "the menu is open")
        XCTAssertEqual(said.count, 3)
        for second in said { XCTAssertTrue(second.contains(" open=0"), String(second.prefix(300))) }
        // (A list may still set its rows once.)
        XCTAssertTrue(said.contains { $0.contains("layouts=0 changes=0 asks=0 adds=0 open=0") }, said.map { String($0.prefix(300)) }.joined(separator: "\n"))
        app.terminate()
    }
    func testTheList() throws {
        try XCTSkipUnless(code, "the list of sessions: MOSS Code has it")
        rests("list", ["-screen", "sessions", "-scenario", "work"], menu: "sessions-more")
    }
    func testAnOpenOne() throws {
        try XCTSkipUnless(code, "an open session: MOSS Code has it")
        rests("session", ["-screen", "session", "-open", "c2", "-scenario", "quiet"], menu: "session-more")
    }

    /// How many times the faces were drawn in ten seconds.
    private func faces(_ said: String) -> Int { said.range(of: "faces=").flatMap { Int(said[$0.upperBound...].prefix { $0.isNumber }) } ?? -1 }

    /// What a bot's living face costs in its chat, with the side panel open, and held still.
    func testWhatTheFacesCost() throws {
        try XCTSkipIf(code, "a bot's face: MOSS has it")
        for (name, arguments) in [("chat", ["-screen", "conversation", "-open", "alpha", "-scenario", "quiet"]), ("panel", ["-screen", "home", "-rail"]),
                                  ("chat, still", ["-screen", "conversation", "-open", "alpha", "-scenario", "quiet", "-stillMotion"])] {
            let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
            app.launchArguments = arguments + ["-restWatch"]
            app.launch()
            XCTAssertTrue(app.descendants(matching: .any)["rest-watch"].firstMatch.waitForExistence(timeout: 40), name)
            Thread.sleep(forTimeInterval: 53)
            for (n, said) in says(app).enumerated() { print("IW REST moss \(name) \(n): \(said.prefix(60))") }
            app.terminate()
        }
    }

    /// A bot's face lives where it is seen. Under Settings it isn't.
    func testABotUnderSettings() throws {
        try XCTSkipIf(code, "a bot's face: MOSS has it")
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "settings", "-scenario", "quiet", "-restWatch"]
        app.launch()
        XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 40))
        Thread.sleep(forTimeInterval: 45)
        app.buttons["Close"].firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Settings"].waitForNonExistence(timeout: 10))
        for (n, said) in says(app).enumerated() { print("IW REST moss under settings \(n): \(said.prefix(60))") }
        Thread.sleep(forTimeInterval: 22)
        for (n, said) in says(app).enumerated() { print("IW REST moss under settings, then seen \(n): \(said.prefix(60))") }
        let all = says(app)
        XCTAssertGreaterThan(all.count, 5)
        // (The first tens of seconds are the app's start and Settings coming up; the last ones are the chat again.)
        if all.count > 5 {
            XCTAssertEqual(faces(all[3]), 0, "under Settings no face is drawn")
            XCTAssertGreaterThan(faces(all[all.count - 1]), 100, "seen again, it moves")
        }
    }
}
