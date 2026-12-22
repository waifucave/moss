import XCTest

/// Temporary: which check of the audit never ends on the visual reply, and on which of its parts. Goes with its answer.
@MainActor
final class AuditWait: XCTestCase {
    private func wait(_ args: [String], _ types: XCUIAccessibilityAuditType, _ word: String) {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation"] + args + ["-stillMotion"]
        app.launch()
        AuditRunner.settle(app, name: word, size: nil)
        print("IW wait \(word) starts"); fflush(stdout)
        let start = Date()
        var found: [String] = []
        do { try app.performAccessibilityAudit(for: types) { found.append($0.compactDescription); return true } }
        catch { print("IW wait \(word) \(error.localizedDescription)") }
        print("IW wait \(word): \(String(format: "%.1f", Date().timeIntervalSince(start))) s, \(found.count) found"); fflush(stdout)
    }
    private func part(_ page: String, _ more: [String] = []) {
        wait(["-scenario", "quiet", "-open", "alpha", "-settingsTab", "catalogue-" + page] + more, .textClipped, page + more.joined())
    }
    func testA() { part("wa") }
    func testA1Flat() { part("wa", ["-waitFlat"]) }
    func testA2Bare() { part("wa", ["-waitBare"]) }
    func testB() { part("wb") }
    func testC() { part("wc") }
    func testD() { part("wd") }
    func testE() { part("we") }
    func testF() { part("wf") }
    func testG() { part("report") }
    func testH() { part("charts") }
    func testI() { part("choices") }
    func testJ() { part("fields") }
}
