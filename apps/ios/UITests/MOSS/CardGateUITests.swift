import XCTest

/// The drawn card's own buttons, on the fake, headless in a simulator. Allow answers only what was on screen: a cut part is
/// opened in place and read to its end, the heading has been in sight below the bars, and a list that grows when opened
/// grows where the person is reading, not out of sight behind the buttons.
@MainActor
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
    private func nudge(_ app: XCUIApplication, towardsTop: Bool, by part: CGFloat = 0.05, speed: CGFloat = 60) {
        let w = app.windows.firstMatch
        let high = 0.5 - part, start = w.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: towardsTop ? high : 0.5))
        let end = w.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: towardsTop ? 0.5 : high))
        // An explicit speed: the `.slow` preset sometimes moved the content about five times as far as the finger.
        start.press(forDuration: 0.05, thenDragTo: end, withVelocity: XCUIGestureVelocity(rawValue: speed), thenHoldForDuration: 0.2)
        usleep(400_000)
    }

    /// The bar at the top of the screen: a bot's conversation draws its own (`bot-top`, its face and name) and hides the system's
    /// navigation bar; every other screen has the navigation bar.
    private func topBarFrame(_ app: XCUIApplication) -> CGRect {
        let own = app.descendants(matching: .any).matching(identifier: "bot-top").firstMatch
        // From the screen's top: what is in the status bar's zone above it is under the bar too.
        return own.exists ? CGRect(x: 0, y: 0, width: own.frame.width, height: own.frame.maxY) : app.navigationBars.firstMatch.frame
    }

    /// The path lines (`notes/file-N.md`, and the 15th `~/.ssh/authorized_keys`) wholly inside the band a person can see: from the navigation
    /// bar's bottom edge to the composer's top edge, or, for a card in the message box (the design of 2026-12-24), what its own scroll view shows.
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
        var pending: [(XCUIElementSnapshot, CGRect?)] = [(window, nil)]
        var header: CGRect?
        var navigationBar: CGRect?
        var composer: CGRect?
        var paths: [(String, CGRect, CGRect?)] = []
        while let (node, within) = pending.popLast() {
            if node.identifier == "bot-top" { header = node.frame }
            if node.identifier == "chrome-composer" { composer = node.frame }
            // The scroll view the line is in, where that one stands in the message box.
            let box = node.elementType == .scrollView && composer.map({ $0.insetBy(dx: -1, dy: -1).contains(node.frame) }) == true ? node.frame : within
            if node.elementType == .navigationBar { navigationBar = node.frame }
            if node.elementType == .staticText {
                let label = node.label
                if label.hasPrefix("notes/file-") || label == "~/.ssh/authorized_keys" {
                    paths.append((label, node.frame, box))
                }
            }
            pending.append(contentsOf: node.children.map { ($0, box) })
        }
        guard let top = (header ?? navigationBar)?.maxY else {
            XCTFail("Missing the bar above the card")
            return []
        }
        let bottom = composer?.minY ?? window.frame.maxY
        var seen = Set<String>()
        for (label, frame, box) in paths where !frame.isEmpty && frame.minY >= (box?.minY ?? top) - 1 && frame.maxY <= (box?.maxY ?? bottom) + 1 {
            seen.insert(label)
        }
        return seen
    }

    /// Behind the bell a card is a line; a press opens it in place (the design of 2026-12-24).
    private func openLine(_ app: XCUIApplication, _ title: String) {
        let line = app.buttons.matching(NSPredicate(format: "label ENDSWITH %@", ": " + title)).firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 10), title)
        line.tap()
        XCTAssertTrue(line.wait(for: \.isOpenLine, toEqual: true, timeout: 5), "\(title) opens")
    }
    /// What a card knows beside its question stands behind Details, open from the start where a part of it is cut short.
    private func openDetails(_ app: XCUIApplication) {
        let details = app.buttons["Details"].firstMatch
        XCTAssertTrue(details.waitForExistence(timeout: 5))
        if details.value as? String == "Closed" { details.tap() }
    }

    func testAllowWaitsUntilTheNinthPathIsOnScreen() throws {
        let app = launch(["-screen", "cards", "-scenario", "manyPaths"])
        openLine(app, "Change nine files?")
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

    /// A bot asks to start a coding agent: one sentence, and behind Details what it is asked to do and what "Always" keeps; it is
    /// answered here, from an engine that has words for it and from an older one that sent a table.
    func testStartingAnAgentIsReadAndAnsweredHere() throws {
        for (scenario, heading, always) in [("startAgent", "Alpha wants to start OpenCode on Beta", "Always: Alpha may start OpenCode on Beta"), ("startAgentOld", "Start an agent", "Always: Alpha may start opencode on Beta")] {
            let app = launch(["-screen", "cards", "-scenario", scenario])
            openLine(app, heading)
            let title = app.staticTexts[heading]
            XCTAssertTrue(title.waitForExistence(timeout: 10), heading)
            openDetails(app)
            XCTAssertTrue(app.staticTexts[always].waitForExistence(timeout: 5), always)
            XCTAssertFalse(app.staticTexts["target"].exists, "no table")
            let approve = app.buttons["Approve"].firstMatch
            scroll(app, up: true, until: { approve.isHittable && approve.isEnabled })
            XCTAssertTrue(approve.isEnabled, "the card is answered on the phone")
            approve.tap()
            XCTAssertTrue(title.waitForNonExistence(timeout: 10), "answered: the card goes")
            app.terminate()
        }
    }

    /// The app was put away and brought back: what the person reads after that counts, and the card takes a yes.
    func testACardReadAfterTheAppCameBackTakesAYes() throws {
        let app = launch(["-screen", "conversation", "-scenario", "longCardChat", "-open", "alpha"])
        let show = app.buttons["showAll-paths"].firstMatch, allow = app.buttons["Allow"].firstMatch
        XCTAssertTrue(show.waitForExistence(timeout: 20))
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: 20) || app.state == .runningBackgroundSuspended)
        app.activate()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 20))
        XCTAssertFalse(allow.isEnabled, "the list is still cut")
        XCTAssertTrue(show.wait(for: \.isHittable, toEqual: true, timeout: 10))
        show.tap()
        scroll(app, up: true, until: { allow.isEnabled })
        XCTAssertTrue(allow.isEnabled, "opened and read to its end")
    }

    /// A bot asks to use an app, at the end of its conversation: the answer in view is pressed as the card stands there, and the
    /// others come into view when they are opened.
    func testACardAboutAnAppIsAnsweredWhereItStands() throws {
        for (opens, answer) in [(false, "Always allow"), (true, "Allow once"), (true, "Refuse")] {
            let app = launch(["-screen", "conversation", "-scenario", "appAccess"])
            let title = app.staticTexts["Use Notebook?"]
            XCTAssertTrue(title.waitForExistence(timeout: 10))
            // (What Always means stands with the other answers since 2026-12-24.)
            let counts = app.staticTexts["Always allow counts for all bots and agents."]
            XCTAssertFalse(counts.exists)
            XCTAssertFalse(app.buttons["Refuse"].exists, "the other answers wait behind More options")
            if opens {
                let more = app.buttons["More options"].firstMatch
                XCTAssertTrue(more.wait(for: \.isHittable, toEqual: true, timeout: 5), "in view as the card came in")
                more.tap()
                XCTAssertTrue(counts.waitForExistence(timeout: 5))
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
    func testACardOfThingsThisPhoneHasNeverHeardOfIsDrawnAndAnswered() throws {
        let app = launch(["-screen", "cards", "-scenario", "inventedCard"])
        openLine(app, "Alpha wants to book a picnic for Saturday")
        openDetails(app)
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

    /// A card that is no bot's shows itself over the chat; a press opens it, and answered it is gone.
    func testACardOfNoChatShowsItselfAndOpens() throws {
        let app = launch(["-screen", "conversation", "-scenario", "looseCard", "-open", "alpha"])
        let line = app.buttons["loose-card"].firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 20), "the card shows itself over the chat")
        // On a page with the system's bar the bar moves down with it: its button stays in sight.
        let library = app.otherElements["phone-tabs"].buttons["Library"]
        XCTAssertTrue(library.waitForExistence(timeout: 10))
        library.tap()
        let panel = app.buttons["sidebar-open"].firstMatch
        XCTAssertTrue(panel.waitForExistence(timeout: 10))
        XCTAssertTrue(panel.isHittable)
        XCTAssertGreaterThanOrEqual(panel.frame.minY, line.frame.maxY - 1)
        line.tap()
        let deny = app.buttons["Deny"].firstMatch
        XCTAssertTrue(deny.waitForExistence(timeout: 10), "the press opens it")
        deny.tap()
        XCTAssertTrue(deny.waitForNonExistence(timeout: 10))
        app.terminate()
    }

    func testTheProviderConsentCardDrawsItsProvider() throws {
        let app = launch(["-screen", "cards", "-scenario", "providerConsent"])
        openLine(app, "Use your stored key for Alpha?")
        openDetails(app)
        XCTAssertTrue(app.staticTexts["Site"].waitForExistence(timeout: 10), "the host field is drawn with the desktop's label")
        XCTAssertTrue(app.staticTexts["fireworks"].exists, "the provider whose stored key is used is on screen")
        XCTAssertTrue(app.staticTexts["From"].exists)
        app.terminate()
    }

    /// The reviewer's case: in a conversation (opened at its bottom) a card at the foot lists 8 paths and 30 more, the
    /// 15th `~/.ssh/authorized_keys`. After "Show all 38" Allow stays disabled until the 15th path has been on screen and
    /// the list's end was reached.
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
        // In steps of about half the room the answers leave the words: every path has to stand in one of the pictures this takes.
        for _ in 0..<60 where !allow.isEnabled { nudge(app, towardsTop: false, by: 0.13, speed: 160); seen.formUnion(visiblePaths(app)) }
        scroll(app, up: true, tries: 1, guardrail: {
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

    /// A long card in the message box stands at its top, its heading in sight, and its answers under it from the start: a no is taken at once, a yes once its words were
    /// read to their end. (Until 2026-12-24 it
    /// stood at the foot of the conversation, opened at its bottom, and Allow waited for its heading; that rule is `CardsModel`'s, tested there.)
    func testATallCardStandsInTheBoxFromItsTop() throws {
        let app = launch(["-screen", "conversation", "-scenario", "tallCardChat", "-open", "alpha", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"])
        let allow = app.buttons["Allow"].firstMatch, title = app.staticTexts["Run this command?"].firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 30))
        sleep(2)
        let bar = topBarFrame(app)
        print("IW tall: heading \(title.frame) bar \(bar) allow \(allow.frame) hittable \(allow.isHittable)")
        XCTAssertGreaterThanOrEqual(title.frame.minY, bar.maxY - 1, "the heading is in sight under the bar")
        XCTAssertTrue(allow.isHittable, "its answers never have to be looked for")
        XCTAssertTrue(app.buttons["Deny"].firstMatch.isEnabled); XCTAssertFalse(allow.isEnabled, "its words go on below")
        scroll(app, up: true, until: { allow.isEnabled })
        XCTAssertTrue(allow.isHittable); XCTAssertTrue(allow.isEnabled, "the heading was seen, nothing is cut: Allow answers")
        allow.tap()
        XCTAssertTrue(allow.waitForNonExistence(timeout: 10), "answered: the card goes")
        app.terminate()
    }

    /// A waiting card stands where the message field is (the design of 2026-12-24): its answers are in reach over the tabs, and no field takes the
    /// keyboard over them. Answered, the field is back.
    func testAWaitingCardStandsInTheMessageFieldsPlace() throws {
        let app = launch(["-screen", "conversation", "-open", "alpha"])
        let deny = app.buttons["Deny"].firstMatch, bar = app.descendants(matching: .any)["chrome-composer"].firstMatch
        XCTAssertTrue(deny.waitForExistence(timeout: 30))
        sleep(2)
        XCTAssertTrue(deny.isHittable)
        let allow = app.buttons["Allow"].firstMatch, since = Date()
        XCTAssertEqual(XCTWaiter.wait(for: [expectation(for: NSPredicate(format: "enabled == true"), evaluatedWith: allow)], timeout: 10), .completed, "the whole card is in sight: a yes is taken")
        print(String(format: "IW waiting: Allow answers after %.1f s", Date().timeIntervalSince(since)))
        XCTAssertFalse(bar.textViews.firstMatch.exists || bar.textFields.firstMatch.exists, "a field stands beside the card")
        XCTAssertFalse(bar.staticTexts["kept-draft"].exists)
        deny.tap()
        XCTAssertTrue(deny.waitForNonExistence(timeout: 10))
        sleep(1)
        XCTAssertTrue(bar.textViews.firstMatch.exists || bar.textFields.firstMatch.exists, "answered: the field is back")
    }

    /// The conversation opened to write in, with a draft, while a card waits: the card has the field's place, whole and ready to be answered, and the draft
    /// is in the field once it was.
    func testACardIsReadyWhenTheConversationOpensToWriteIn() throws {
        let app = launch(["-screen", "conversation", "-open", "alpha", "-focus", "-draft", "Could you also write up what changed this week"])
        let deny = app.buttons["Deny"].firstMatch, allow = app.buttons["Allow"].firstMatch, bar = app.descendants(matching: .any)["chrome-composer"].firstMatch
        XCTAssertTrue(deny.waitForExistence(timeout: 30))
        sleep(4)
        let words = app.scrollViews["card-words"].firstMatch
        print("IW ready: words \(words.exists ? words.frame : .zero) heading \(words.staticTexts.firstMatch.frame) deny \(deny.frame) allow \(allow.isEnabled) keys \(app.keyboards.firstMatch.exists)")
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Scroll up to the top'")).firstMatch.exists, "the card stands whole in sight, but was not counted as seen")
        XCTAssertTrue(allow.isEnabled); XCTAssertTrue(deny.isHittable)
        let kept = bar.staticTexts["kept-draft"].firstMatch
        XCTAssertTrue(kept.waitForExistence(timeout: 10))
        XCTAssertEqual(kept.label, "Your draft is kept until you answer")
        deny.tap()
        XCTAssertTrue(deny.waitForNonExistence(timeout: 10))
        XCTAssertTrue(kept.waitForNonExistence(timeout: 10))
        sleep(1)
        let field = bar.textViews.firstMatch.exists ? bar.textViews.firstMatch : bar.textFields.firstMatch
        XCTAssertTrue((field.value as? String ?? "").hasPrefix("Could you also write up"), "the draft is there: \(field.value ?? "")")
    }

    /// A card that spends money, a little higher than its room: its words go on under the edge, so a yes waits for their last line.
    func testACardThatSpendsWaitsForItsLastLine() throws {
        // Also without motion and after a longer wait, as its pictures are taken.
        for (args, wait) in [([], 4), (["-stillMotion"], 14)] as [([String], UInt32)] {
            let app = launch(["-screen", "conversation", "-scenario", "pictureCard", "-open", "alpha"] + args)
            let once = app.buttons["Allow once"].firstMatch, always = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Always'")).firstMatch, deny = app.buttons["Deny"].firstMatch
            XCTAssertTrue(deny.waitForExistence(timeout: 30))
            sleep(wait)
            XCTAssertTrue(once.isHittable && always.isHittable && deny.isHittable, "its answers are in sight")
            XCTAssertTrue(app.staticTexts["card-price"].firstMatch.isHittable, "the price stands beside them")
            XCTAssertFalse(once.isEnabled || always.isEnabled, "its words go on below"); XCTAssertTrue(deny.isEnabled)
            scroll(app, up: true, until: { once.isEnabled })
            XCTAssertTrue(once.isEnabled && always.isEnabled)
            app.terminate()
        }
    }

    /// In the largest letters the answers would leave the words a slit: the card scrolls as one there, and a yes still waits for the last line.
    func testInTheLargestLettersACardScrollsAsOne() throws {
        let app = launch(["-screen", "conversation", "-scenario", "tallCardChat", "-open", "alpha", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        let allow = app.buttons["Allow"].firstMatch, title = app.staticTexts["Run this command?"].firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 30))
        sleep(4)
        XCTAssertTrue(title.isHittable, "it stands from its heading")
        XCTAssertFalse(app.scrollViews["card-words"].exists, "nothing scrolls inside the card")
        XCTAssertFalse(allow.isEnabled, "its words go on below")
        scroll(app, up: true, until: { allow.isEnabled && allow.isHittable })
        XCTAssertTrue(allow.isEnabled && allow.isHittable, "read to its end, with the answers under it")
        sleep(3)
        XCTAssertTrue(allow.isEnabled && allow.isHittable, "and it stays so")
    }

    /// The same with a card higher than the room it has: it stands from its heading, its answers under it, and a yes is taken once its words were read to their end.
    func testATallCardStandsFromItsTopWhenTheConversationOpensToWriteIn() throws {
        let app = launch(["-screen", "conversation", "-scenario", "tallCardChat", "-open", "alpha", "-focus", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"])
        let allow = app.buttons["Allow"].firstMatch, title = app.staticTexts["Run this command?"].firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 30))
        sleep(4)
        XCTAssertGreaterThanOrEqual(title.frame.minY, topBarFrame(app).maxY - 1.5, "its heading is under the top bar")
        XCTAssertTrue(title.isHittable, "nothing lies over its heading")
        XCTAssertTrue(allow.isHittable)
        scroll(app, up: true, until: { allow.isEnabled })
        XCTAssertTrue(allow.isHittable); XCTAssertTrue(allow.isEnabled)
    }

    /// Reading further up: the keyboard takes nobody to the end. (In a chat no card waits in: a card has the field's place.)
    func testTheKeyboardLeavesWhoeverReadsFurtherUpWhereTheyAre() throws {
        let app = launch(["-screen", "conversation", "-open", "ember"])
        XCTAssertTrue(app.descendants(matching: .any)["chrome-composer"].firstMatch.waitForExistence(timeout: 30))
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
        // The waiting card comes up below it and the chat goes with it: pressed on its way, the finger comes down on the option above (run 51758603183).
        AuditRunner.settle(app, name: "question", size: nil)
        fourth.tap()
        let ticked = XCTWaiter.wait(for: [expectation(for: NSPredicate(format: "isSelected == true"), evaluatedWith: fourth)], timeout: 10) == .completed
        print("IW switch: Thursday picked \(ticked) at \(at()) s")
        XCTAssertTrue(ticked, "the fourth option is picked")
        let second = app.descendants(matching: .any)["Should the notes be public?"].waitForExistence(timeout: 90)
        print("IW switch: second question appeared \(second) at \(at()) s")
        XCTAssertTrue(second, "the second question took its place")
        XCTAssertEqual(app.state, .runningForeground, "no crash")
        // The press answered the first one (since 2026-12-24 nothing has to be submitted): it stays as it was answered and takes no more presses.
        XCTAssertFalse(app.buttons["Thursday"].exists && app.buttons["Thursday"].firstMatch.isEnabled, "the first question can't be answered again")
        for label in ["Yes", "No"] { XCTAssertFalse(app.buttons[label].firstMatch.isSelected, "\(label) is not ticked: the person never chose it") }
        // (A question that takes one answer has no button of its own since 2026-12-24: the press is the answer.)
        XCTAssertFalse(app.buttons["Done"].exists)
        app.terminate()
    }

    /// A plugin OK on the phone: its checkboxes are drawn with the engine's ticks, the person's tick shows, Allow answers
    /// it; a card of twelve is cut at eight and Allow waits until the rest is opened and read.
    func testAPluginOKIsAnsweredWithItsCheckboxes() throws {
        let app = launch(["-screen", "cards", "-scenario", "pluginOK"])
        openLine(app, "Turn on the Office plugin?")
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
        openLine(app, "Turn on the Studio pack?")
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
        // Each question is a bubble of its own; the one that takes several answers has a Done (the design of 2026-12-24; it was one card with Submit).
        let done = app.buttons["Done"].firstMatch
        XCTAssertFalse(done.isEnabled, "nothing chosen")
        app.buttons["Saturday"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Saturday"].firstMatch.wait(for: \.isSelected, toEqual: true, timeout: 10))
        XCTAssertFalse(done.isEnabled, "the second question still has no answer")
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
            let doneEnabled = done.isEnabled
            print("IW two: readings before a second tap: Window selected \(windowSelected), Done enabled \(doneEnabled)")
            if !windowSelected && !doneEnabled {
                window.tap()
                pickSeen = XCTWaiter.wait(for: [expectation(for: picked, evaluatedWith: window)], timeout: 30) == .completed
                print("IW two: Window selected \(pickSeen) after the second tap")
            }
        }
        XCTAssertTrue(pickSeen, "Window is picked")
        XCTAssertTrue(app.buttons["Saturday"].firstMatch.isSelected, "the first question's pick stays")
        let enabled = XCTWaiter.wait(for: [expectation(for: NSPredicate(format: "isEnabled == true"), evaluatedWith: done)], timeout: 20) == .completed
        let saturdayKept = app.buttons["Saturday"].firstMatch.isSelected
        print("IW two: Done enabled \(enabled); Window selected \(window.isSelected); Saturday selected \(saturdayKept)")
        XCTAssertTrue(enabled, "each question has an answer")
        done.tap()
        // Answered, the questions stay with what was picked, and take no more presses.
        XCTAssertTrue(done.waitForNonExistence(timeout: 20))
        XCTAssertTrue(app.buttons["Saturday"].firstMatch.wait(for: \.isEnabled, toEqual: false, timeout: 10))
        XCTAssertTrue(app.buttons["Saturday"].firstMatch.isSelected); XCTAssertTrue(app.buttons["Window"].firstMatch.isSelected)
        app.terminate()
    }
}

private extension XCUIElement {
    /// A line behind the bell says so while it is open.
    var isOpenLine: Bool { value as? String == "Open" }
}
