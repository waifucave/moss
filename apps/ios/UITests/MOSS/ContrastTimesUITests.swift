import XCTest

/// Try branch only: how long the contrast check alone takes on the screen it sometimes doesn't finish on, and on its neighbours, all on one runner.
@MainActor
final class ContrastTimesUITests: XCTestCase {
    func testTimes() throws {
        let big = AuditRunner.largest
        let composer = ["-screen", "conversation", "-draft", "A short note"]
        let of: [(String, [String], String?)] = [
            ("composer", composer, big),
            ("no draft", ["-screen", "conversation"], big),
            ("dark", composer + ["-dark"], big),
            ("no card", ["-screen", "conversation", "-scenario", "quiet", "-open", "alpha", "-draft", "A short note"], big),
            ("another card", ["-screen", "conversation", "-scenario", "appAccess", "-draft", "A short note"], big),
            ("invented card", ["-screen", "conversation", "-scenario", "inventedCard", "-draft", "A short note"], big),
            ("failed send", ["-screen", "conversation", "-scenario", "sendFails"], big),
            ("scrolled up", composer + ["-scrollBy", "-300"], big),
            ("one size down", composer, "UICTContentSizeCategoryAccessibilityXXL"),
            ("two sizes down", composer, "UICTContentSizeCategoryAccessibilityXL"),
            ("default size", composer, nil),
            ("composer again", composer, big),
        ]
        continueAfterFailure = true
        for (name, args, size) in of {
            let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
            app.launchArguments = args + ["-stillMotion"] + (size.map { ["-UIPreferredContentSizeCategoryName", $0] } ?? [])
            app.launch()
            _ = app.wait(for: .runningForeground, timeout: 30)
            Thread.sleep(forTimeInterval: 4)
            let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            shot.name = name; shot.lifetime = .keepAlways; add(shot)
            let start = Date()
            var found = 0
            let ended: Void? = try? app.performAccessibilityAudit(for: .contrast) { _ in found += 1; return true }
            print("IW contrast \(name): \(String(format: "%.1f", Date().timeIntervalSince(start))) s, \(found) found, \(ended == nil ? "NOT FINISHED" : "finished")")
            app.terminate()
        }
    }
}
