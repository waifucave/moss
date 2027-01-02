import XCTest

/// The pictures of the first screen, for the owner, and of the demo, in the shops' sizes: what stands on them is checked, then the screen is written to the
/// folder SHOTS names (`.github/workflows/shop-pictures.yml`). Without that folder the checks run alone.
@MainActor
final class ShopPictures: XCTestCase {
    private var code: Bool { Bundle(for: Self.self).bundleIdentifier?.contains("code") == true }
    private var app: XCUIApplication!

    override func setUp() { continueAfterFailure = false }

    private func launch(dark: Bool = false, largest: Bool = false, japanese: Bool = false, _ extra: [String] = [], scenario: String = "unpaired", screen: String = "home", animated: Bool = false) {
        app = XCUIApplication(bundleIdentifier: code ? "com.waifucave.moss.code.ios" : "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", screen, "-scenario", scenario] + (animated ? [] : ["-stillMotion"]) + extra
        if dark { app.launchArguments.append("-dark") }
        if largest { app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"] }
        if japanese { app.launchArguments += ["-AppleLanguages", "(ja)", "-AppleLocale", "ja_JP"] }
        app.launch()
    }

    private func picture(_ name: String) throws {
        guard let folder = ProcessInfo.processInfo.environment["SHOTS"] else { return }
        Thread.sleep(forTimeInterval: name.contains("card") ? 4 : 1.5)
        let device = ProcessInfo.processInfo.environment["SHOTS_DEVICE"] ?? "phone"
        try XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: folder).appending(path: "\(code ? "code" : "moss")-ios-\(device)-\(name).png"))
    }

    /// Small and last: under everything on the page, over nothing, and wide enough for a finger; with the largest letters a swipe brings it.
    func testTheDemosLinkIsAtTheFootOfTheFirstScreen() throws {
        for (dark, largest, japanese) in [(false, false, false), (true, false, false), (false, true, false), (true, true, false), (false, false, true)] {
            launch(dark: dark, largest: largest, japanese: japanese)
            let link = app.buttons["try-demo"]
            XCTAssertTrue(link.waitForExistence(timeout: 30))
            let start = app.buttons[japanese ? "始める" : "Get started"].firstMatch
            let name = "first-\(largest ? "largest-" : "")\(japanese ? "ja-" : "")\(dark ? "dark" : "light")"
            try picture(name)
            if largest, !link.isHittable { app.swipeUp(); try picture(name + "-foot") }
            XCTAssertTrue(start.exists, "the way to pair is there")
            XCTAssertTrue(link.isHittable)
            XCTAssertGreaterThanOrEqual(link.frame.minY, start.frame.maxY - 0.5, "it covers nothing")
            XCTAssertGreaterThanOrEqual(link.frame.height, 43.5)
            XCTAssertLessThan(app.frame.maxY - link.frame.maxY, 60, "it stands at the bottom")
        }
    }

    /// Said once before the first message, in every look.
    func testThePageOfWhereMessagesGo() throws {
        for (dark, largest, japanese) in [(false, false, false), (true, false, false), (false, true, false), (true, true, false), (false, false, true), (false, true, true)] {
            launch(dark: dark, largest: largest, japanese: japanese, ["-messages-go"], scenario: "quiet")
            let agree = app.buttons[japanese ? "同意して続ける" : "Agree and continue"].firstMatch
            XCTAssertTrue(agree.waitForExistence(timeout: 30))
            let name = "notice-\(largest ? "largest-" : "")\(japanese ? "ja-" : "")\(dark ? "dark" : "light")"
            try picture(name)
            if largest, !agree.isHittable { app.swipeUp(); try picture(name + "-foot") }
            XCTAssertTrue(agree.isHittable)
            if !largest {
                XCTAssertFalse(app.textViews.firstMatch.exists || app.textFields.firstMatch.exists, "nothing can be written yet")
                for _ in 0..<10 where agree.exists { agree.tap(); Thread.sleep(forTimeInterval: 1) }
                XCTAssertFalse(agree.exists)
            }
        }
    }

    private func says(_ words: String) -> Bool {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch.waitForExistence(timeout: 20)
    }
    private func write(_ words: String, send: String = "Send") {
        // The message box: a text view once it can grow, a text field before.
        let box = app.descendants(matching: .any).matching(NSPredicate(format: "elementType IN %@", [XCUIElement.ElementType.textView.rawValue, XCUIElement.ElementType.textField.rawValue])).firstMatch
        XCTAssertTrue(box.waitForExistence(timeout: 20))
        box.tap(); box.typeText(words)
        // A simulator can show a software Send key alongside an attached keyboard.
        // Press the app's own control and check the new message in the transcript.
        let bar = app.descendants(matching: .any).matching(identifier: "chrome-composer").firstMatch
        let submit = bar.buttons[send].firstMatch
        XCTAssertTrue(submit.wait(for: \.isHittable, toEqual: true, timeout: 10))
        submit.tap()
        let sent = app.scrollViews["conversation-transcript"].firstMatch.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
        if code && send == "Send" { XCTAssertTrue(sent.waitForExistence(timeout: 10)) }
        // The keys go with a tap beside the messages, so that the picture shows the page.
        if app.keyboards.firstMatch.waitForExistence(timeout: 3) {
            app.scrollViews["conversation-transcript"].firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.03, dy: 0.35)).tap()
            XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 10))
        }
    }
    /// MOSS Code opens on its start page; the sessions stand in the side panel.
    private func session(_ title: String) -> XCUIElement {
        let row = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", title)).firstMatch
        if !row.waitForExistence(timeout: 4) || !row.isHittable { opener.tap() }
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        return row
    }
    /// What opens the side panel: on a session's page it is named after the sessions.
    private var opener: XCUIElement {
        let button = app.buttons.matching(NSPredicate(format: "label IN %@", ["Open the side panel", "Sessions", "サイドパネルを開く", "セッション"])).firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 20))
        return button
    }
    /// The side panel; an iPad keeps the bots in sight.
    private func panel() {
        if code || UIDevice.current.userInterfaceIdiom != .pad { opener.tap() }
        XCTAssertTrue(app.buttons[code ? "sessions-more" : "rail-settings"].firstMatch.waitForExistence(timeout: 20))
    }
    /// Its buttons wait a moment, so that nobody answers by accident.
    private func allow(_ option: String = "Allow once") {
        let button = app.buttons[option].firstMatch
        XCTAssertTrue(button.wait(for: \.isEnabled, toEqual: true, timeout: 15)); button.tap()
    }
    private func enter() {
        let link = app.buttons["try-demo"]
        XCTAssertTrue(link.waitForExistence(timeout: 30)); link.tap()
        XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "demo-line").firstMatch.waitForExistence(timeout: 20))
    }

    /// The demo as the shops' reviewers are told to go through it, word for word.
    func testTheDemoAnswersWhatTheReviewersAreToldToType() throws {
        launch(animated: code); enter()
        if code {
            try picture("demo-home-light")
            let prompt = app.textFields.firstMatch
            XCTAssertTrue(prompt.waitForExistence(timeout: 20)); prompt.tap(); prompt.typeText("Add a dark mode")
            app.buttons["Start and send"].firstMatch.tap()
            XCTAssertTrue(says("There is a dark look now")); try picture("demo-new-session-light")
            XCTAssertFalse(app.activityIndicators.firstMatch.exists)
            XCTAssertFalse(app.buttons["Stop"].firstMatch.exists)
            XCTAssertFalse(app.descendants(matching: .any)["session-turn-dots"].firstMatch.exists)
            let row = session("Make the start page faster"); try picture("demo-list-light")
            row.tap()
            XCTAssertTrue(says("It loaded every photo at once")); try picture("demo-session-light")
            write("Run the tests")
            XCTAssertTrue(says("The slowest is")); try picture("demo-answer-light")
            write("Delete the old build folder")
            XCTAssertTrue(says("The agent wants to run a command")); try picture("demo-card-light")
            XCTAssertFalse(app.descendants(matching: .any)["session-turn-dots"].firstMatch.exists)
            allow()
            XCTAssertTrue(says("The old build folder is gone"))
            write("Delete the old build folder"); allow("Deny")
            XCTAssertTrue(says("All right, I left the folder where it is."))
            panel()
            app.buttons["sessions-more"].firstMatch.tap()
            app.buttons["Settings"].firstMatch.tap()
        } else {
            XCTAssertTrue(says("They fell this morning")); try picture("demo-chat-light")
            write("What is on my list today?")
            XCTAssertTrue(says("Three things today")); try picture("demo-answer-light")
            write("Write to the hotel and ask for a late checkout")
            XCTAssertTrue(says("Poppy wants to send an email")); try picture("demo-card-light")
            allow()
            XCTAssertTrue(says("Sent. I will tell you when they answer."))
            write("Write to the hotel and ask for a late checkout"); allow("Deny")
            XCTAssertTrue(says("All right, I sent nothing."))
            write("Set up the weather forecast")
            XCTAssertTrue(says("Save Weather service key?")); try picture("demo-key-light")
            app.buttons["Where it is kept"].firstMatch.tap()
            XCTAssertTrue(says("Nothing you type here is kept.")); try picture("demo-key-where-light")
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.25)).tap()
            let field = app.secureTextFields["private-entry-field"]
            XCTAssertTrue(field.wait(for: \.isHittable, toEqual: true, timeout: 15)); field.tap(); field.typeText("made-up")
            app.buttons["Save"].firstMatch.tap()
            XCTAssertTrue(says("the forecast is set up")); try picture("demo-key-saved-light")
            panel()
            app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'rail-bot-' AND label CONTAINS 'Basil'")).firstMatch.tap()
            XCTAssertTrue(says("from 18 receipts")); try picture("demo-other-bot-light")
            panel()
            app.buttons["rail-settings"].firstMatch.tap()
        }
        let about = app.buttons[code ? "About MOSS Code" : "About MOSS"].firstMatch
        XCTAssertTrue(about.waitForExistence(timeout: 20)); try picture("demo-settings-light")
        if !code {
            let levels = app.buttons["settings-tab-levels"].firstMatch
            XCTAssertTrue(levels.wait(for: \.isHittable, toEqual: true, timeout: 10)); levels.tap()
            let bar = app.navigationBars["Approval level"]
            XCTAssertTrue(bar.waitForExistence(timeout: 10)); XCTAssertTrue(says("Ask if risky")); try picture("demo-levels-light")
            bar.buttons.firstMatch.tap()
            XCTAssertTrue(about.wait(for: \.isHittable, toEqual: true, timeout: 10))
        }
        about.tap()
        XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "settings-privacy-policy").firstMatch.waitForExistence(timeout: 20))
        app.navigationBars["About"].buttons.firstMatch.tap()
        let close = app.navigationBars["Settings"].buttons["Close"].firstMatch
        XCTAssertTrue(close.waitForExistence(timeout: 20)); close.tap()
        XCTAssertTrue(app.buttons["leave-demo"].wait(for: \.isHittable, toEqual: true, timeout: 10))
        app.buttons["leave-demo"].tap()
        XCTAssertTrue(app.buttons["Get started"].firstMatch.waitForExistence(timeout: 20))
    }

    func testTheDemoInTheDarkLargestAndJapanese() throws {
        for (dark, largest, japanese) in [(true, false, false), (false, true, false), (false, false, true)] {
            launch(dark: dark, largest: largest, japanese: japanese)
            if largest, !app.buttons["try-demo"].isHittable { app.swipeUp() }
            enter()
            if code { _ = session(japanese ? "トップページを速くする" : "Make the start page faster") }
            else { XCTAssertTrue(says(japanese ? "今朝下がりました" : "They fell this morning")) }
            try picture("demo-first-\(largest ? "largest-" : "")\(japanese ? "ja-" : "")\(dark ? "dark" : "light")")
        }
    }

    /// Held, an answer offers its report; it says where it goes.
    func testAnAnswerIsReported() throws {
        for (dark, largest) in [(false, false), (true, false), (false, true)] {
            launch(dark: dark, largest: largest)
            if largest, !app.buttons["try-demo"].isHittable { app.swipeUp() }
            enter()
            let look = (largest ? "largest-" : "") + (dark ? "dark" : "light")
            if code { session("Make the start page faster").tap() }
            let answer = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", code ? "It loaded every photo" : "I will look every morning")).firstMatch
            XCTAssertTrue(answer.waitForExistence(timeout: 20))
            answer.press(forDuration: 1)
            let report = app.buttons["Report this answer"].firstMatch
            XCTAssertTrue(report.waitForExistence(timeout: 10)); try picture("report-menu-\(look)")
            report.tap()
            if largest { XCTAssertTrue(app.buttons["Cancel"].firstMatch.waitForExistence(timeout: 20)); try picture("report-\(look)-top"); app.swipeUp(); app.swipeUp() }
            XCTAssertTrue(says("This answer and your words go to reports.example.")); try picture("report-\(look)")
            app.buttons["Cancel"].firstMatch.tap()
        }
    }

    /// The App Store's listing: the app with the demo's made-up content, in English and Japanese.
    func testTheListing() throws {
        for japanese in [false, true] {
            launch(japanese: japanese, ["-shop-pictures"])
            let say = { (en: String, ja: String) in japanese ? ja : en }
            func shot(_ name: String) throws { try picture("shop-\(japanese ? "ja" : "en")-\(name)") }
            let send = say("Send", "送信")
            if code {
                let title = say("Make the start page faster", "トップページを速くする")
                let row = session(title); try shot("1-sessions")
                row.tap()
                XCTAssertTrue(says(say("It loaded every photo at once", "すべての写真を一度に"))); try shot("2-session")
                write(say("Make the title larger", "タイトルを大きくして"), send: send)
                XCTAssertTrue(says(say("The title is larger", "24から32"))); try shot("3-answer")
                write(say("Delete the old build folder", "古いビルドフォルダを削除して"), send: send)
                XCTAssertTrue(says(say("The agent wants to run a command", "エージェントがコマンドを"))); try shot("4-card")
            } else {
                XCTAssertTrue(says(say("They fell this morning", "今朝下がりました"))); try shot("1-chat")
                write(say("Plan a quiet weekend by the sea", "海辺で静かな週末を計画して"), send: send)
                XCTAssertTrue(says(say("warmer or cheaper", "もっと暖かい所"))); try shot("2-answer")
                write(say("Write to the hotel and ask for a late checkout", "ホテルにレイトチェックアウトをお願いするメールを書いて"), send: send)
                XCTAssertTrue(says(say("Poppy wants to send an email", "Poppyがメールを"))); try shot("3-card")
            }
        }
    }

    /// Whoever tries the demo presses everything: each tab opens a page that says what it is, and none of them looks for an environment that isn't there.
    func testEveryTabOfTheDemo() throws {
        launch(); enter()
        for tab in code ? ["Canvas", "Environments", "Home"] : ["Routines", "Library", "More", "Chat"] {
            let button = app.buttons[tab].firstMatch
            guard button.waitForExistence(timeout: 10) else { XCTAssertTrue(UIDevice.current.userInterfaceIdiom == .pad, tab); continue }
            button.tap(); try picture("demo-tab-\(tab.lowercased())-light")
            // All four are looked for in one reading of the page: a busy iPad simulator takes long over each.
            let words = ["Try again", "Can't reach", "Can’t reach", "Connecting"].map { NSPredicate(format: "label CONTAINS %@", $0) }
            XCTAssertFalse(app.descendants(matching: .any).matching(NSCompoundPredicate(orPredicateWithSubpredicates: words)).firstMatch.exists, tab)
        }
    }

    /// What needs a computer says so quietly, and the way out of the demo stays.
    func testWhatNeedsAComputerInTheDemo() throws {
        launch(); enter()
        if code {
            app.buttons["Environments"].firstMatch.tap()
            let screen = app.buttons["environment-screen"].firstMatch
            XCTAssertTrue(screen.waitForExistence(timeout: 20)); screen.tap()
            XCTAssertTrue(says("The demo has no live screen"))
            XCTAssertFalse(app.buttons["screen-again"].exists)
            try picture("demo-screen-light")
            app.buttons["screen-done"].firstMatch.tap()
        } else {
            app.buttons["bot-voice"].firstMatch.tap()
            XCTAssertTrue(says("Voice conversations need a paired environment"))
            try picture("demo-talk-light")
            app.buttons["screen-done"].firstMatch.tap()
            for place in ["plugins", "computer", "agents", "screen"] {
                launch(); enter()
                if UIDevice.current.userInterfaceIdiom == .pad {
                    let entry = app.descendants(matching: .any)["side-" + place.capitalized].firstMatch
                    let side = app.buttons["side-open"].firstMatch
                    XCTAssertTrue(side.waitForExistence(timeout: 20))
                    if !entry.isHittable { side.tap() }
                    XCTAssertTrue(entry.wait(for: \.isHittable, toEqual: true, timeout: 15))
                    entry.tap()
                } else {
                    app.buttons["More"].firstMatch.tap()
                    app.buttons["place-" + place].firstMatch.tap()
                }
                if place == "plugins" { XCTAssertTrue(says("Train fares")) }
                if place == "screen" { XCTAssertTrue(says("With a paired environment")) }
                try picture("demo-place-\(place)-light")
            }
        }
        XCTAssertEqual(app.state, .runningForeground)
    }

    func testMakeADemoBot() throws {
        try XCTSkipIf(code, "a bot is made in MOSS")
        launch(); enter(); panel()
        app.buttons["new"].firstMatch.tap()
        let name = app.textFields["Name"].firstMatch
        XCTAssertTrue(name.waitForExistence(timeout: 20))
        name.tap(); name.typeText("Cook")
        let task = app.descendants(matching: .any)["new-bot-task"].firstMatch
        task.tap(); task.typeText("Plan our meals")
        app.buttons["Create"].firstMatch.tap()
        XCTAssertTrue(says("Cook"))
        write("What is on my list today?")
        XCTAssertTrue(says("Three things today"))
        try picture("demo-new-bot-light")
    }

    func testDemoSessionPanels() throws {
        try XCTSkipUnless(code, "the panels of a session: MOSS Code has them")
        launch(); enter()
        session("Make the start page faster").tap()
        XCTAssertTrue(says("It loaded every photo at once"))
        for panel in ["Changes", "Files", "Options"] {
            let menu = app.buttons["session-more"].firstMatch
            XCTAssertTrue(menu.wait(for: \.isHittable, toEqual: true, timeout: 15))
            menu.tap()
            let entry = app.buttons[panel].firstMatch
            if !entry.waitForExistence(timeout: 2), app.buttons["More"].firstMatch.exists { app.buttons["More"].firstMatch.tap() }
            XCTAssertTrue(entry.waitForExistence(timeout: 10))
            if !entry.isHittable { app.swipeUp() }
            entry.tap()
            XCTAssertTrue(says(panel == "Options" ? "Keep awake" : "gallery.ts"))
            XCTAssertFalse(saysError)
            try picture("demo-panel-\(panel.lowercased())-light")
            app.navigationBars[panel].buttons["Done"].firstMatch.tap()
        }
        // A chat's own controls hold its export.
        session("A name for the small boat").tap()
        XCTAssertTrue(says("Little Gale"))
        let menu = app.buttons["session-more"].firstMatch
        XCTAssertTrue(menu.wait(for: \.isHittable, toEqual: true, timeout: 15)); menu.tap()
        app.buttons["Options"].firstMatch.tap()
        let export = app.buttons["Export session"].firstMatch
        XCTAssertTrue(export.waitForExistence(timeout: 15))
        if !export.isHittable { app.swipeUp() }
        export.tap()
        XCTAssertTrue(says("Save to Files")); XCTAssertFalse(saysError); try picture("demo-export-light")
    }

    private var saysError: Bool {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Try again' OR label CONTAINS 'Couldn’t' OR label CONTAINS 'Update MOSS'")).firstMatch.exists
    }

    /// The way to the privacy policy, in Settings, About.
    func testAboutLeadsToThePrivacyPolicy() throws {
        for (dark, largest) in [(false, false), (true, false), (false, true)] {
            launch(dark: dark, largest: largest, ["-settingsTab", "about"], scenario: "quiet", screen: "settings")
            let row = app.descendants(matching: .any).matching(identifier: "settings-privacy-policy").firstMatch
            XCTAssertTrue(row.waitForExistence(timeout: 30))
            try picture("about-\(largest ? "largest-" : "")\(dark ? "dark" : "light")")
        }
    }

    func testWithTheSwitchOffThereIsNoDemo() {
        launch(["-demo-off"])
        XCTAssertTrue(app.buttons["Get started"].firstMatch.waitForExistence(timeout: 30))
        XCTAssertFalse(app.buttons["try-demo"].exists)
    }
}
