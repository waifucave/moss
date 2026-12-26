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

    func testAPageIsDrawnAndUsed() throws {
        for look in ["light", "dark"] {
            let app = XCUIApplication(bundleIdentifier: code ? "com.waifucave.moss.code.ios" : "com.waifucave.moss.ios")
            app.launchArguments = ["-screen", code ? "session" : "conversation", "-open", code ? "c2" : "alpha", "-scenario", "quiet", "-settingsTab", "connector-page", "-stillMotion"] + (look == "dark" ? ["-dark"] : [])
            app.launch()
            let page = app.webViews.firstMatch
            func says(_ text: String) -> XCUIElement { page.descendants(matching: .any).matching(NSPredicate(format: "label == %@", text)).firstMatch }
            XCTAssertTrue(says("Walks, week 1").waitForExistence(timeout: 40), app.debugDescription)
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
