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
    func testCutFace() { part("wf", ["-cut-face"]) }
    func testCutName() { part("wf", ["-cut-name"]) }
    func testCutBell() { part("wf", ["-cut-bell"]) }
    func testCutEdge() { part("wf", ["-cut-edge"]) }
    func testCutHeader() { part("wf", ["-cut-header"]) }
    func testCutTime() { part("wf", ["-cut-time"]) }
    func testCutUser() { part("wf", ["-cut-user"]) }
    func testCutBot() { part("wf", ["-cut-bot"]) }
    func testCutComposer() { part("wf", ["-cut-composer"]) }
    func testCutSoft() { part("wf", ["-cut-soft"]) }
    func testCutHint() { part("wf", ["-cut-hint"]) }
    func testCutMic() { part("wf", ["-cut-mic"]) }
    func testCutPlus() { part("wf", ["-cut-plus"]) }
    func testDraft() { part("wf", ["-draft", "A short note"]) }
    func testTop() { part("wf", ["-scrollTop"]) }
    func testLong() { wait(["-scenario", "visualReply", "-draft", "A short note"], .textClipped, "visualReply draft") }
}
