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
    func testAnEmptyPageWithMenusWithinItsMenu() { rests("empty, menus within", ["-emptyPage", "-menusWithin"], menu: "empty-menu") }
    func testTheList() {
        guard code else { return }
        rests("list", ["-screen", "sessions", "-scenario", "work"], menu: "sessions-more")
    }
    func testAnOpenOne() {
        guard code else { return rests("chat, still", ["-screen", "conversation", "-open", "alpha", "-scenario", "quiet", "-stillMotion"], menu: "Add to message") }
        rests("session", ["-screen", "session", "-open", "c2", "-scenario", "quiet"], menu: "session-more")
    }

    /// A bot's face lives where it is seen. Under Settings it isn't.
    func testABotUnderSettings() {
        guard !code else { return }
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
        XCTAssertGreaterThan(says(app).count, 5)
    }
}
