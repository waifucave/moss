import XCTest

/// The drawn card's own buttons, on the fake, headless in a simulator. Allow answers only what was on screen: a cut part is
/// opened in place and read to its end, the heading has been in sight below the bars, and a list that grows when opened
/// grows where the person is reading, not out of sight behind the buttons.
final class CardGateUITests: XCTestCase {
    private var running: XCUIApplication?
    private func launch(_ args: [String]) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = args
        app.launch()
        running = app
        return app
    }
    /// On a failure the run keeps what was on screen: a screenshot and the view hierarchy, in the result bundle the
    /// workflow uploads.
    override func record(_ issue: XCTIssue) {
        var issue = issue
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = "screen at failure"; shot.lifetime = .keepAlways
        issue.add(shot)
        if let app = running, app.state == .runningForeground {
            let tree = XCTAttachment(string: app.debugDescription)
            tree.name = "view hierarchy at failure"; tree.lifetime = .keepAlways
            issue.add(tree)
        }
        super.record(issue)
    }
    /// Swipes a little at a time (up: towards the end) until `done`, failing if `guardrail` breaks first.
    private func scroll(_ app: XCUIApplication, up: Bool, tries: Int = 25, guardrail: () -> Void = {}, until done: () -> Bool) {
        for _ in 0..<tries {
            guardrail()
            if done() { return }
            let start = app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: up ? 0.6 : 0.4))
            let end = app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: up ? 0.4 : 0.6))
            start.press(forDuration: 0.05, thenDragTo: end)
            usleep(400_000)
        }
        guardrail()
    }

    /// One short drag that lands where it stops (no coasting): towards the top of the content when `towardsTop`.
    private func nudge(_ app: XCUIApplication, towardsTop: Bool) {
        let w = app.windows.firstMatch
        let start = w.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: towardsTop ? 0.45 : 0.5))
        let end = w.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: towardsTop ? 0.5 : 0.45))
        // An explicit speed: the `.slow` preset sometimes moved the content about five times as far as the finger.
        start.press(forDuration: 0.05, thenDragTo: end, withVelocity: XCUIGestureVelocity(rawValue: 60), thenHoldForDuration: 0.2)
        usleep(400_000)
    }

    /// The bar at the top of the screen: a bot's conversation draws its own (`bot-top`, its face and name) and hides the system's
    /// navigation bar; every other screen has the navigation bar.
    private func topBarFrame(_ app: XCUIApplication) -> CGRect {
        let own = app.descendants(matching: .any).matching(identifier: "bot-top").firstMatch
        // From the screen's top: what is in the status bar's zone above it is under the bar too.
        return own.exists ? CGRect(x: 0, y: 0, width: own.frame.width, height: own.frame.maxY) : app.navigationBars.firstMatch.frame
    }

    /// The path lines (`notes/file-N.md`, and the 15th `~/.ssh/authorized_keys`) wholly inside the band a person can see:
    /// from the navigation bar's bottom edge to the composer's top edge.
    @MainActor
    private func visiblePaths(_ app: XCUIApplication) -> Set<String> {
        // A live element's exists, frame and label each query the app again. Take one snapshot
        // per scroll position so every path and both edges are measured in the same frame.
        let window: XCUIElementSnapshot
        do {
            window = try app.windows.firstMatch.snapshot()
        } catch {
            XCTFail("Could not read the card window: \(error)")
            return []
        }
        var pending = [window]
        var header: CGRect?
        var navigationBar: CGRect?
        var composer: CGRect?
        var paths: [(String, CGRect)] = []
        while let node = pending.popLast() {
            if node.identifier == "bot-top" { header = node.frame }
            if node.identifier == "chrome-composer" { composer = node.frame }
            if node.elementType == .navigationBar { navigationBar = node.frame }
            if node.elementType == .staticText {
                let label = node.label
                if label.hasPrefix("notes/file-") || label == "~/.ssh/authorized_keys" {
                    paths.append((label, node.frame))
                }
            }
            pending.append(contentsOf: node.children)
        }
        guard let top = (header ?? navigationBar)?.maxY else {
            XCTFail("Missing the bar above the card")
            return []
        }
        let bottom = composer?.minY ?? window.frame.maxY
        var seen = Set<String>()
        for (label, frame) in paths where !frame.isEmpty && frame.minY >= top - 1 && frame.maxY <= bottom + 1 {
            seen.insert(label)
        }
        return seen
    }

    func testAllowWaitsUntilTheNinthPathIsOnScreen() throws {
        let app = launch(["-screen", "cards", "-scenario", "manyPaths"])
        let allow = app.buttons["Allow"].firstMatch
        XCTAssertTrue(allow.waitForExistence(timeout: 10))
        XCTAssertFalse(app.staticTexts["~/.ssh/authorized_keys"].exists, "the ninth path is cut at first")
        XCTAssertFalse(allow.isEnabled, "Allow is disabled while a part is cut")
        XCTAssertTrue(app.buttons["Deny"].firstMatch.isEnabled, "Deny never waits to be read")
        app.buttons["showAll-paths"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["~/.ssh/authorized_keys"].waitForExistence(timeout: 5), "Show all opens the list in place")
        XCTAssertFalse(allow.isEnabled, "the long reason is still cut")
        scroll(app, up: true, until: { app.buttons["showAll-reason"].firstMatch.isHittable })
        app.buttons["showAll-reason"].firstMatch.tap()
        scroll(app, up: true, until: { allow.isEnabled })
        if !allow.isEnabled {
            // Why it waits, as the card says it (for the log).
            for t in app.staticTexts.allElementsBoundByIndex where t.label.contains("first") { print("IW card says: \(t.label)") }
            print("IW title hittable: \(app.staticTexts["Change nine files?"].isHittable)")
        }
        XCTAssertTrue(allow.isEnabled, "every cut part opened and read to its end: Allow answers")
        app.terminate()
    }

    /// A bot asks to start a coding agent: one sentence, what it is asked to do, and what "Always" keeps under its button; it is
    /// answered here, from an engine that has words for it and from an older one that sent a table.
    @MainActor
    func testStartingAnAgentIsReadAndAnsweredHere() throws {
        for (scenario, heading, always) in [("startAgent", "Alpha wants to start OpenCode on Beta", "Always: Alpha may start OpenCode on Beta"), ("startAgentOld", "Start an agent", "Always: Alpha may start opencode on Beta")] {
            let app = launch(["-screen", "cards", "-scenario", scenario])
            let title = app.staticTexts[heading]
            XCTAssertTrue(title.waitForExistence(timeout: 10), heading)
            XCTAssertTrue(app.staticTexts[always].exists, always)
            XCTAssertFalse(app.staticTexts["target"].exists, "no table")
            let approve = app.buttons["Approve"].firstMatch
            scroll(app, up: true, until: { approve.isHittable && approve.isEnabled })
            XCTAssertTrue(approve.isEnabled, "the card is answered on the phone")
            approve.tap()
            XCTAssertTrue(title.waitForNonExistence(timeout: 10), "answered: the card goes")
            app.terminate()
        }
    }

    /// A bot asks to use an app, at the end of its conversation: the answer in view is pressed as the card stands there, and the
    /// others come into view when they are opened.
    @MainActor
    func testACardAboutAnAppIsAnsweredWhereItStands() throws {
        for (opens, answer) in [(false, "Always allow"), (true, "Allow once"), (true, "Refuse")] {
            let app = launch(["-screen", "conversation", "-scenario", "appAccess"])
            let title = app.staticTexts["Allow Alpha to use Notebook?"]
            XCTAssertTrue(title.waitForExistence(timeout: 10))
            XCTAssertTrue(app.staticTexts["Always allow counts for all bots and agents."].exists)
            XCTAssertFalse(app.buttons["Refuse"].exists, "the other answers wait behind More options")
            if opens {
                let more = app.buttons["More options"].firstMatch
                XCTAssertTrue(more.wait(for: \.isHittable, toEqual: true, timeout: 5), "in view as the card came in")
                more.tap()
            }
            let button = app.buttons[answer].firstMatch
            XCTAssertTrue(button.waitForExistence(timeout: 5))
            XCTAssertTrue(button.wait(for: \.isHittable, toEqual: true, timeout: 5), "\(answer) is in view with no scrolling")
            XCTAssertTrue(button.wait(for: \.isEnabled, toEqual: true, timeout: 5))
            button.tap()
            XCTAssertTrue(title.waitForNonExistence(timeout: 10), "answered: the card goes")
            app.terminate()
        }
    }

    /// A card of a kind, fields, shapes and an answer this phone has never heard of: each part under its heading, and the unknown answer answers.
    @MainActor
    func testACardOfThingsThisPhoneHasNeverHeardOfIsDrawnAndAnswered() throws {
        let app = launch(["-screen", "cards", "-scenario", "inventedCard"])
        let title = app.staticTexts["Alpha wants to book a picnic for Saturday"]
        XCTAssertTrue(title.waitForExistence(timeout: 10))
        for words in ["Where", "The meadow by the lake", "What to bring", "Lemon pasta salad", "The forecast", "A sketch of the spot"] {
            XCTAssertTrue(app.staticTexts[words].exists, words)
        }
        XCTAssertTrue(app.buttons["Book it"].exists); XCTAssertTrue(app.buttons["Not now"].exists)
        let later = app.buttons["Ask me on Friday"].firstMatch
        scroll(app, up: true, until: { later.isHittable && later.isEnabled })
        XCTAssertTrue(later.isEnabled)
        later.tap()
        XCTAssertTrue(title.waitForNonExistence(timeout: 10), "answered: the card goes")
        app.terminate()
    }

    func testTheProviderConsentCardDrawsItsProvider() throws {
        let app = launch(["-screen", "cards", "-scenario", "providerConsent"])
        XCTAssertTrue(app.staticTexts["Site"].waitForExistence(timeout: 10), "the host field is drawn with the desktop's label")
        XCTAssertTrue(app.staticTexts["fireworks"].exists, "the provider whose stored key is used is on screen")
        XCTAssertTrue(app.staticTexts["From"].exists)
        app.terminate()
    }

    /// The reviewer's case: in a conversation (opened at its bottom) a card at the foot lists 8 paths and 30 more, the
    /// 15th `~/.ssh/authorized_keys`. After "Show all 38" Allow stays disabled until the 15th path has been on screen and
    /// the list's end was reached.
    @MainActor
    func testInAConversationAnOpenedListMustBeReadBeforeAllow() throws {
        let app = launch(["-screen", "conversation", "-scenario", "longCardChat", "-open", "alpha"])
        let show = app.buttons["showAll-paths"].firstMatch
        XCTAssertTrue(show.waitForExistence(timeout: 10))
        let allow = app.buttons["Allow"].firstMatch
        XCTAssertFalse(allow.isEnabled)
        var seenPaths = visiblePaths(app)
        let before = seenPaths.count
        show.tap()
        sleep(1)
        let fifteenth = app.staticTexts["~/.ssh/authorized_keys"]
        let last = app.staticTexts["notes/file-38.md"]
        // Where everything is the moment after opening, printed so a failure below can be read from the log.
        func frameText(_ e: XCUIElement) -> String { e.exists ? "\(e.frame) hittable \(e.isHittable)" : "absent" }
        print("IW opened: allow \(frameText(allow)) enabled \(allow.isEnabled); 15th \(frameText(fifteenth)); last \(frameText(last)); window \(app.windows.firstMatch.frame); composer \(frameText(app.descendants(matching: .any).matching(identifier: "chrome-composer").firstMatch))")
        // The rule itself: opening is not reading. Allow is enabled exactly when every path has been inside the visible
        // band in some frame so far (the first ones before opening). How much opening shows at once depends on the OS
        // and the screen, so the count is printed, not assumed.
        let enabledAfterOpening = allow.isEnabled
        seenPaths.formUnion(visiblePaths(app))
        print("IW paths seen: \(before) before opening, \(seenPaths.count) of 38 after; Allow enabled \(enabledAfterOpening)")
        XCTAssertEqual(enabledAfterOpening, seenPaths.count == 38, "Allow is enabled exactly when every path has been on screen")
        var fifteenthSeen = fifteenth.exists && fifteenth.isHittable
        var lastSeen = last.exists && last.isHittable
        scroll(app, up: true, tries: 40, guardrail: {
            if fifteenth.exists && fifteenth.isHittable { fifteenthSeen = true }
            if last.exists && last.isHittable { lastSeen = true }
            if allow.isEnabled {
                XCTAssertTrue(fifteenthSeen, "Allow enabled before the 15th path was on screen")
                XCTAssertTrue(lastSeen, "Allow enabled before the list's last line was above the composer")
            }
        }, until: { allow.isEnabled })
        XCTAssertTrue(fifteenthSeen, "the 15th path was on screen")
        XCTAssertTrue(lastSeen, "the 38th path was on screen")
        XCTAssertTrue(allow.isEnabled, "read to the end: Allow answers")
        app.terminate()
    }

    /// A list too long for opening to show the rest at once (120 paths): Allow is disabled right after opening, and enables
    /// only after the last line has been on screen, every line before it having been seen too.
    @MainActor
    func testAHugeOpenedListIsNotReadByOpeningIt() throws {
        let app = launch(["-screen", "conversation", "-scenario", "hugeCardChat", "-open", "alpha"])
        let show = app.buttons["showAll-paths"].firstMatch
        XCTAssertTrue(show.waitForExistence(timeout: 10))
        let allow = app.buttons["Allow"].firstMatch
        XCTAssertFalse(allow.isEnabled)
        var seen = visiblePaths(app)
        show.tap()
        sleep(1)
        let enabledAfterOpening = allow.isEnabled
        seen.formUnion(visiblePaths(app))
        print("IW huge: \(seen.count) of 120 paths seen after opening; Allow enabled \(enabledAfterOpening); last seen \(seen.contains("notes/file-120.md"))")
        XCTAssertFalse(enabledAfterOpening, "opening is not reading: 120 paths do not fit")
        XCTAssertLessThan(seen.count, 120, "opening does not show all 120 at once")
        scroll(app, up: true, tries: 60, guardrail: {
            seen.formUnion(visiblePaths(app))
            if allow.isEnabled {
                XCTAssertTrue(seen.contains("notes/file-120.md"), "Allow enabled before the last line was on screen")
                XCTAssertEqual(seen.count, 120, "Allow enabled before every path was on screen")
            }
        }, until: { allow.isEnabled })
        print("IW huge: finished with \(seen.count) of 120 seen; Allow enabled \(allow.isEnabled)")
        XCTAssertTrue(seen.contains("notes/file-120.md"), "the last path was on screen")
        XCTAssertTrue(allow.isEnabled, "read to the end: Allow answers")
        app.terminate()
    }

    /// A card taller than the screen, opened at its bottom: its heading is out of sight (above, or under the bar), so
    /// Allow waits, with its reason on the card, until the heading has come into the visible part.
    func testATallCardOpenedAtItsBottomWaitsForItsHeading() throws {
        let app = launch(["-screen", "conversation", "-scenario", "tallCardChat", "-open", "alpha"])
        let allow = app.buttons["Allow"].firstMatch
        XCTAssertTrue(allow.waitForExistence(timeout: 10))
        sleep(2)
        let title = app.staticTexts["Run this command?"]
        print("IW tall at start: title \(title.exists ? "\(title.frame)" : "absent") bar \(topBarFrame(app)) allow \(allow.isEnabled)")
        XCTAssertFalse(allow.isEnabled, "opened at its bottom, the heading out of sight: Allow waits")
        if !(title.exists && title.isHittable) {
            XCTAssertFalse(allow.isEnabled, "the heading hasn't been on screen: Allow waits")
            XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label BEGINSWITH 'Scroll up to the top'")).firstMatch.exists, "it says why")
        }
        // Down towards the heading in short steps that don't coast, so it passes through the bar: while any of it is
        // under the bar Allow still waits, and it answers only once the heading is wholly below the bar.
        var underBarSeen = false
        var steps = 0
        func span(_ f: CGRect) -> String { String(format: "%.1f..%.1f", f.minY, f.maxY) }
        for i in 0..<80 {
            steps = i + 1
            // Two readings about half a second apart with no touch between them: a heading still moving without a finger shows.
            let first: CGRect? = title.exists ? title.frame : nil
            usleep(500_000)
            let second: CGRect? = title.exists ? title.frame : nil
            let heading = (first != nil && second != nil) ? "heading \(span(first!)) then \(span(second!))" : "heading absent"
            print("IW tall step \(i): \(heading) bar \(span(topBarFrame(app))) allow \(allow.isEnabled)")
            if title.exists {
                let t = title.frame, b = topBarFrame(app)
                if t.maxY > b.minY && t.minY < b.maxY - 1 {
                    XCTAssertFalse(allow.isEnabled, "the heading is under the bar: Allow waits")
                    underBarSeen = true
                }
                // Clearly in sight, not only past the bar's edge: what the system keeps clear under the bar reaches a little
                // lower than the bar's own frame, and a heading resting in that strip still waits.
                if t.minY >= b.maxY + 24 { break }
            }
            nudge(app, towardsTop: true)
        }
        print("IW tall loop end: steps \(steps) underBarSeen \(underBarSeen)")
        XCTAssertTrue(underBarSeen, "the heading passed under the bar on its way into sight")
        let waits = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Scroll ' OR label BEGINSWITH 'Open the' OR label BEGINSWITH 'Wait a moment'"))
        print("IW tall card says: \(waits.firstMatch.exists ? waits.firstMatch.label : "nothing to wait for")")
        sleep(1)
        scroll(app, up: true, until: { allow.isEnabled })
        XCTAssertTrue(allow.isEnabled, "the heading seen, nothing cut: Allow answers")
        app.terminate()
    }

    /// The keyboard opened, and a long message written, while a card waits at the conversation's end: the card's answers stay over the field.
    func testAWaitingCardStaysOverTheMessageFieldWhenTheKeyboardOpens() throws {
        let app = launch(["-screen", "conversation", "-open", "alpha", "-measureKeyboard"])
        let deny = app.buttons["Deny"].firstMatch, bar = app.descendants(matching: .any)["chrome-composer"].firstMatch
        XCTAssertTrue(deny.waitForExistence(timeout: 30))
        sleep(2)
        func stands(_ when: String) {
            print("IW card \(when): Deny \(deny.frame.minY)..\(deny.frame.maxY), the field from \(bar.frame.minY)")
            XCTAssertLessThanOrEqual(deny.frame.maxY, bar.frame.minY + 1, "\(when): the card's last answer is behind the message field")
            XCTAssertTrue(deny.isHittable, when)
        }
        stands("at rest")
        let field = bar.textViews.firstMatch.exists ? bar.textViews.firstMatch : bar.textFields.firstMatch
        field.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10))
        sleep(2)
        stands("with the keyboard")
        app.typeText("Could you also write up what changed this week, with the numbers from the sheet, and send it to the whole team before Friday")
        sleep(1)
        stands("with a long message")
        // How the card's side went with the field on its way: every picture of it, once the keyboard has gone again.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.05, dy: 0.3)).press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.05, dy: 0.98)),
                                                                                   withVelocity: .slow, thenHoldForDuration: 0.1)
        if app.keyboards.firstMatch.waitForNonExistence(timeout: 10) {
            let rows = app.staticTexts["keyboard-frames"].label.split(separator: "|").map { $0.split(separator: ",").compactMap { Double($0) } }.filter { $0.count == 4 }
            for i in stride(from: 0, to: min(rows.count, 60), by: 6) {
                print("IW card frame \(i) " + rows[i..<min(i + 6, rows.count)].map { String(format: "%.3f %.0f %.0f", $0[0] - rows[0][0], $0[1], $0[2]) }.joined(separator: " | "))
            }
        }
    }

    /// Waits until the message field stands over the open keyboard: on a slow runner the keyboard is in the tree well before it is on the screen.
    private func raised(_ app: XCUIApplication) {
        let bar = app.descendants(matching: .any)["chrome-composer"].firstMatch, by = Date().addingTimeInterval(30)
        while Date() < by, bar.frame.minY > app.frame.height * 0.7 { usleep(300_000) }
        XCTAssertLessThan(bar.frame.minY, app.frame.height * 0.7, "the keyboard has the field up")
    }

    /// The keyboard opens with the conversation, before the card has counted as seen: it stands with its heading in sight, and can be answered there or,
    /// where the space is too small for it, one scroll further.
    func testACardIsSeenWhenTheKeyboardOpensWithTheConversation() throws {
        let app = launch(["-screen", "conversation", "-open", "alpha", "-focus", "-draft", "Could you also write up what changed this week, with the numbers from the sheet, and send it to the whole team before Friday"])
        let deny = app.buttons["Deny"].firstMatch, allow = app.buttons["Allow"].firstMatch, bar = app.descendants(matching: .any)["chrome-composer"].firstMatch
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 30))
        XCTAssertTrue(deny.waitForExistence(timeout: 30))
        raised(app)
        sleep(4)
        let heading = app.staticTexts["Run a command?"].firstMatch.frame, asks = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Scroll up to the top'")).firstMatch.exists
        print("IW card with the conversation: bar \(topBarFrame(app).maxY), heading \(heading.minY), Deny \(deny.frame.minY)..\(deny.frame.maxY), the field from \(bar.frame.minY), asks for its top \(asks)")
        XCTAssertGreaterThanOrEqual(heading.minY, topBarFrame(app).maxY - 1.5, "its heading is under the top bar")
        XCTAssertLessThan(bar.frame.minY, app.frame.height * 0.7, "the keyboard is up while this is measured")
        XCTAssertFalse(asks, "its heading is in sight")
        XCTAssertTrue(allow.isEnabled)
        if deny.frame.maxY > bar.frame.minY {
            let w = app.windows.firstMatch
            w.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(forDuration: 0.05, thenDragTo: w.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2)), withVelocity: .slow, thenHoldForDuration: 0.2)
            sleep(1)
        }
        XCTAssertLessThanOrEqual(deny.frame.maxY, bar.frame.minY + 1, "its last answer is behind the message field")
        XCTAssertTrue(allow.isEnabled)
    }

    /// A card higher than the space over the keyboard, opened at its end: its heading comes into sight.
    func testATallCardStandsWithItsHeadingOverTheKeyboard() throws {
        let app = launch(["-screen", "conversation", "-scenario", "tallCardChat", "-open", "alpha", "-focus"])
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 30))
        let title = app.staticTexts["Run this command?"].firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 30))
        raised(app)
        sleep(4)
        let bar = app.descendants(matching: .any)["chrome-composer"].firstMatch, asks = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Scroll up to the top'")).firstMatch.exists
        print("IW tall card with the keyboard: bar \(topBarFrame(app).maxY), heading \(title.frame.minY)..\(title.frame.maxY), the field from \(bar.frame.minY), asks for its top \(asks)")
        XCTAssertGreaterThanOrEqual(title.frame.minY, topBarFrame(app).maxY - 1.5)
        XCTAssertLessThan(title.frame.maxY, bar.frame.minY)
        XCTAssertLessThan(bar.frame.minY, app.frame.height * 0.7, "the keyboard is up while this is measured")
        XCTAssertFalse(asks)
    }

    /// Reading further up while a card waits: the keyboard takes nobody to the end.
    func testTheKeyboardLeavesWhoeverReadsFurtherUpWhereTheyAre() throws {
        let app = launch(["-screen", "conversation", "-open", "alpha"])
        XCTAssertTrue(app.buttons["Deny"].firstMatch.waitForExistence(timeout: 30))
        sleep(2)
        for _ in 0..<8 { nudge(app, towardsTop: true) }
        let bar = app.descendants(matching: .any)["chrome-composer"].firstMatch, top = topBarFrame(app).maxY
        let words = app.staticTexts.allElementsBoundByIndex.first { $0.frame.minY > top + 40 && $0.frame.maxY < app.frame.height * 0.45 && $0.isHittable }
        // By its words from now on: its place among the texts changes with the keyboard.
        let said = try XCTUnwrap(words, "a line in the upper half").label
        let read = app.staticTexts.matching(NSPredicate(format: "label == %@", said)).firstMatch, before = read.frame.minY
        (bar.textViews.firstMatch.exists ? bar.textViews.firstMatch : bar.textFields.firstMatch).tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10))
        sleep(2)
        print("IW read \(said.prefix(30)): \(before) then \(read.frame.minY)")
        XCTAssertEqual(read.frame.minY, before, accuracy: 2)
    }

    /// One question replaced by another while an option is picked: the new one shows nothing ticked, the app doesn't
    /// crash (the first had four options, the second two), and Submit has nothing to send until the person chooses again.
    func testAQuestionReplacedWhileAnOptionIsPickedStartsClean() throws {
        let clock = Date()
        func at() -> String { String(format: "%.1f", Date().timeIntervalSince(clock)) }
        let app = launch(["-screen", "conversation", "-scenario", "questionSwitch", "-open", "alpha"])
        let fourth = app.buttons["Thursday"].firstMatch
        let found = fourth.waitForExistence(timeout: 30)
        print("IW switch: first question found \(found) \(at()) s after the launch call (the fake swaps it 45 s after it is first asked for)")
        XCTAssertTrue(found, "the first question, with four options")
        fourth.tap()
        let ticked = XCTWaiter.wait(for: [expectation(for: NSPredicate(format: "isSelected == true"), evaluatedWith: fourth)], timeout: 10) == .completed
        print("IW switch: Thursday picked \(ticked) at \(at()) s")
        XCTAssertTrue(ticked, "the fourth option is picked")
        let second = app.descendants(matching: .any)["Should the notes be public?"].waitForExistence(timeout: 90)
        print("IW switch: second question appeared \(second) at \(at()) s")
        XCTAssertTrue(second, "the second question took its place")
        XCTAssertEqual(app.state, .runningForeground, "no crash")
        XCTAssertFalse(app.buttons["Thursday"].exists, "the first question's options are gone")
        for label in ["Yes", "No"] { XCTAssertFalse(app.buttons[label].firstMatch.isSelected, "\(label) is not ticked: the person never chose it") }
        XCTAssertFalse(app.buttons["Submit"].firstMatch.isEnabled, "nothing chosen: nothing to submit")
        app.terminate()
    }

    /// A plugin OK on the phone: its checkboxes are drawn with the engine's ticks, the person's tick shows, Allow answers
    /// it; a card of twelve is cut at eight and Allow waits until the rest is opened and read.
    func testAPluginOKIsAnsweredWithItsCheckboxes() throws {
        let app = launch(["-screen", "cards", "-scenario", "pluginOK"])
        let mail = app.buttons["child-office-mail"].firstMatch
        XCTAssertTrue(mail.waitForExistence(timeout: 10), "the checkboxes are drawn")
        XCTAssertTrue(app.buttons["child-office"].firstMatch.isSelected, "ticked by the engine")
        XCTAssertFalse(mail.isSelected, "unticked by the engine")
        mail.tap()
        XCTAssertTrue(mail.isSelected, "the person's tick shows")
        let allow = app.buttons["Allow"].firstMatch
        scroll(app, up: true, until: { allow.isHittable && allow.isEnabled })
        XCTAssertTrue(allow.isEnabled, "seen whole, nothing cut: Allow answers")
        allow.tap()
        XCTAssertTrue(app.staticTexts["Turn on the Office plugin?"].waitForNonExistence(timeout: 10), "answered: the card goes")
        // Twelve checkboxes: cut at eight, and the last one is not on screen until opened.
        XCTAssertFalse(app.buttons["child-studio-12"].exists, "cut at eight")
        let show = app.buttons["showAll-children"].firstMatch
        scroll(app, up: true, until: { show.isHittable })
        show.tap()
        XCTAssertTrue(app.buttons["child-studio-12"].waitForExistence(timeout: 5), "opened in place")
        app.terminate()
    }

    /// A call of two questions: both are drawn, Submit waits until each has an answer, and then answers both together.
    func testACallOfTwoQuestionsIsAnsweredTogether() throws {
        let app = launch(["-screen", "conversation", "-open", "juniper"])
        XCTAssertTrue(app.descendants(matching: .any)["Which day should I book the train for?"].waitForExistence(timeout: 10), "the first question")
        XCTAssertTrue(app.descendants(matching: .any)["Which seats do you want?"].exists, "and the second, in the same box")
        let submit = app.buttons["Submit"].firstMatch
        XCTAssertFalse(submit.isEnabled, "nothing chosen")
        app.buttons["Saturday"].firstMatch.tap()
        XCTAssertFalse(submit.isEnabled, "the second question still has no answer")
        XCTAssertTrue(app.staticTexts["1 question still needs an answer."].exists, "it says why")
        let window = app.buttons["Window"].firstMatch
        scroll(app, up: true, until: { window.isHittable })
        // The box may still be moving after the scroll, and a tap then can land beside the option: wait until Window's
        // frame reads the same twice a short time apart and it is hittable (a fixed number of tries, then go on).
        var settledAfter = 0
        var previous: CGRect? = nil
        for i in 1...20 {
            let now: CGRect? = window.exists ? window.frame : nil
            if let now = now, now == previous, window.isHittable { settledAfter = i; break }
            previous = now
            usleep(300_000)
        }
        let frameNow = window.exists ? "\(window.frame)" : "absent"
        let settledText = settledAfter > 0 ? "settled after \(settledAfter) readings" : "not settled in 20 readings"
        print("IW two: Window frame \(frameNow) \(settledText), hittable \(window.isHittable)")
        // The second question is multi-select: a tap toggles. So one tap, then a long wait for it to be seen; a second tap
        // only when fresh readings all say the first did not take.
        let picked = NSPredicate(format: "isSelected == true")
        let clock = Date()
        window.tap()
        var pickSeen = XCTWaiter.wait(for: [expectation(for: picked, evaluatedWith: window)], timeout: 30) == .completed
        let waited = String(format: "%.1f", Date().timeIntervalSince(clock))
        print("IW two: Window selected \(pickSeen) after the first tap (waited \(waited) s)")
        if !pickSeen {
            let windowSelected = window.isSelected
            let submitEnabled = submit.isEnabled
            let stillNeedsOne = app.staticTexts["1 question still needs an answer."].exists
            print("IW two: readings before a second tap: Window selected \(windowSelected), Submit enabled \(submitEnabled), the line still on screen \(stillNeedsOne)")
            if !windowSelected && !submitEnabled && stillNeedsOne {
                window.tap()
                pickSeen = XCTWaiter.wait(for: [expectation(for: picked, evaluatedWith: window)], timeout: 30) == .completed
                print("IW two: Window selected \(pickSeen) after the second tap")
            }
        }
        XCTAssertTrue(pickSeen, "Window is picked")
        XCTAssertTrue(app.buttons["Saturday"].firstMatch.isSelected, "the first question's pick stays")
        let enabled = XCTWaiter.wait(for: [expectation(for: NSPredicate(format: "isEnabled == true"), evaluatedWith: submit)], timeout: 20) == .completed
        let saturdayKept = app.buttons["Saturday"].firstMatch.isSelected
        let lineLeft = app.staticTexts["1 question still needs an answer."].exists
        print("IW two: Submit enabled \(enabled); Window selected \(window.isSelected); Saturday selected \(saturdayKept); the line still on screen \(lineLeft)")
        XCTAssertTrue(enabled, "each question has an answer")
        submit.tap()
        XCTAssertTrue(app.descendants(matching: .any)["Which day should I book the train for?"].waitForNonExistence(timeout: 20), "answered: the box goes")
        app.terminate()
    }
}
