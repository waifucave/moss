import XCTest

/// Temporary: which check of the audit never ends on the visual reply, and on which of its parts. Goes with its answer.
@MainActor
final class AuditWait: XCTestCase {
    private func wait(_ args: [String], _ types: XCUIAccessibilityAuditType, _ word: String) {
        executionTimeAllowance = 60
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
    private let all: XCUIAccessibilityAuditType = [.sufficientElementDescription, .hitRegion, .contrast, .textClipped, .trait]
    private let reply = ["-scenario", "visualReply"]
    func test1Hit() { wait(reply, .hitRegion, "hit") }
    func test2Contrast() { wait(reply, .contrast, "contrast") }
    func test3Clipped() { wait(reply, .textClipped, "clipped") }
    func test4Description() { wait(reply, [.sufficientElementDescription, .trait], "description") }
    func test5AtTheTip() { wait(reply + ["-scrollTo", "v4"], all, "tip") }
    func test6AtTheFallback() { wait(reply + ["-scrollTo", "v6"], all, "fallback") }
    func test7Fields() { wait(["-scenario", "quiet", "-open", "alpha", "-settingsTab", "catalogue-fields"], all, "fields") }
    func test8Choices() { wait(["-scenario", "quiet", "-open", "alpha", "-settingsTab", "catalogue-choices"], all, "choices") }
}
