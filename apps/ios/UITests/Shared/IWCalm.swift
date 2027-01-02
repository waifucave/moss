import XCTest

/// Temporary: the frames of a session's earlier pages (taken out again).
@MainActor
final class IWCalm: XCTestCase {
    func testEarlier() {
        executionTimeAllowance = 600
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        for n in 1...6 {
            let pages = FileManager.default.temporaryDirectory.appendingPathComponent("pages-\(UUID().uuidString)")
            app.launchArguments = ["-screen", "session", "-open", "c1", "-scenario", "botStepsLong", "-messages", "240", "-numbered", "YES", "-paged", "YES", "-earlierByItself", "3", "-pageTimesFile", pages.path]
            app.launch()
            func lines() -> [Substring] { ((try? String(contentsOf: pages, encoding: .utf8)) ?? "").split(separator: "\n") }
            for _ in 0..<60 where lines().count < 3 { Thread.sleep(forTimeInterval: 1) }
            app.terminate()
            for line in lines() { print("IW EARLIER \(n) \(line)") }
        }
    }
}
