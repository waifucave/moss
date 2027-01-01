import XCTest
import UIKit

/// The top of a bot's conversation: the bot's live face large and centred, its name on a glass capsule under it, a round
/// drawer button at the left. The conversation passes under it. Each test prints `BOTTOP …` lines.
@MainActor
final class BotTopUITests: XCTestCase {
    private func launch(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation", "-stillMotion"] + extra
        app.launch()
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    /// The top's face and name read as one element named for the bot: the face is drawn above the capsule, so the element
    /// is taller than the face alone (64 pt) and reaches down to the capsule's bottom edge.
    func testTranscriptFadesUnderTheHeaderWithoutASlab() throws {
        for dark in [false, true] {
            let app = launch(["-scenario", "headerFade", "-scrollTop"] + (dark ? ["-dark"] : []))
            let header = element(app, "bot-top")
            XCTAssertTrue(header.waitForExistence(timeout: 30))
            let transcript = app.scrollViews["conversation-transcript"].firstMatch
            XCTAssertTrue(transcript.waitForExistence(timeout: 15))
            let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.6, dy: 0.66))
            start.press(forDuration: 0.1, thenDragTo: start.withOffset(CGVector(dx: 0, dy: -230)),
                        withVelocity: .slow, thenHoldForDuration: 0.3)
            let shot = XCUIScreen.main.screenshot()
            let pixels = try XCTUnwrap(BotTopEdgeUITests.Pixels(shot.image))
            let width = app.windows.firstMatch.frame.width
            let k = CGFloat(pixels.w) / width
            let edge = header.frame.maxY
            // The gutter is bare page above and below the edge, including in dark mode.
            let gutter = (0...32).map { pixels.luma(Int(8 * k), Int((edge - 16 + CGFloat($0)) * k)) }
            XCTAssertLessThan((gutter.max() ?? 1) - (gutter.min() ?? 0), 0.045)
            // Measure the solid part of the tall outgoing bubble away from its text and from the face.
            let profile = (-65...16).map { pixels.redness(Int((width - 32) * k), Int((edge + CGFloat($0)) * k)) }
            let full = try XCTUnwrap(profile.last)
            print("IW header dark=\(dark) red profile \(profile.map(Int.init))")
            XCTAssertGreaterThan(full, 80)
            XCTAssertLessThan(profile.first ?? full, full * 0.65)
            XCTAssertGreaterThan(profile.filter { $0 > full * 0.15 && $0 < full * 0.9 }.count, 3,
                                 "A soft fade has several intermediate rows")
            app.terminate()
        }
    }

    func testTheTopShowsTheBotsFaceAndItsName() {
        let app = launch()
        let name = element(app, "bot-top-name")
        XCTAssertTrue(name.waitForExistence(timeout: 20), "the top has the bot's name element (face and name)")
        XCTAssertEqual(name.label, "Alpha", "it reads as the bot's name")
        let f = name.frame
        print("BOTTOP name element frame \(f)")
        XCTAssertGreaterThanOrEqual(f.height, 76, "the face (64 pt) is above the name's capsule, in the same element")
        XCTAssertGreaterThanOrEqual(f.width, 64, "wide enough for the face")
        let drawer = app.buttons["drawer-open"].frame
        let bell = app.buttons["bell"].frame
        XCTAssertEqual(drawer.midY, bell.midY, accuracy: 1)
        XCTAssertEqual(f.minY + 32, drawer.midY, accuracy: 2, "Face and buttons share a row")
        let centre = f.midX
        XCTAssertEqual(centre, app.windows.firstMatch.frame.midX, accuracy: 2, "centred at the top")
    }

    func testSwipeRepliesAndAHoldOffersReplyAndCopy() {
        // (Without a waiting card, which has the message field's place.)
        let app = launch(["-scenario", "quiet", "-scrollTop"])
        let bubble = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'You: Can you ship the docs fix tonight?'")).firstMatch
        XCTAssertTrue(bubble.waitForExistence(timeout: 30))
        let underTheName = element(app, "bot-top-name").frame.maxY + 40
        bubble.swipeLeft()
        // A reply is written in the message's thread (2026-12-24). While it is open what lies behind it isn't read out, the bot's name too.
        let thread = element(app, "reply-thread")
        XCTAssertTrue(thread.waitForExistence(timeout: 10))
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10))
        // Beside its messages, under the bar with the bot's name: with the keyboard up the button begins behind that bar and ends at the message box.
        XCTAssertTrue(app.buttons["Close thread"].exists)
        app.windows.firstMatch.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 40, dy: underTheName)).tap()
        XCTAssertTrue(thread.waitForNonExistence(timeout: 10))
        bubble.press(forDuration: 0.8)
        XCTAssertTrue(app.buttons["Reply"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["Copy"].exists)
        // (Reply and Copy only: the owner's picture of 2026-12-24.)
        XCTAssertFalse(app.buttons["Select Text"].exists)
    }

    /// A drag that goes mostly up is the list's, however far it also goes to the left.
    func testADragMostlyUpScrollsAndAnswersNothing() {
        let app = launch(["-scrollTop"])
        let bubble = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'You: Can you ship the docs fix tonight?'")).firstMatch
        XCTAssertTrue(bubble.waitForExistence(timeout: 30))
        let before = bubble.frame
        let from = bubble.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        from.press(forDuration: 0.01, thenDragTo: from.withOffset(CGVector(dx: -80, dy: -160)))
        XCTAssertFalse(element(app, "reply-thread").waitForExistence(timeout: 3))
        XCTAssertTrue(!bubble.exists || bubble.frame.minY < before.minY - 60, "the list went with the finger: \(before) to \(bubble.exists ? bubble.frame : .zero)")
    }

    /// A swipe to the right opens the side panel and one back closes it; a drag that goes mostly up is the list's.
    func testASwipeOpensAndClosesTheSidePanel() {
        let app = launch(["-scrollTop"])
        XCTAssertTrue(app.scrollViews["conversation-transcript"].firstMatch.waitForExistence(timeout: 30))
        let window = app.windows.firstMatch, close = app.buttons["Close the side panel"]
        func drag(from x: CGFloat, by way: CGVector) {
            let from = window.coordinate(withNormalizedOffset: CGVector(dx: x, dy: 0.5))
            from.press(forDuration: 0.01, thenDragTo: from.withOffset(way), withVelocity: .fast, thenHoldForDuration: 0)
        }
        // (From the bare page beside the messages.)
        drag(from: 0.75, by: CGVector(dx: 80, dy: -160))
        XCTAssertFalse(close.waitForExistence(timeout: 3))
        drag(from: 0.3, by: CGVector(dx: 140, dy: 0))
        XCTAssertTrue(close.waitForExistence(timeout: 10))
        drag(from: 0.8, by: CGVector(dx: -140, dy: 0))
        XCTAssertTrue(close.waitForNonExistence(timeout: 10))
    }

    func testPairingWaitsForTheComputer() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "pairWords", "-stillMotion"]
        app.launch()
        XCTAssertTrue(app.staticTexts["Waiting for Studio"].waitForExistence(timeout: 30))
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'maple'")).firstMatch.exists)
        XCTAssertFalse(app.buttons["They match"].exists)
    }

    /// Run, pause and edit where the routine stands: what was changed is there once the sheet closes.
    func testARoutineIsRunPausedAndEditedHere() {
        let app = launch(["-scenario", "quiet"])
        let tab = app.otherElements["phone-tabs"].buttons["Routines"]
        XCTAssertTrue(tab.waitForExistence(timeout: 30))
        tab.tap()
        let edit = app.buttons["Edit Morning summary"]
        XCTAssertTrue(edit.waitForExistence(timeout: 10))
        let row = { (words: String) in app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Morning summary' AND label CONTAINS %@", words)).firstMatch }
        // The edit sign opens it; Run now and Pause stand in there, under the fields.
        func press(_ id: String) {
            edit.tap()
            let button = app.buttons[id]
            XCTAssertTrue(app.textFields["routine-name"].waitForExistence(timeout: 15))
            for _ in 0..<6 where !button.exists || !button.isHittable { app.swipeUp() }
            button.tap()
        }
        press("routine-run")
        XCTAssertTrue(row("Running now").waitForExistence(timeout: 15))
        press("routine-pause")
        XCTAssertTrue(row("Paused").waitForExistence(timeout: 15))
        // Under Active it isn't any more, under Paused it is.
        app.buttons["Active"].firstMatch.tap()
        XCTAssertTrue(edit.waitForNonExistence(timeout: 15))
        app.buttons["Paused"].firstMatch.tap()
        XCTAssertTrue(edit.waitForExistence(timeout: 15))
        edit.tap()
        let name = app.textFields["routine-name"]
        XCTAssertTrue(name.waitForExistence(timeout: 15))
        XCTAssertFalse(app.buttons["Save"].isEnabled, "nothing is changed yet")
        app.buttons["Every"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Save"].isEnabled)
        app.buttons["Save"].tap()
        XCTAssertTrue(name.waitForNonExistence(timeout: 15))
        XCTAssertTrue(row("Every hour").waitForExistence(timeout: 15))
    }

    /// At the largest letters too the seven days are of one size on one line, and a name longer than its field is whole in it and is written on.
    func testTheFormsDaysAreOfOneSizeAndALongNameIsWrittenOn() {
        for more in [[], ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]] {
            let app = launch(["-open", "alpha", "-settingsTab", "routine-edit"] + more)
            let name = element(app, "routine-name")
            XCTAssertTrue(name.waitForExistence(timeout: 40))
            XCTAssertEqual(name.value as? String, "Morning summary")
            XCTAssertTrue(app.buttons["Cancel"].firstMatch.wait(for: \.isHittable, toEqual: true, timeout: 10))
            XCTAssertTrue(app.buttons["Save"].firstMatch.exists)
            if !more.isEmpty {
                let traits = UITraitCollection(preferredContentSizeCategory: .accessibilityExtraExtraExtraLarge)
                let font = UIFont.preferredFont(forTextStyle: .body, compatibleWith: traits)
                let words = "Morning summary" as NSString
                if words.size(withAttributes: [.font: font]).width > name.frame.width {
                    XCTAssertGreaterThanOrEqual(name.frame.height, 2 * font.lineHeight - 1, "the name needs two lines")
                }
            }
            XCTAssertTrue(app.buttons["Monday"].waitForExistence(timeout: 40))
            let days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].map { app.buttons[$0].frame }
            for day in days {
                XCTAssertEqual(day.minY, days[0].minY, accuracy: 0.5)
                XCTAssertEqual(day.height, days[0].height, accuracy: 0.5)
                XCTAssertEqual(day.width, days[0].width, accuracy: 0.5)
            }
            XCTAssertGreaterThanOrEqual(days[0].height, 44)
        }
        let app = launch(["-scenario", "everything", "-open", "juniper", "-settingsTab", "routine-edit:juniper-ferry"]), long = "Look up the ferry timetable for the weekend trips"
        let name = app.textFields["routine-name"]
        XCTAssertTrue(name.waitForExistence(timeout: 40))
        XCTAssertEqual(name.value as? String, long)
        name.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 15))
        name.typeText("X")
        let written = name.value as? String ?? ""
        XCTAssertEqual(written.count, long.count + 1, written)
        XCTAssertTrue(app.buttons["Save"].isEnabled)
    }

    /// What a Slack message starts is changed in its fields. While its plugin looks whether that works the form says so and can be closed; the routine then says it.
    func testWhatAMessageStartsIsChangedHereAndTheFormCanBeClosedWhileItIsChecked() {
        let app = launch(["-scenario", "everything", "-open", "tansy", "-slowCheck"])
        let tab = app.otherElements["phone-tabs"].buttons["Routines"]
        XCTAssertTrue(tab.waitForExistence(timeout: 30))
        tab.tap()
        let edit = app.buttons["Edit Tell me when Anna writes"]
        for _ in 0..<8 where !edit.waitForExistence(timeout: 3) || !edit.isHittable { app.swipeUp() }
        edit.tap()
        let words = app.descendants(matching: .any)["routine-field-words"].firstMatch
        XCTAssertTrue(words.waitForExistence(timeout: 15))
        XCTAssertFalse(app.buttons["Save"].isEnabled, "nothing is changed yet")
        words.tap()
        words.typeText("parcel")
        XCTAssertTrue(app.buttons["Save"].isEnabled)
        app.buttons["Save"].tap()
        let says = app.staticTexts["routine-why"]
        XCTAssertTrue(says.waitForExistence(timeout: 15))
        XCTAssertTrue(says.label.hasPrefix("Checking that this works."), says.label)
        app.buttons["Close"].firstMatch.tap()
        XCTAssertTrue(words.waitForNonExistence(timeout: 15))
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Tell me when Anna writes' AND label CONTAINS 'Checking the change.'")).firstMatch.waitForExistence(timeout: 15))
    }

    private func assertMint(_ element: XCUIElement) throws {
        let shot = element.screenshot()
        let pixels = try XCTUnwrap(BotTopEdgeUITests.Pixels(shot.image))
        var matching = 0
        for i in stride(from: 0, to: pixels.data.count, by: 4) {
            if abs(Int(pixels.data[i]) - 61) < 24 && abs(Int(pixels.data[i + 1]) - 190) < 24 &&
                abs(Int(pixels.data[i + 2]) - 139) < 24 { matching += 1 }
        }
        XCTAssertGreaterThan(matching, 100, "the rendered face uses the saved mint colour")
    }

    /// (A press on the face opens the bot's look since 2026-12-24.)
    func testTheRoutinesTabOpensThemAndReturnsToChat() {
        let app = launch()
        let face = element(app, "bot-top-name")
        XCTAssertTrue(face.waitForExistence(timeout: 30))
        app.otherElements["phone-tabs"].buttons["Routines"].tap()
        XCTAssertTrue(app.navigationBars["Routines"].waitForExistence(timeout: 10))
        let routine = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Morning summary'")).firstMatch
        XCTAssertTrue(routine.waitForExistence(timeout: 10))
        app.otherElements["phone-tabs"].buttons["Library"].tap()
        XCTAssertTrue(app.navigationBars["Library"].waitForExistence(timeout: 10))
        app.otherElements["phone-tabs"].buttons["Chat"].tap()
        XCTAssertTrue(app.navigationBars["Routines"].waitForNonExistence(timeout: 10))
        XCTAssertTrue(face.waitForExistence(timeout: 10))
    }

    /// A press on the face or the name opens the bot's look, a page of its own (the design of 2026-12-24; it was a hold, and a tab of its settings).
    func testTheFaceOpensTheLookWhichChangesTheHeaderAndDrawerWithoutRelaunch() throws {
        let app = launch()
        let face = element(app, "bot-top-name")
        XCTAssertTrue(face.waitForExistence(timeout: 30))
        XCTAssertTrue(app.scrollViews["conversation-transcript"].firstMatch.waitForExistence(timeout: 15))
        face.tap()
        XCTAssertTrue(app.navigationBars["Customize"].waitForExistence(timeout: 10))
        let mint = app.buttons["look-color-mint"]
        XCTAssertTrue(mint.waitForExistence(timeout: 10))
        mint.tap()
        let done = app.buttons["Done"].firstMatch
        XCTAssertTrue(done.waitForExistence(timeout: 10))
        done.tap()
        XCTAssertTrue(face.waitForExistence(timeout: 10))
        XCTAssertTrue((face.value as? String)?.contains("mint") == true)
        XCTAssertFalse(element(app, "settings-tab-phone").exists)
        try assertMint(face)
        app.buttons["drawer-open"].tap()
        let drawerFace = app.buttons["rail-bot-alpha"]
        XCTAssertTrue(drawerFace.waitForExistence(timeout: 10))
        try assertMint(drawerFace)
    }

    func testScrollingUpShowsJumpAndReturningHidesIt() {
        let app = launch(["-scenario", "visualReply"])
        let transcript = app.scrollViews["conversation-transcript"].firstMatch
        XCTAssertTrue(transcript.waitForExistence(timeout: 30))
        let jump = app.buttons["jump-to-end"]
        XCTAssertFalse(jump.exists)
        transcript.swipeDown()
        XCTAssertTrue(jump.waitForExistence(timeout: 10))
        let bar = element(app, "chrome-composer")
        XCTAssertEqual(bar.frame.minY - jump.frame.maxY, 8, accuracy: 2)
        let tabs = app.otherElements["phone-tabs"]
        XCTAssertGreaterThanOrEqual(transcript.frame.maxY, tabs.frame.maxY - 1, "The scroll surface continues behind the whole bar")
        XCTAssertEqual(jump.frame.midX, bar.frame.midX, accuracy: 2)
        let field = bar.textViews.firstMatch.exists ? bar.textViews.firstMatch : bar.textFields.firstMatch
        field.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10))
        XCTAssertTrue(jump.isHittable)
        transcript.coordinate(withNormalizedOffset: CGVector(dx: 0.03, dy: 0.35)).tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 10))
        jump.tap()
        XCTAssertTrue(jump.waitForNonExistence(timeout: 10))
        transcript.swipeDown()
        XCTAssertTrue(jump.waitForExistence(timeout: 10))
        transcript.swipeUp(velocity: .fast)
        XCTAssertTrue(jump.waitForNonExistence(timeout: 10))
    }

    /// The newest first, all over the person's bots and sessions; a press opens one, and one that lies only on an environment that is off stays shut.
    func testFilesShowNewestFirstAndOpen() {
        let app = launch(["-scenario", "keptFiles"])
        XCTAssertTrue(app.otherElements["phone-tabs"].buttons["Library"].waitForExistence(timeout: 30))
        app.otherElements["phone-tabs"].buttons["Library"].tap()
        let newest = app.buttons["library-Trip plan.pdf"], second = app.buttons["library-Harbour.jpg"], notes = app.buttons["library-Notes from the call.md"], off = app.buttons["library-Photos.zip"]
        XCTAssertTrue(newest.waitForExistence(timeout: 10))
        XCTAssertEqual(newest.frame.midY, second.frame.midY, accuracy: 2, "the first row of the grid")
        XCTAssertLessThan(newest.frame.midX, second.frame.midX)
        XCTAssertLessThan(newest.frame.midY, notes.frame.midY)
        let preview = app.navigationBars.matching(NSPredicate(format: "identifier CONTAINS 'Notes' OR label CONTAINS 'Notes'")).firstMatch
        off.tap()
        XCTAssertFalse(app.navigationBars.matching(NSPredicate(format: "identifier CONTAINS 'Photos'")).firstMatch.waitForExistence(timeout: 3))
        notes.tap()
        // The system's preview, with the file's name.
        XCTAssertTrue(preview.waitForExistence(timeout: 15) || app.otherElements["QLPreviewControllerView"].exists)
    }

    /// A film of the conversation fills the screen out of its place, plays, and goes back; in the library a picture does the same.
    func testAFilmAndAPictureOpenOutOfTheirPlaceAndGoBack() {
        let app = launch(["-scenario", "everything", "-open", "tansy"])
        let film = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Film: Harbour.mp4'")).firstMatch
        XCTAssertTrue(film.waitForExistence(timeout: 30))
        film.tap()
        let close = app.buttons["zoom-close"]
        XCTAssertTrue(close.waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["film-play"].waitForExistence(timeout: 30), "it is here and plays")
        XCTAssertTrue(app.buttons["zoom-share"].waitForExistence(timeout: 5))
        close.tap()
        XCTAssertTrue(close.waitForNonExistence(timeout: 10))
        XCTAssertTrue(film.isHittable)
        app.otherElements["phone-tabs"].buttons["Library"].tap()
        let picture = app.buttons["library-Album page.png"]
        XCTAssertTrue(picture.waitForExistence(timeout: 10))
        picture.tap()
        XCTAssertTrue(close.waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["film-play"].exists)
        close.tap()
        XCTAssertTrue(close.waitForNonExistence(timeout: 10))
        XCTAssertTrue(picture.exists)
    }

    /// Every file of the person's: found by name, opened, and deleted after one question.
    func testTheLibraryFindsOpensAndDeletes() {
        let app = launch(["-scenario", "keptFiles"])
        XCTAssertTrue(app.otherElements["phone-tabs"].buttons["Library"].waitForExistence(timeout: 30))
        app.otherElements["phone-tabs"].buttons["Library"].tap()
        let plan = app.buttons["library-Trip plan.pdf"], budget = app.buttons["library-Budget 2027.xlsx"]
        XCTAssertTrue(plan.waitForExistence(timeout: 10))
        XCTAssertLessThan(plan.frame.midY, budget.frame.midY)
        plan.press(forDuration: 1.2)
        let delete = app.buttons["Delete"].firstMatch
        XCTAssertTrue(delete.waitForExistence(timeout: 10))
        delete.tap()
        let ask = app.alerts["Delete Trip plan.pdf?"]
        XCTAssertTrue(ask.waitForExistence(timeout: 10))
        ask.buttons["Delete"].tap()
        XCTAssertTrue(plan.waitForNonExistence(timeout: 10))
        // A tab shows one kind alone; the search goes over the names.
        app.buttons["Tables"].firstMatch.tap()
        XCTAssertTrue(app.buttons["library-Harbour.jpg"].waitForNonExistence(timeout: 10))
        XCTAssertTrue(budget.waitForExistence(timeout: 10))
        app.buttons["All"].firstMatch.tap()
        XCTAssertTrue(app.buttons["library-Harbour.jpg"].waitForExistence(timeout: 10))
        let field = app.searchFields["library-search"]
        field.tap()
        field.typeText("budget")
        XCTAssertTrue(app.buttons["library-Harbour.jpg"].waitForNonExistence(timeout: 10))
        XCTAssertTrue(budget.exists)
        // One of a session leads to it.
        budget.press(forDuration: 1.2)
        XCTAssertTrue(app.buttons["Go to session"].firstMatch.waitForExistence(timeout: 10))
    }

    /// A list longer than the screen: its last line comes to rest above the search over the tab row.
    func testTheLibrarysEndScrollsFreeOfTheTabs() {
        let app = launch(["-scenario", "keptFiles", "-libraryMany"])
        let tabs = app.otherElements["phone-tabs"]
        XCTAssertTrue(tabs.buttons["Library"].waitForExistence(timeout: 30))
        tabs.buttons["Library"].tap()
        XCTAssertTrue(app.buttons["library-Trip plan.pdf"].waitForExistence(timeout: 10))
        let last = app.buttons["library-Report 30.pdf"], foot = app.staticTexts["library-space"]
        // (The line under the list is in the tree before it is in sight: the list is at its end once that line has stopped moving.)
        var at = CGFloat.infinity
        for _ in 0..<15 where !foot.exists || foot.frame.maxY < at { at = foot.exists ? foot.frame.maxY : .infinity; app.swipeUp() }
        XCTAssertTrue(last.exists && foot.exists)
        // (The search stands over the row of tabs since 2026-12-24.)
        XCTAssertLessThanOrEqual(foot.frame.maxY, app.searchFields["library-search"].frame.minY)
        XCTAssertTrue(last.isHittable)
    }

    /// The line of a turn that runs is spoken whole, never as letters; while a card waits it isn't there (the card is).
    func testTheTurnsLineIsSpokenWhole() {
        XCTAssertFalse(element(launch(["-scenario", "midTurn"]), "bot-turn-dots").waitForExistence(timeout: 10))
        let app = launch(["-scenario", "toolActivity"])
        let face = element(app, "bot-turn-dots")
        XCTAssertTrue(face.waitForExistence(timeout: 30))
        XCTAssertEqual(face.label, "Alpha: Thinking")
        // Its words are no element of their own in the conversation (the side panel's list says a bot's state in words of its own).
        let own = app.scrollViews["conversation-transcript"].staticTexts["Thinking"].firstMatch
        XCTAssertFalse(own.exists, own.exists ? "said twice, at \(own.frame), id '\(own.identifier)'" : "")
        // And the bubble is one element, with the bot's name.
        let said = app.scrollViews["conversation-transcript"].descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Alpha: Thinking")).allElementsBoundByIndex
        XCTAssertEqual(said.count, 1, said.map { "\($0.elementType.rawValue) '\($0.identifier)' \($0.frame)" }.joined(separator: "; "))
    }

    /// Opened at its top, the conversation's first row (the time divider) and its first message sit wholly below the
    /// name's capsule.
    func testAtRestTheFirstMessageIsWhollyBelowTheName() {
        let app = launch(["-scrollTop"])
        let name = element(app, "bot-top-name")
        XCTAssertTrue(name.waitForExistence(timeout: 20), "the bot's name element is drawn")
        let first = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "You: Can you ship the docs fix tonight?")).firstMatch
        XCTAssertTrue(first.waitForExistence(timeout: 20), "the first message is drawn")
        sleep(1)
        // The day stands before the time ("Today 9:41 AM"), as in the owner's reference picture (2026-12-19).
        let divider = app.staticTexts.matching(NSPredicate(format: "label MATCHES %@", "(\\w+ )?[0-9]{1,2}:[0-9]{2}.*"))
        let dividerTop = divider.allElementsBoundByIndex.filter { $0.exists }.map { $0.frame.minY }.min()
        print("BOTTOP rest: name bottom \(name.frame.maxY), divider top \(dividerTop.map { "\($0)" } ?? "none"), first message top \(first.frame.minY)")
        XCTAssertNotNil(dividerTop, "the first row, the time divider, is drawn")
        XCTAssertGreaterThanOrEqual(dividerTop ?? 0, name.frame.maxY - 1, "the first row starts below the name capsule")
        XCTAssertGreaterThanOrEqual(first.frame.minY, name.frame.maxY - 1, "the first message starts below the name capsule")
    }

    /// With Reduce Motion (the Debug build's `-stillMotion`, the same switch the face reads) the face does not move: two
    /// pictures of the top, a while apart, are the same.
    func testUnderReduceMotionTheFaceDoesNotAnimate() {
        let app = launch(["-scrollTop"])
        let name = element(app, "bot-top-name")
        XCTAssertTrue(name.waitForExistence(timeout: 20), "the bot's name element is drawn")
        sleep(3)
        let a = name.screenshot().pngRepresentation
        sleep(2)
        let b = name.screenshot().pngRepresentation
        print("BOTTOP still: two pictures of the top \(a.count) and \(b.count) bytes, equal \(a == b)")
        XCTAssertEqual(a, b, "the face holds still under Reduce Motion")
    }
}

