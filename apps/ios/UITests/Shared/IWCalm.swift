import XCTest

/// Temporary: what works after a start, thread by thread, and how each way of a menu rests.
@MainActor
final class IWCalm: XCTestCase {
    private var code: Bool { Bundle(for: Self.self).bundleURL.lastPathComponent.contains("MOSSCode") }
    private func run(_ name: String, _ arguments: [String], _ seconds: Double, cut: Int) {
        let app = XCUIApplication(bundleIdentifier: code ? "com.waifucave.moss.code.ios" : "com.waifucave.moss.ios")
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("calm-\(UUID().uuidString)").path
        app.launchArguments = arguments + ["-calmWatch", file, "-calmName", name]
        app.launch()
        Thread.sleep(forTimeInterval: seconds)
        for l in ((try? String(contentsOfFile: file, encoding: .utf8)) ?? "").split(separator: "\n") { print("IW CALM \(name) \(l.prefix(cut))") }
        app.terminate()
    }
    func testBusy() {
        executionTimeAllowance = 900
        for n in 1...2 {
            run("empty-\(n)", ["-emptyPage"], 26, cut: 700)
            if code { run("session-\(n)", ["-screen", "session", "-open", "c2", "-scenario", "quiet", "-stillMotion"], 26, cut: 700) }
            else { run("chat-\(n)", ["-screen", "conversation", "-open", "ember", "-stillMotion"], 26, cut: 700) }
        }
    }
    func testWays() {
        executionTimeAllowance = 1200
        for way in ["plain", "hosted", "nil", "nils", "apart", "glass", "borderless", "system", "fixed", "noanim"] { run("way-" + way, ["-emptyPage", "-menuWay", way, "-stillMotion"], 26, cut: 1400) }
    }
}
