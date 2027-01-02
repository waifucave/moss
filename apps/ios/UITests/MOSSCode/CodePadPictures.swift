import XCTest

/// MOSS Code on an iPad, for the picture job alone (Scripts/pictures.sh, `code-ipad-`).
@MainActor
final class CodePadPictures: XCTestCase {
    func testSessionUsesTheTabletWindowInLandscape() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "only on an iPad")
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "session", "-open", "c1", "-stillMotion"]
        app.launch()
        XCTAssertTrue(app.buttons["session-more"].firstMatch.waitForExistence(timeout: 40))
        defer { XCUIDevice.shared.orientation = .portrait }
        XCUIDevice.shared.orientation = .landscapeLeft
        let window = app.windows.firstMatch
        let wide = NSPredicate { _, _ in window.frame.width > window.frame.height && window.frame.width > 768 }
        let ready = expectation(for: wide, evaluatedWith: window)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 15), .completed)
        XCTAssertTrue(app.buttons["session-more"].firstMatch.isHittable)
    }

    func testQuietLines() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "only on an iPad")
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        for look in ["light", "dark"] {
            app.launchArguments = ["-screen", "session", "-open", "c1", "-scenario", "quietLines", "-stillMotion"] + (look == "dark" ? ["-dark"] : [])
            app.launch()
            XCTAssertTrue(app.buttons["finished-tasks"].waitForExistence(timeout: 40))
            Thread.sleep(forTimeInterval: 1.5)
            let url = FileManager.default.temporaryDirectory.appendingPathComponent("code-ipad-quiet-lines-\(look).png")
            try XCUIScreen.main.screenshot().pngRepresentation.write(to: url, options: .atomic)
        }
    }

    func testDeleteSession() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "only on an iPad")
        try deletionPictures()
    }

    func testDeleteSessionJapanese() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "only on an iPad")
        try deletionPictures(looks: ["ja"])
    }

    func testListMenu() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "only on an iPad")
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        for look in ["light", "dark"] {
            app.launchArguments = ["-screen", "sessions", "-scenario", "threeHosts", "-everyPlace", "-stillMotion"] + (look == "dark" ? ["-dark"] : [])
            app.launch()
            let menu = app.buttons["sessions-more"].firstMatch
            XCTAssertTrue(menu.wait(for: \.isHittable, toEqual: true, timeout: 40))
            menu.tap()
            XCTAssertTrue(app.buttons["Settings"].firstMatch.wait(for: \.isHittable, toEqual: true, timeout: 60))
            Thread.sleep(forTimeInterval: 0.8)
            let url = FileManager.default.temporaryDirectory.appendingPathComponent("code-ipad-list-menu-\(look).png")
            try XCUIScreen.main.screenshot().pngRepresentation.write(to: url, options: .atomic)
        }
    }

    func testLibrarySourceSession() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "only on an iPad")
        try librarySourcePictures()
    }

    func testFindProjectFromSearch() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "only on an iPad")
        try projectSearchPictures(look: "light")
    }

    func testFindProjectFromSearchDark() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "only on an iPad")
        try projectSearchPictures(look: "dark")
    }

    func testProposedSessions() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "only on an iPad")
        try proposalPictures()
    }

    /// The plan's ring in the list's bar, nearly empty and full.
    func testPlanRing() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "only on an iPad")
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        for (used, look) in [("5", "light"), ("100", "light"), ("5", "dark"), ("100", "dark")] {
            app.launchArguments = ["-screen", "sessions", "-scenario", "work", "-stillMotion", "-planUsed", used] + (look == "dark" ? ["-dark"] : [])
            app.launch()
            let ring = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Plan usage'")).firstMatch
            XCTAssertTrue(ring.wait(for: \.isHittable, toEqual: true, timeout: 40))
            Thread.sleep(forTimeInterval: 0.8)
            let url = FileManager.default.temporaryDirectory.appendingPathComponent("code-ipad-ring-\(used)-\(look).png")
            try XCUIScreen.main.screenshot().pngRepresentation.write(to: url, options: .atomic)
        }
    }

    func testUsage() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "only on an iPad")
        for (japanese, dark) in [(false, false), (true, false), (false, true)] {
            try usagePictures(japanese: japanese, dark: dark) { name, element in
                XCTAssertTrue(element.wait(for: \.isHittable, toEqual: true, timeout: 20), name)
                let look = name.hasSuffix("-ja") ? "" : dark ? "-dark" : "-light"
                let url = FileManager.default.temporaryDirectory.appendingPathComponent("code-ipad-\(name)\(look).png")
                try XCUIScreen.main.screenshot().pngRepresentation.write(to: url, options: .atomic)
            }
        }
    }

    /// Several panels in a column beside the chat, which stays in use; upright they come over it, as on an iPhone.
    func testPanelsBesideTheChat() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "only on an iPad")
        continueAfterFailure = false
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        defer { XCUIDevice.shared.orientation = .portrait }
        XCUIDevice.shared.orientation = .landscapeLeft
        for look in ["light", "dark", "ja", "largest"] {
            app.launchArguments = ["-screen", "session", "-open", "c3", "-scenario", "work", "-panels", "files,terminal,plugin", "-stillMotion", "-moss.phone.language", look == "ja" ? "ja" : "en"]
                + (look == "dark" ? ["-dark"] : []) + (look == "largest" ? ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"] : [])
            app.launch()
            let tab = app.buttons["Task board"].firstMatch
            XCTAssertTrue(tab.wait(for: \.isHittable, toEqual: true, timeout: 40))
            XCTAssertTrue(app.descendants(matching: .any)["tab-picture"].firstMatch.waitForExistence(timeout: 20))
            XCTAssertGreaterThanOrEqual(tab.frame.minY, 24, "the tabs stand under the clock's row")
            Thread.sleep(forTimeInterval: 2)
            try shot("panels", look)
            guard look == "light" else { continue }
            // The chat beside it is there to be used, and leaves the panel where it is.
            XCTAssertTrue(app.buttons["session-more"].firstMatch.isHittable)
            app.buttons["Files"].firstMatch.tap()
            XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label == 'Sources'")).firstMatch.waitForExistence(timeout: 10))
            // One row: no title a tab says already, and nothing to finish.
            XCTAssertFalse(app.buttons["Done"].exists)
            XCTAssertFalse(app.navigationBars["Files"].exists)
            XCTAssertEqual(app.buttons["hide-panel"].firstMatch.frame.midY, app.buttons["session-more"].firstMatch.frame.midY, accuracy: 4)
            Thread.sleep(forTimeInterval: 1)
            try shot("panels-files", look)
            app.buttons["hide-panel"].firstMatch.tap()
            XCTAssertTrue(tab.waitForNonExistence(timeout: 10))
        }
    }
    /// The person speaks into the box beside a panel: an answer that ends and a question that comes don't end it, and the panel stays.
    func testSpeakingGoesOnBesideThePanel() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "only on an iPad")
        continueAfterFailure = false
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        defer { XCUIDevice.shared.orientation = .portrait }
        XCUIDevice.shared.orientation = .landscapeLeft
        app.launchArguments = ["-screen", "session", "-open", "c3", "-scenario", "work", "-panels", "files,terminal", "-stillMotion", "-dictation", "speak", "-comesWhileSpeaking"]
        app.launch()
        let microphone = app.buttons["composer-microphone"].firstMatch, tab = app.buttons["Terminal"].firstMatch
        let row = { (words: String) in app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch }
        XCTAssertTrue(tab.wait(for: \.isHittable, toEqual: true, timeout: 40))
        XCTAssertTrue(microphone.wait(for: \.isHittable, toEqual: true, timeout: 10))
        microphone.tap()
        XCTAssertTrue(microphone.wait(for: \.label, toEqual: "Stop dictation", timeout: 10))
        XCTAssertTrue(row("This answer is done.").waitForExistence(timeout: 30))
        XCTAssertEqual(microphone.label, "Stop dictation")
        XCTAssertTrue(row("One more message.").waitForExistence(timeout: 30))
        XCTAssertEqual(microphone.label, "Stop dictation")
        let asked = row("Which colour should the new tag have?")
        XCTAssertFalse(asked.exists)
        XCTAssertTrue(tab.isHittable)
        microphone.tap()
        XCTAssertTrue(asked.waitForExistence(timeout: 20))
        XCTAssertTrue(tab.isHittable)
    }
    /// A session goes to a window of its own, and the app's window stays. (The last row here by its name: the system opens both windows again.)
    func testWindowOfASession() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "only on an iPad")
        continueAfterFailure = false
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "session", "-open", "c1", "-stillMotion"]
        app.launch()
        let more = app.buttons["session-more"].firstMatch
        XCTAssertTrue(more.wait(for: \.isHittable, toEqual: true, timeout: 40))
        let before = app.windows.count
        more.tap()
        app.buttons["Organize"].firstMatch.tap()
        let open = app.buttons["Open in its own window"].firstMatch
        XCTAssertTrue(open.wait(for: \.isHittable, toEqual: true, timeout: 10))
        open.tap()
        let another = expectation(for: NSPredicate { _, _ in app.windows.count > before }, evaluatedWith: app)
        XCTAssertEqual(XCTWaiter.wait(for: [another], timeout: 20), .completed)
        Thread.sleep(forTimeInterval: 2)
        try shot("window", "light")
    }
    private func shot(_ name: String, _ look: String) throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("code-ipad-\(name)-\(look).png")
        try XCUIScreen.main.screenshot().pngRepresentation.write(to: url, options: .atomic)
    }

    func testAgents() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "only on an iPad")
        try agentPictures(largest: false)
        try agentPictures(largest: true)
    }

    func testAgentSummary() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "only on an iPad")
        try agentPictures(largest: false, scroll: true)
        try agentPictures(largest: true, scroll: true)
    }

    func testWork() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "only on an iPad")
        try workPictures()
    }

    func testBranch() throws {
        // Drawn on an iPad alone. On a phone there is nothing to do, and no skip: the runs count a test that says neither passed nor failed as one that hung.
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "only on an iPad")
        continueAfterFailure = true
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        for look in ["light", "dark"] {
            app.launchArguments = ["-screen", "session", "-open", "c2", "-scenario", "branches", "-stillMotion"] + (look == "dark" ? ["-dark"] : [])
            app.launch()
            func shot(_ name: String, when there: XCUIElement, file: StaticString = #filePath, line: UInt = #line) throws {
                // Existence alone can catch the popover behind the transition. Capture its visible control.
                XCTAssertTrue(there.wait(for: \.isHittable, toEqual: true, timeout: 40), name, file: file, line: line)
                let url = FileManager.default.temporaryDirectory.appendingPathComponent("code-ipad-\(name)-\(look).png")
                try XCUIScreen.main.screenshot().pngRepresentation.write(to: url, options: .atomic)
            }
            try shot("branch-answer", when: app.buttons.matching(identifier: "branch-answer").firstMatch)
            app.buttons.matching(identifier: "session-more").firstMatch.tap()
            let organize = app.buttons["Organize"].firstMatch
            XCTAssertTrue(organize.wait(for: \.isHittable, toEqual: true, timeout: 40))
            organize.tap()
            let branch = app.buttons.matching(NSPredicate(format: "label == %@", "Branch off")).firstMatch
            try shot("branch-menu", when: branch)
            branch.tap()
            try shot("branch-where", when: app.buttons.matching(identifier: "branch-worktree").firstMatch)
            app.launch()
            let answer = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Starting with profile'")).firstMatch
            XCTAssertTrue(answer.waitForExistence(timeout: 40))
            answer.press(forDuration: 1)
            let about = app.buttons["Ask about this in a side chat"].firstMatch
            try shot("side-ask-held", when: about)
            about.tap()
            try shot("side-ask-about", when: app.staticTexts.matching(identifier: "side-ask-about").firstMatch)
        }
    }
}
