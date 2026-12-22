import XCTest

/// Temporary: the smallest view the system's clipped-text check never gets past.
@MainActor
final class AuditWait: XCTestCase {
    private func scene(_ n: Int) {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "home", "-scenario", "quiet", "-settingsTab", "clip-\(n)", "-stillMotion"]
        app.launch()
        AuditRunner.settle(app, name: "clip", size: nil)
        let start = Date()
        do { try app.performAccessibilityAudit(for: .textClipped) { _ in true } } catch { print("IW wait \(n) \(error.localizedDescription)") }
        print("IW wait scene \(n): \(String(format: "%.1f", Date().timeIntervalSince(start))) s; \(app.staticTexts.allElementsBoundByIndex.map(\.label))")
    }
    func test0() { scene(0) }
    func test1() { scene(1) }
    func test2() { scene(2) }
    func test3() { scene(3) }
    func test4() { scene(4) }
    func test5() { scene(5) }
    func test6() { scene(6) }
    func test7() { scene(7) }
    func test8() { scene(8) }
}
