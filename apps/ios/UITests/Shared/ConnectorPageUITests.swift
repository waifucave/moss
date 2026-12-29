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
        try XCTSkipIf(code, "a page in a bot's chat: MOSS has it")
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

    func testJapaneseActionsWhenAPageIsGoneOrTheConversationNeedsShortening() throws {
        try XCTSkipIf(code, "a page in a bot's chat: MOSS has it")
        for (page, button) in [("connector-page-gone", "もう一度頼む"), ("provider-words", "チャットを要約")] {
            let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
            app.launchArguments = ["-screen", "conversation", "-open", "alpha", "-scenario", "quiet", "-settingsTab", page,
                                   "-stillMotion", "-moss.phone.language", "ja"]
            app.launch()
            let action = app.buttons.matching(NSPredicate(format: "label == %@", button)).firstMatch
            XCTAssertTrue(action.wait(for: \.isHittable, toEqual: true, timeout: 40))
            if page == "provider-words" {
                XCTAssertTrue(app.staticTexts["turn-error"].firstMatch.label.contains("内容はすべて残っています"))
                XCTAssertTrue(app.buttons["詳細"].firstMatch.exists)
            } else {
                XCTAssertTrue(app.staticTexts["walks"].firstMatch.exists)
            }
            try shot("ja-\(page)")
            app.terminate()
        }
    }

    func testOpenFromSessionConnectors() throws {
        try XCTSkipUnless(code, "a session's own connectors: MOSS Code has them")
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "session", "-scenario", "codeLayout", "-open", "c1", "-stillMotion"]
        app.launch()
        let menu = app.buttons["session-more"].firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 40))
        menu.tap()
        let options = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Options")).firstMatch
        XCTAssertTrue(options.waitForExistence(timeout: 10))
        options.tap()
        let entry = app.descendants(matching: .any).matching(identifier: "open-connector-page").firstMatch
        XCTAssertTrue(entry.waitForExistence(timeout: 10))
        entry.tap()
        let page = app.webViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 120))
        XCTAssertTrue(page.buttons["Next week"].firstMatch.waitForExistence(timeout: 40))
        app.terminate()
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
            app.buttons["page-larger"].firstMatch.tap()
            XCTAssertTrue(app.buttons["page-back"].firstMatch.waitForExistence(timeout: 10))
            XCTAssertTrue(says("Walks, week 2").waitForExistence(timeout: 10))
            try shot("larger-\(look)")
            page.buttons["Ask"].firstMatch.tap()
            XCTAssertTrue(app.staticTexts["Which day was longest?"].firstMatch.waitForExistence(timeout: 10))
            try shot("review-\(look)")
            app.buttons["page-ask-once"].firstMatch.tap()
            XCTAssertTrue(page.buttons["Saturday"].firstMatch.waitForExistence(timeout: 10))
            page.buttons["Save"].firstMatch.tap()
            XCTAssertTrue(app.staticTexts["week.txt"].firstMatch.waitForExistence(timeout: 10))
            app.buttons["Cancel"].firstMatch.tap()
            XCTAssertTrue(page.buttons["Not saved"].firstMatch.waitForExistence(timeout: 10))
            app.buttons["page-back"].firstMatch.tap()
            app.swipeDown(); app.swipeUp()
            XCTAssertTrue(says("Walks, week 2").waitForExistence(timeout: 10), "the page began again")
            app.terminate()
        }
    }
}
