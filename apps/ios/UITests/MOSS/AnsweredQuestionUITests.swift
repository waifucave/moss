import XCTest

/// What stands under the person's last word, as far down as a reply does, and what happens when a question is answered: the thinking bubble stands where the bot's next
/// message then comes.
@MainActor
final class AnsweredQuestionUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
    private static let largest = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
    private static let folder = "Which folder should I keep this week's receipts in?"
    private var said: XCUIElement { element("You: Yes, and keep") }
    private var bubble: XCUIElement { app.descendants(matching: .any)["bot-turn-dots"].firstMatch }
    private func element(_ begins: String) -> XCUIElement { app.scrollViews["conversation-transcript"].descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", begins)).firstMatch }
    /// Luna's question: its card goes on 12 over its words and 16 under its last option (Juniper's last one ends with "Table").
    private var asks: XCUIElement { app.staticTexts[Self.folder].firstMatch }
    /// (An option can be pressed as far as half the 6 to the next one.)
    private func foot(_ option: String = "A new folder") -> CGFloat { stands(app.buttons[option].firstMatch, option).maxY - 3 + 16 }

    private func open(_ bot: String, _ more: [String] = []) {
        app.launchArguments = ["-screen", "conversation", "-scenario", "asking", "-open", bot, "-moss.phone.language", "en"] + more
        app.launch()
        XCTAssertTrue(said.waitForExistence(timeout: 60), app.debugDescription)
    }
    /// Where a thing is once it stands.
    private func stands(_ what: XCUIElement, _ why: String = "") -> CGRect {
        XCTAssertTrue(what.waitForExistence(timeout: 90), "\(why): \(app.debugDescription)")
        var was = CGRect.null, now = what.frame
        for _ in 0..<30 where now != was { was = now; Thread.sleep(forTimeInterval: 0.4); now = what.frame }
        return now
    }

    /// The receipt is in the message's own frame: 19 of the 24 a reply stands under the bubble.
    func testWhatTheBotDoesNextStandsUnderTheSeenMessageAsAReply() {
        for size in [[], Self.largest] {
            for (bot, more, next) in [("ember", [], bubble), ("luna", [], asks), ("luna", ["-asked", "end"], asks)] as [(String, [String], XCUIElement)] {
                open(bot, ["-stillMotion"] + size + more)
                let under = stands(next, bot), gap = under.minY - (bot == "luna" ? 12 : 0) - said.frame.maxY
                print("IW under Seen: \(bot) \(more) \(size.isEmpty ? "usual" : "largest"): \(gap)")
                XCTAssertTrue(said.label.hasSuffix(". Seen"), said.label)
                XCTAssertEqual(gap, 5, accuracy: 1, "\(bot) \(more) \(size)")
            }
        }
    }

    /// A picked answer is the person's word: the bubble and the message that takes its place both stand 16 under the card, and the message (or the line over it that names
    /// the question) comes exactly where the bubble was.
    func testAfterAPickedAnswerTheBubbleAndTheNextMessageStandInTheSamePlace() { answeredByAPick([]) }
    func testTheSameWithLessMotion() { answeredByAPick(["-stillMotion"]) }
    func testTheSameAtTheLargestLetters() { answeredByAPick(["-stillMotion"] + Self.largest) }
    private func answeredByAPick(_ more: [String]) {
        // (Each look at the app takes seconds, more on a busy machine: the bot thinks longer than they need.)
        open("luna", ["-thinks", "60"] + more)
        _ = stands(asks)
        app.buttons["Taxes"].firstMatch.tap()
        let thinks = stands(bubble, "no thinking bubble"), card = foot()
        print("IW answered \(more): the bubble \(thinks.minY - card)")
        XCTAssertEqual(thinks.minY - card, 16, accuracy: 1, "\(more)")
        // The words of the message stand 13 in from its bubble's foot; the line over it can be pressed 4 further than it goes.
        let reply = stands(element("Luna: Got it"), "no reply"), line = stands(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", Self.folder)).firstMatch, "no line over the reply"), after = foot()
        print("IW answered \(more): the line \(line.minY + 4 - after), the message's foot \(reply.maxY + 13 - thinks.maxY) from where the bubble's was")
        XCTAssertEqual(line.minY + 4 - after, 16, accuracy: 1, "\(more)")
        XCTAssertEqual(reply.maxY + 13, thinks.maxY, accuracy: 1, "\(more)")
        XCTAssertFalse(bubble.exists)
    }

    func testSeveralPicksAndDoneAndOwnWordsGoOnTheSameWay() {
        open("juniper", ["-stillMotion", "-thinks", "60"])
        answerSeveral()
        XCTAssertEqual(stands(bubble, "no thinking bubble").minY - foot("Table"), 16, accuracy: 1)
        open("luna", ["-stillMotion", "-thinks", "60"])
        answerInOwnWords()
        let own = stands(element("You: Keep them"), "the person's own words are no message")
        XCTAssertGreaterThan(own.minY, foot())
        XCTAssertEqual(stands(bubble, "no thinking bubble").minY - own.maxY, 16, accuracy: 1)
    }
    private func answerSeveral() {
        _ = stands(app.buttons["Table"].firstMatch)
        for option in ["Friday", "Window", "Table"] { app.buttons[option].firstMatch.tap() }
        app.buttons["Done"].firstMatch.tap()
    }
    private func answerInOwnWords() {
        _ = stands(asks)
        let bar = app.descendants(matching: .any)["chrome-composer"], field = bar.textViews.firstMatch.exists ? bar.textViews.firstMatch : bar.textFields.firstMatch
        field.tap()
        field.typeText("Keep them with last month's")
        bar.buttons["Send"].tap()
    }

    /// For the picture job alone (Scripts/pictures.sh, `answer-film`): it films while the file `answer-film` names the film.
    func testFilms() throws {
        guard ProcessInfo.processInfo.environment["MOSS_ANSWER_FILMS"] == "1" else { return }
        continueAfterFailure = true
        let device = ProcessInfo.processInfo.environment["MOSS_ANSWER_DEVICE"] ?? "iphone", folder = FileManager.default.temporaryDirectory, flag = folder.appendingPathComponent("answer-film")
        // (Upright on the iPad too: over the keyboard there is room for all of a card.)
        XCUIDevice.shared.orientation = .portrait
        for look in ["light", "dark"] {
            for (what, bot, act) in [("picked", "luna", { self.app.buttons["Taxes"].firstMatch.tap() }), ("several", "juniper", answerSeveral), ("own", "luna", answerInOwnWords)] as [(String, String, () -> Void)] {
                open(bot, look == "dark" ? ["-dark"] : [])
                Thread.sleep(forTimeInterval: 1.5)
                try Data("\(device)-\(what)-\(look)".utf8).write(to: flag)
                Thread.sleep(forTimeInterval: 2.5)
                act()
                // (Looking for the bubble takes longer than it is there while its light runs.)
                Thread.sleep(forTimeInterval: 1)
                try XCUIScreen.main.screenshot().pngRepresentation.write(to: folder.appendingPathComponent("moss-answer-\(device)-\(what)-thinks-\(look).png"))
                XCTAssertTrue(element("\(bot == "luna" ? "Luna" : "Juniper"): Got it").waitForExistence(timeout: 20))
                Thread.sleep(forTimeInterval: 1.5)
                try XCUIScreen.main.screenshot().pngRepresentation.write(to: folder.appendingPathComponent("moss-answer-\(device)-\(what)-said-\(look).png"))
                try FileManager.default.removeItem(at: flag)
                Thread.sleep(forTimeInterval: 2)
            }
            // The thinking bubble closes round the screen when its first picture comes.
            app.launchArguments = ["-screen", "conversation", "-scenario", "computer", "-open", "ember", "-use", "late", "-moss.phone.language", "en"] + (look == "dark" ? ["-dark"] : [])
            app.launch()
            let card = app.buttons["computer-card"].firstMatch
            XCTAssertTrue(card.waitForExistence(timeout: 60))
            try Data("\(device)-screen-\(look)".utf8).write(to: flag)
            for _ in 0..<60 where card.frame.height < 200 { Thread.sleep(forTimeInterval: 0.5) }
            Thread.sleep(forTimeInterval: 1.5)
            try FileManager.default.removeItem(at: flag)
            Thread.sleep(forTimeInterval: 2)
        }
        XCUIDevice.shared.orientation = .portrait
    }
}
