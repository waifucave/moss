import XCTest

/// MOSS on an iPad on its side, for the picture job alone (Scripts/pictures.sh, `wide-`): only a test can turn the simulator.
@MainActor
final class WidePictures: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
    private var look = "light"

    private func identified(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }
    private func open(_ arguments: [String], until id: String) throws {
        app.launchArguments = arguments + ["-stillMotion"] + (look == "dark" ? ["-dark"] : [])
        // Each begins upright and is turned, as an iPad is.
        XCUIDevice.shared.orientation = .portrait
        app.launch()
        XCTAssertTrue((["Settings", "Notifications"].contains(id) ? app.staticTexts[id].firstMatch : identified(id)).waitForExistence(timeout: 40), id)
        Thread.sleep(forTimeInterval: 2)
        XCUIDevice.shared.orientation = .landscapeLeft
        Thread.sleep(forTimeInterval: 3)
    }
    private func shot(_ name: String) throws {
        Thread.sleep(forTimeInterval: 1)
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("moss-\(UIDevice.current.userInterfaceIdiom == .pad ? "wide" : "tall")-\(name)-\(look).png")
        try XCUIScreen.main.screenshot().pngRepresentation.write(to: url, options: .atomic)
    }

    func testProviderWords() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "only on an iPad")
        for look in ["light", "dark"] {
            self.look = look
            for scene in ["provider-words", "provider-words-long"] {
                try open(["-screen", "conversation", "-scenario", "quiet", "-open", "alpha", "-settingsTab", scene], until: "turn-error")
                let errors = app.staticTexts.matching(identifier: "turn-error")
                XCTAssertEqual(errors.count, 1)
                XCTAssertTrue(errors.firstMatch.label.hasPrefix("Error. "))
                XCTAssertEqual(identified("shorten-chat").exists, scene == "provider-words")
                XCTAssertFalse(identified("retry-turn").exists)
                XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'tool_result'")).firstMatch.exists)
                try shot(scene)
            }
        }
    }

    /// What a bot can't say itself: five cards, orange and one red, and at the largest letters.
    func testWarnings() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "only on an iPad")
        for look in ["light", "dark"] {
            self.look = look
            try open(["-screen", "conversation", "-scenario", "warnings", "-open", "alpha"], until: "chrome-composer")
            XCTAssertEqual(app.staticTexts.matching(identifier: "warning-orange").count, 4)
            XCTAssertEqual(app.staticTexts.matching(identifier: "warning-red").count, 1)
            XCTAssertTrue(app.staticTexts["warning-red"].firstMatch.label.hasPrefix("Warning. "))
            try shot("warnings")
            try open(["-screen", "conversation", "-scenario", "warnings", "-open", "alpha", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"], until: "chrome-composer")
            try shot("warnings-largest")
            try open(["-screen", "cards", "-scenario", "warnings"], until: "Notifications")
            try shot("warnings-bell")
        }
    }

    func testPictures() throws {
        // Drawn on an iPad alone. On a phone there is nothing to do, and no skip: the runs count a test that says neither passed nor failed as one that hung.
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "only on an iPad")
        continueAfterFailure = true
        for look in ["light", "dark"] {
            self.look = look
            for bot in ["ember", "luna"] {
                try open(["-screen", "conversation", "-open", bot], until: "chrome-composer")
                if bot == "ember" {
                    // Launched upright and turned: the end is still in sight, over the message box.
                    let last = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'platform 3, not 5'")).firstMatch
                    XCTAssertTrue(last.exists && last.frame.maxY <= identified("chrome-composer").frame.minY + 1, "the newest message is under the message box after the turn")
                }
                try shot("chat-\(bot)")
            }
            try open(["-screen", "conversation", "-scenario", "cardKinds", "-open", "alpha", "-kind", "0", "-kindColour", "ember"], until: "conversation-transcript")
            try shot("permission-card")
            try open(["-screen", "conversation", "-scenario", "fileStates", "-open", "alpha"], until: "chrome-composer")
            try shot("file-states")
            try open(["-screen", "settings"], until: "Settings")
            try shot("settings")
            try open(["-screen", "conversation", "-open", "alpha"], until: "chrome-composer")
            app.buttons["side-open"].firstMatch.tap()
            try shot("strip")
            // The strip's pages beside the chat, and each with the whole window.
            for entry in ["Library", "Routines", "Agents", "Screen"] {
                let row = identified("side-\(entry)")
                XCTAssertTrue(row.waitForExistence(timeout: 5), entry)
                row.tap()
                try shot("strip-\(entry.lowercased())")
                identified("side-full").tap()
                try shot("strip-\(entry.lowercased())-full")
                identified("side-full").tap()
            }
            identified("side-settings").tap()
            Thread.sleep(forTimeInterval: 1)
            try shot("bot-settings")
            // At the largest letters the search, the tabs and the names stand whole.
            let largest = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
            try open(["-screen", "conversation", "-open", "alpha"] + largest, until: "chrome-composer")
            app.buttons["side-open"].firstMatch.tap()
            for entry in ["Library", "Routines"] {
                let row = identified("side-\(entry)")
                XCTAssertTrue(row.waitForExistence(timeout: 5), entry)
                row.tap()
                try shot("strip-\(entry.lowercased())-largest")
            }
            // A film that is open, in both sizes.
            for (name, letters) in [("film", []), ("film-largest", largest)] {
                try open(["-screen", "conversation", "-scenario", "everything", "-open", "tansy"] + letters, until: "chrome-composer")
                app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Film: Harbour.mp4'")).firstMatch.tap()
                XCTAssertTrue(app.buttons["film-play"].waitForExistence(timeout: 30), name)
                try shot(name)
            }
        }
    }

    private func codeBlock(_ letters: [String]) -> XCUIElement {
        app.launchArguments = ["-screen", "conversation", "-open", "ember", "-settingsTab", "more", "-stillMotion"] + letters + (look == "dark" ? ["-dark"] : [])
        app.launch()
        let block = app.buttons["open-moss-code"]
        XCTAssertTrue(block.waitForExistence(timeout: 40))
        for _ in 0..<8 where !block.isHittable { app.swipeUp() }
        Thread.sleep(forTimeInterval: 1)
        if !letters.isEmpty { try? shot("code-block-largest") }
        block.tap()
        return block
    }
    /// Whether the picture script put MOSS Code on this phone or took it off; anywhere else these two have nothing to draw (`MossCodeBlockUITests` has the row).
    private func mossCode(_ stands: String) -> Bool { ProcessInfo.processInfo.environment["MOSS_CODE"] == stands }
    /// The MOSS Code block on a phone without that app.
    func testMossCodeMissing() throws {
        guard mossCode("Missing") else { return }
        continueAfterFailure = true
        for look in ["light", "dark"] {
            self.look = look
            for (name, letters) in [("code-block-missing", []), ("code-block-missing-largest", ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])] {
                _ = codeBlock(letters)
                XCTAssertTrue(app.alerts.firstMatch.waitForExistence(timeout: 10))
                try shot(name)
            }
        }
    }
    /// And on one that has it: it comes to the front. (The system may ask first, as for any app that opens another.)
    func testMossCodeThere() throws {
        guard mossCode("There") else { return }
        _ = codeBlock([])
        let code = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        let ask = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.buttons["Open"]
        if !code.wait(for: .runningForeground, timeout: 5), ask.exists { print("IW the system asked first"); ask.tap() }
        XCTAssertTrue(code.wait(for: .runningForeground, timeout: 20))
        XCTAssertFalse(app.alerts.firstMatch.exists)
        XCTAssertTrue(code.buttons.firstMatch.waitForExistence(timeout: 30), "its first page")
        try shot("code-block-opened")
    }

    /// The iPad's right sidebar with MOSS Code's row, on its side and upright.
    private func codeRow(_ letters: [String], side: Bool) -> XCUIElement {
        app.launchArguments = ["-screen", "conversation", "-open", "ember", "-stillMotion"] + letters + (look == "dark" ? ["-dark"] : [])
        XCUIDevice.shared.orientation = .portrait
        app.launch()
        XCTAssertTrue(identified("chrome-composer").waitForExistence(timeout: 40))
        if side { Thread.sleep(forTimeInterval: 2); XCUIDevice.shared.orientation = .landscapeLeft }
        Thread.sleep(forTimeInterval: 3)
        let row = app.buttons["open-moss-code"]
        // Closed after every start, the sidebar still counts as there, outside the window.
        app.buttons["side-open"].firstMatch.tap()
        let stands = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in row.exists && row.isHittable }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [stands], timeout: 10), .completed, "the sidebar opens")
        Thread.sleep(forTimeInterval: 1)
        return row
    }
    /// Without that app: the row stands under the bot's own places, open and as a sign alone, and the press says what is missing on this iPad.
    func testMossCodePadMissing() throws {
        guard mossCode("Missing") else { return }
        continueAfterFailure = true
        for look in ["light", "dark"] {
            self.look = look
            for side in [true, false] {
                for (size, letters) in [("", []), ("-largest", ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])] {
                    let name = "code-row-\(side ? "side" : "upright")\(size)", row = codeRow(letters, side: side)
                    XCTAssertGreaterThan(row.frame.minY, app.buttons["side-Plugins"].frame.maxY - 1, "under the bot's own places")
                    XCTAssertLessThan(row.frame.maxY, app.buttons["side-settings"].frame.minY)
                    try shot(name)
                    row.tap()
                    XCTAssertTrue(app.alerts["MOSS Code isn’t on this iPad"].waitForExistence(timeout: 10), name)
                    try shot(name + "-missing")
                    app.alerts.buttons["OK"].tap()
                    XCTAssertTrue(row.waitForExistence(timeout: 10) && row.isHittable)
                    if size.isEmpty {
                        app.buttons["side-Library"].tap()
                        Thread.sleep(forTimeInterval: 2)
                        XCTAssertTrue(row.isHittable, "its sign stands beside an open page")
                        try shot(name + "-page")
                    }
                }
            }
        }
    }
    /// With it: it comes to the front.
    func testMossCodePadThere() throws {
        guard mossCode("There") else { return }
        codeRow([], side: true).tap()
        let code = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        let ask = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.buttons["Open"]
        if !code.wait(for: .runningForeground, timeout: 5), ask.exists { print("IW the system asked first"); ask.tap() }
        XCTAssertTrue(code.wait(for: .runningForeground, timeout: 20))
        XCTAssertFalse(app.alerts.firstMatch.exists)
        XCTAssertTrue(code.buttons.firstMatch.waitForExistence(timeout: 30), "its first page")
        try shot("code-row-opened")
    }

    /// Swiped on from a photo of the library to a film, which waits for a press. On whichever device runs it.
    func testSwipe() throws {
        continueAfterFailure = true
        for look in ["light", "dark"] {
            self.look = look
            for (name, letters) in [("swiped", []), ("swiped-largest", ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])] {
                app.launchArguments = ["-screen", "conversation", "-scenario", "keptFiles", "-open", "alpha", "-settingsTab", "library", "-libraryPhotos", "-stillMotion"] + letters + (look == "dark" ? ["-dark"] : [])
                app.launch()
                XCUIDevice.shared.orientation = UIDevice.current.userInterfaceIdiom == .pad ? .landscapeLeft : .portrait
                let photo = app.buttons["library-Photo 2.jpg"]
                XCTAssertTrue(photo.waitForExistence(timeout: 40))
                Thread.sleep(forTimeInterval: 2)
                photo.tap()
                XCTAssertTrue(app.buttons["zoom-close"].waitForExistence(timeout: 10))
                Thread.sleep(forTimeInterval: 1)
                app.swipeLeft(velocity: .fast)
                XCTAssertTrue(app.buttons["film-start"].waitForExistence(timeout: 10))
                Thread.sleep(forTimeInterval: 1)
                try shot(name)
            }
        }
    }

    /// The pictures of one message in their row: without a word, with some, of very different shapes with a document beside them, two and one. On whichever device runs it.
    func testPhotoRow() throws {
        continueAfterFailure = true
        for look in ["light", "dark"] {
            self.look = look
            for kind in ["five", "titled", "mixed", "two", "one"] {
                app.launchArguments = ["-screen", "conversation", "-scenario", "quiet", "-open", "alpha", "-settingsTab", "basic-row-\(kind)", "-stillMotion"] + (look == "dark" ? ["-dark"] : [])
                app.launch()
                XCUIDevice.shared.orientation = UIDevice.current.userInterfaceIdiom == .pad ? .landscapeLeft : .portrait
                let first = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Frame 1.jpg' OR label BEGINSWITH 'The whole bay' OR label BEGINSWITH 'The harbour'")).firstMatch
                XCTAssertTrue(first.waitForExistence(timeout: 40), kind)
                Thread.sleep(forTimeInterval: 2)
                try shot("photo-row-\(kind)")
                guard kind == "mixed" || kind == "five" else { continue }
                let was = first.frame
                first.swipeLeft()
                Thread.sleep(forTimeInterval: 1)
                XCTAssertTrue(!first.exists || first.frame.minX < was.minX - 100, "\(kind): the row is swiped on")
                if first.exists { XCTAssertEqual(first.frame.minY, was.minY, accuracy: 1, "the chat stays where it is") }
                try shot("photo-row-\(kind)-on")
            }
        }
    }

    /// A thread of replies: the chat with its lines, the whole thread one opens, and what a hold on a message offers. On whichever device runs it.
    func testThreads() throws {
        continueAfterFailure = true
        for look in ["light", "dark"] {
            self.look = look
            app.launchArguments = ["-screen", "conversation", "-open", "ember", "-stillMotion"] + (look == "dark" ? ["-dark"] : [])
            app.launch()
            XCUIDevice.shared.orientation = UIDevice.current.userInterfaceIdiom == .pad ? .landscapeLeft : .portrait
            let line = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Reply to: '")).firstMatch
            XCTAssertTrue(line.waitForExistence(timeout: 40))
            Thread.sleep(forTimeInterval: 3)
            try shot("replies")
            line.tap()
            XCTAssertTrue(identified("reply-thread").waitForExistence(timeout: 10))
            try shot("thread")
            // The chat again, and one of its messages held: the reactions over it and what can be done with it.
            app.buttons["Close thread"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.1)).tap()
            XCTAssertTrue(identified("reply-thread").waitForNonExistence(timeout: 10))
            let last = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'platform 3, not 5'")).firstMatch
            last.press(forDuration: 1)
            XCTAssertTrue(app.buttons["Another reaction"].waitForExistence(timeout: 10))
            try shot("held")
        }
    }

    /// Formulas wider than their bubble, at both sizes of the letters.
    func testFormulas() throws {
        continueAfterFailure = true
        let largest = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        let scenes: [(name: String, page: String, letters: [String])] = [("formulas", "basic-formulas-wide", []), ("formulas-largest", "basic-formulas-wide", largest),
                                                                         ("formulas-moved-largest", "basic-formulas-wide-moved", largest)]
        for look in ["light", "dark"] {
            self.look = look
            for scene in scenes {
                app.launchArguments = ["-screen", "conversation", "-scenario", "quiet", "-open", "alpha", "-settingsTab", scene.page, "-stillMotion"] + scene.letters + (look == "dark" ? ["-dark"] : [])
                app.launch()
                XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "reply-formula").firstMatch.waitForExistence(timeout: 40))
                Thread.sleep(forTimeInterval: 2)
                try shot(scene.name)
            }
        }
    }

    /// A report in several bubbles: the second one held, and the thread that the reply to it opens. On whichever device runs it.
    func testReport() throws {
        continueAfterFailure = true
        for look in ["light", "dark"] {
            self.look = look
            app.launchArguments = ["-screen", "conversation", "-scenario", "quiet", "-open", "alpha", "-settingsTab", "basic-words-report", "-stillMotion"] + (look == "dark" ? ["-dark"] : [])
            app.launch()
            let second = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'the guestbook' AND NOT label CONTAINS 'password'")).firstMatch
            XCTAssertTrue(second.waitForExistence(timeout: 40))
            Thread.sleep(forTimeInterval: 3)
            second.press(forDuration: 1)
            XCTAssertTrue(app.buttons["Another reaction"].waitForExistence(timeout: 10))
            try shot("report-held")
            app.launch()
            let line = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Reply to: '")).firstMatch
            XCTAssertTrue(line.waitForExistence(timeout: 40))
            Thread.sleep(forTimeInterval: 2)
            line.tap()
            XCTAssertTrue(identified("reply-thread").waitForExistence(timeout: 10))
            XCTAssertTrue(identified("reply-thread").descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Your reaction: '")).firstMatch.waitForExistence(timeout: 5))
            try shot("report-thread")
            // Its first bubble answered: over the keys there is no room for the whole report, and that bubble is in sight.
            app.launch()
            let first = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Your site runs' AND NOT label CONTAINS 'password'")).firstMatch
            XCTAssertTrue(first.waitForExistence(timeout: 40))
            Thread.sleep(forTimeInterval: 2)
            first.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.85)).press(forDuration: 1)
            XCTAssertTrue(app.buttons["Reply"].waitForExistence(timeout: 10))
            app.buttons["Reply"].tap()
            XCTAssertTrue(identified("reply-thread").waitForExistence(timeout: 10))
            Thread.sleep(forTimeInterval: 2)
            try shot("report-answer")
        }
    }
}
