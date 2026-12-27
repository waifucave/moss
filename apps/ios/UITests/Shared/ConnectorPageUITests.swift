import XCTest

/// A connector's page (MCP Apps) in a conversation of either app: it is drawn, says whose it is, answers the person's touch, and is as they left it when
/// they scroll back to it. Its pictures go to the test's own folder (Scripts/connector-page-pictures.sh).
@MainActor
final class ConnectorPageUITests: XCTestCase {
    private var code: Bool { Bundle(for: Self.self).bundleURL.lastPathComponent.contains("MOSSCode") }

    private func shot(_ name: String) throws {
        Thread.sleep(forTimeInterval: 1)
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("connector-page-\(name).png")
        try XCUIScreen.main.screenshot().pngRepresentation.write(to: url, options: .atomic)
    }

    /// Its connector is gone: the message's words stand, and the bot is asked for the page again by one press.
    func testAPageThatIsGoneCanBeAskedForAgain() throws {
        guard !code else { return }
        for look in ["light", "dark"] {
            let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
            app.launchArguments = ["-screen", "conversation", "-open", "alpha", "-scenario", "quiet", "-settingsTab", "connector-page-gone", "-stillMotion"] + (look == "dark" ? ["-dark"] : [])
            app.launch()
            let ask = app.buttons["Ask for it again"].firstMatch
            XCTAssertTrue(ask.waitForExistence(timeout: 40), app.debugDescription)
            XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "35 km in all")).firstMatch.exists)
            try shot("gone-\(look)")
            ask.tap()
            XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Show me the page from walks again.")).firstMatch.waitForExistence(timeout: 10), "the bot wasn't asked")
            app.terminate()
        }
    }

    func testAPageIsDrawnAndUsed() throws {
        for look in ["light", "dark"] {
            let app = XCUIApplication(bundleIdentifier: code ? "com.waifucave.moss.code.ios" : "com.waifucave.moss.ios")
            app.launchArguments = ["-screen", code ? "session" : "conversation", "-open", code ? "c2" : "alpha", "-scenario", "quiet", "-settingsTab", "connector-page", "-stillMotion"] + (look == "dark" ? ["-dark"] : [])
            app.launch()
            let page = app.webViews.firstMatch
            func says(_ text: String) -> XCUIElement { page.descendants(matching: .any).matching(NSPredicate(format: "label == %@", text)).firstMatch }
            // Two waits: the system starts its web view's own programs, which a simulator on a busy computer takes long for (55 to 71 s at worst, runs
            // 52024185489 and 52027513899); from there on it is our part, with a limit of its own. Both times are printed.
            let began = Date(), up = app.descendants(matching: .any)["connector-page-up"].firstMatch.waitForExistence(timeout: 120), started = Date()
            let inTime = up && says("Walks, week 1").waitForExistence(timeout: 40)
            print("PAGE \(look): the system's web view \(up ? "up" : "not up") after \(Int(started.timeIntervalSince(began))) s, the page \(inTime ? "drawn" : "not drawn") \(Int(Date().timeIntervalSince(started))) s later")
            XCTAssertTrue(up, "the system's web view didn't start: \(app.debugDescription)")
            XCTAssertTrue(inTime, app.debugDescription)
            XCTAssertTrue(app.staticTexts["walks"].firstMatch.exists, "nobody says whose page it is")
            try shot("open-\(look)")
            page.buttons["Next week"].firstMatch.tap()
            XCTAssertTrue(says("Walks, week 2").waitForExistence(timeout: 10), "the page's own tool didn't answer")
            page.buttons["Tell the bot"].firstMatch.tap()
            XCTAssertTrue(page.buttons["Told"].firstMatch.waitForExistence(timeout: 10), "the person's touch wasn't seen")
            try shot("used-\(look)")
            app.swipeDown(); app.swipeUp()
            XCTAssertTrue(says("Walks, week 2").waitForExistence(timeout: 10), "the page began again")
            app.terminate()
        }
    }
}
