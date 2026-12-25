import XCTest

/// Trial only: how the bot's bar behind an open thread is taken out of reach.
@MainActor
final class BehindTrialUITests: XCTestCase {
    func testWays() {
        for way in ["none", "hidden", "always", "anew", "part", "clear", "faint", "uikit"] {
            let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
            app.launchArguments = ["-screen", "conversation", "-open", "ember", "-stillMotion", "-behindTrial", way]
            app.launch()
            let line = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Reply to: '")).firstMatch
            guard line.waitForExistence(timeout: 40) else { print("IW TRIAL \(way) no line"); continue }
            Thread.sleep(forTimeInterval: 2)
            func seen() -> String { "name \(app.descendants(matching: .any)["bot-top-name"].exists) bell \(app.buttons["bell"].exists) drawer \(app.buttons["drawer-open"].exists)" }
            print("IW TRIAL \(way) before: \(seen())")
            line.tap()
            _ = app.descendants(matching: .any).matching(identifier: "reply-thread").firstMatch.waitForExistence(timeout: 10)
            print("IW TRIAL \(way) open at once: \(seen())")
            Thread.sleep(forTimeInterval: 3)
            print("IW TRIAL \(way) open after 3 s: \(seen())")
            app.buttons["Close thread"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.1)).tap()
            Thread.sleep(forTimeInterval: 2)
            print("IW TRIAL \(way) closed again: \(seen())")
        }
    }
}
