import XCTest
/// Temporary: what the short film shows.
@MainActor final class PlusMenuFilm: XCTestCase {
    func testFilm() {
        let code = Bundle(for: Self.self).bundleURL.lastPathComponent.contains("MOSSCode")
        let app = XCUIApplication(bundleIdentifier: code ? "com.waifucave.moss.code.ios" : "com.waifucave.moss.ios")
        app.launchArguments = code ? ["-screen", "session", "-open", "c2", "-scenario", "composerControls"] : ["-screen", "conversation"]
        app.launch()
        let bar = app.descendants(matching: .any).matching(identifier: "chrome-composer").firstMatch
        XCTAssertTrue(bar.waitForExistence(timeout: 30))
        (bar.textViews.firstMatch.exists ? bar.textViews.firstMatch : bar.textFields.firstMatch).tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10))
        app.typeText("Draft a note")
        for pick in [false, true, false] {
            Thread.sleep(forTimeInterval: 1)
            app.buttons["Add to message"].tap()
            Thread.sleep(forTimeInterval: 2)
            if pick {
                app.buttons[code ? "Plan" : "Plugins"].tap()
                if !code { Thread.sleep(forTimeInterval: 1.5); app.buttons["Daily summary"].tap() }
            } else { app.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.25)).tap() }
        }
        Thread.sleep(forTimeInterval: 1)
        app.typeText(" for Monday")
        Thread.sleep(forTimeInterval: 1.5)
    }

    func testWatch() {
        for typing in [false, true] {
            let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
            app.launchArguments = ["-screen", "conversation", "-stillMotion"]
            app.launch()
            let bar = app.descendants(matching: .any).matching(identifier: "chrome-composer").firstMatch
            XCTAssertTrue(bar.waitForExistence(timeout: 30))
            if typing { (bar.textViews.firstMatch.exists ? bar.textViews.firstMatch : bar.textFields.firstMatch).tap(); Thread.sleep(forTimeInterval: 2) }
            app.buttons["Add to message"].tap()
            let start = Date()
            for _ in 0..<12 { Thread.sleep(forTimeInterval: 1); print("IW watch typing=\(typing) \(Date().timeIntervalSince1970) after \(Date().timeIntervalSince(start)) menu \(app.buttons["Photos"].exists) keys \(app.keyboards.firstMatch.exists)") }
            print("IW watch hittable plugins \(app.buttons["Plugins"].exists && app.buttons["Plugins"].isHittable) then menu \(app.buttons["Photos"].exists) \(Date().timeIntervalSince1970)")
        }
    }
}
