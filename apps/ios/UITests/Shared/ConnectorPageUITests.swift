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
            // How long it took is printed. Nearly all of it goes by while the system starts the web view's own programs, which the script prints stage by stage:
            // 6 to 10 s as a rule on a simulator that has just started, 53 s and 74 s at worst (iPhone, runs 52024185489 and 52027513899).
            let began = Date(), inTime = says("Walks, week 1").waitForExistence(timeout: 120), came = inTime || says("Walks, week 1").waitForExistence(timeout: 60)
            print("PAGE \(look): \(came ? inTime ? "drawn" : "late" : "never drawn"), \(Int(Date().timeIntervalSince(began))) s, its web view there: \(page.exists), its place: \(app.descendants(matching: .any)["connector-page"].firstMatch.exists)")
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