@MainActor
final class FacePacingUITests: XCTestCase {
    func testVisibleFacePacing() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation", "-scenario", "midTurn", "-measureFaces"]
        app.launch()
        let report = app.staticTexts["face-measurements"]
        XCTAssertTrue(report.waitForExistence(timeout: 30))
        Thread.sleep(forTimeInterval: 5)
        print("IW FACE conversation \(report.label)")
        XCTAssertTrue(report.label.contains("fps="))
        app.buttons["drawer-open"].tap()
        XCTAssertTrue(app.buttons["rail-settings"].waitForExistence(timeout: 10))
        Thread.sleep(forTimeInterval: 5)
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.45)).tap()
        XCTAssertTrue(report.waitForExistence(timeout: 10))
        print("IW FACE rail \(report.label)")
        XCTAssertTrue(report.label.contains("fps="))
        let count = report.label.split(separator: " ").first { $0.hasPrefix("prepared=") }
        let parts = count?.dropFirst("prepared=".count).split(separator: "/").compactMap { Int($0) } ?? []
        XCTAssertEqual(parts.count, 2)
        XCTAssertGreaterThan(parts.first ?? 0, 0)
        XCTAssertEqual(parts.first, parts.last, "The first viewport has a drawing before the drawer opens")
    }
}
