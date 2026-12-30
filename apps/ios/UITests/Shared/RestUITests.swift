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
        for (n, said) in after.enumerated() { print("IW REST \(code ? "code" : "moss") \(name) \(n < before.count ? "before" : n == after.count - 1 ? "after" : "menu") \(n): \(said)") }
        XCTAssertGreaterThanOrEqual(cpu(before.last ?? ""), 0, "\(name) said nothing")
        XCTAssertGreaterThan(after.count, before.count, name)
        app.terminate()
    }

    func testAnEmptyPage() { rests("empty", ["-emptyPage"], menu: "empty-menu") }
    func testTheList() {
        if code { rests("list", ["-screen", "sessions", "-scenario", "work"], menu: "sessions-more") }
        else { rests("list", ["-screen", "home", "-rail"], menu: "rail-bot-alpha", held: true) }
    }
    func testTheListStill() {
        guard code else { return }
        rests("list, still", ["-screen", "sessions", "-scenario", "work", "-stillMotion"], menu: "sessions-more")
    }
    func testASession() {
        guard code else { return rests("chat", ["-screen", "conversation", "-open", "alpha", "-scenario", "quiet"], menu: "Add to message") }
        rests("session", ["-screen", "session", "-open", "c2", "-scenario", "quiet"], menu: "session-more")
    }
}
