import XCTest

/// The screen of a computer in use, in both apps: the thinking bubble closes round it once there is a picture, last in the chat, it is read out with who uses what,
/// and a press opens the page where the person takes over.
@MainActor
final class ComputerCardUITests: XCTestCase {
    private var code: Bool { Bundle(for: Self.self).bundleURL.lastPathComponent.contains("MOSSCode") }
    private lazy var app = XCUIApplication(bundleIdentifier: code ? "com.waifucave.moss.code.ios" : "com.waifucave.moss.ios")
    private var pad: Bool { UIDevice.current.userInterfaceIdiom == .pad }
    private var who: String { code ? "MOSS Code" : "Ember" }
    private var card: XCUIElement { app.buttons["computer-card"].firstMatch }

    private func open(_ more: [String] = []) {
        XCUIDevice.shared.orientation = pad ? .landscapeLeft : .portrait
        app.launchArguments = ["-screen", code ? "session" : "conversation", "-scenario", "computer", "-open", code ? "c2" : "ember", "-stillMotion", "-moss.phone.language", "en"] + more
        app.launch()
        XCTAssertTrue(card.waitForExistence(timeout: 60), app.debugDescription)
    }
    private func says(_ words: String) {
        let there = expectation(for: NSPredicate(format: "label BEGINSWITH %@", words), evaluatedWith: card)
        XCTAssertEqual(XCTWaiter.wait(for: [there], timeout: 20), .completed, card.label)
    }

    func testTheCardIsLastInTheChatAndOpensThePageWithTakeOver() {
        open()
        says("\(who) is using Studio")
        for _ in 0..<40 where card.frame.height < 200 { Thread.sleep(forTimeInterval: 0.5) }
        XCTAssertGreaterThan(card.frame.height, 200, "its picture is under the line")
        XCTAssertFalse(app.descendants(matching: .any)[code ? "session-turn-dots" : "bot-turn-dots"].firstMatch.exists, "it is the thinking bubble itself, not a second thing beside it")
        if !pad { XCTAssertGreaterThan(card.frame.width, app.frame.width - 60, "as wide as the chat") } else { XCTAssertLessThanOrEqual(card.frame.width, 421) }
        card.tap()
        XCTAssertTrue(app.buttons["screen-take-over"].firstMatch.waitForExistence(timeout: 30), app.debugDescription)
        XCTAssertTrue(app.staticTexts["\(who)’s screen"].firstMatch.exists, "the page says whose it is")
        // Over the whole page it has a cross; beside a bot's chat on the iPad it is the sidebar's own.
        guard code || !pad else { return }
        app.buttons["bot-screen-done"].firstMatch.tap()
        XCTAssertTrue(card.waitForExistence(timeout: 20))
    }

    /// Before the first picture it is the thinking bubble as it always is, which opens the page all the same; the picture comes in under the line, which stays where it was.
    func testWithoutAPictureItIsThePlainBubbleAndThenItClosesRoundTheScreen() {
        for more in [[], ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]] {
            open(["-use", "waiting"] + more)
            XCTAssertLessThan(card.frame.height, more.isEmpty ? 60 : 420, "one bubble of words: \(card.frame)")
            card.tap()
            XCTAssertTrue(app.buttons["screen-take-over"].firstMatch.waitForExistence(timeout: 30), app.debugDescription)
        }
        open(["-use", "late"])
        let plain = card.frame
        XCTAssertLessThan(plain.height, 60)
        for _ in 0..<60 where card.frame.height < 200 { Thread.sleep(forTimeInterval: 0.5) }
        XCTAssertGreaterThan(card.frame.height, 200)
        XCTAssertEqual(card.frame.minX, plain.minX, accuracy: 1)
    }

    func testTheCardsOtherStatesSaySo() {
        for (state, words) in [("waiting", "\(who) is using Studio"), ("browser", "\(who) is using a browser"), ("held", "You have control of Studio"), ("other", "Your iPad has control of Studio")] {
            open(["-use", state])
            says(words)
        }
        // The page says it too, and there is nothing to take over from another device of the person's.
        card.tap()
        let line = app.descendants(matching: .any)["bot-screen-line"].firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 30), app.debugDescription)
        XCTAssertEqual(line.label, "Your iPad has control of Studio")
        XCTAssertFalse(app.buttons["screen-take-over"].firstMatch.exists)
    }

    /// For the picture job alone (Scripts/pictures.sh, `computer-card`).
    func testPictures() throws {
        guard ProcessInfo.processInfo.environment["MOSS_CARD_PICTURES"] == "1" else { return }
        continueAfterFailure = true
        let device = ProcessInfo.processInfo.environment["MOSS_CARD_DEVICE"] ?? "iphone", name = code ? "code" : "moss"
        let largest = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        for look in ["light", "dark"] {
            let dark = look == "dark" ? ["-dark"] : []
            func shot(_ what: String) throws {
                Thread.sleep(forTimeInterval: 2.5)
                try XCUIScreen.main.screenshot().pngRepresentation.write(to: FileManager.default.temporaryDirectory.appendingPathComponent("moss-computer-card-\(name)-\(device)-\(what)-\(look).png"), options: .atomic)
            }
            for (what, more) in [("using", []), ("waiting", ["-use", "waiting"]), ("browser", ["-use", "browser"]), ("held", ["-use", "held"]), ("other", ["-use", "other"]), ("largest", largest), ("largest-other", largest + ["-use", "other"]),
                                 ("japanese", ["-moss.phone.language", "ja"])] {
                open(more + dark)
                try shot(what)
            }
            for (what, more) in [("page", []), ("largest-page", largest), ("page-other", ["-use", "other"]), ("largest-page-other", largest + ["-use", "other"])] {
                open(more + dark)
                card.tap()
                XCTAssertTrue((what.hasSuffix("other") ? app.descendants(matching: .any)["bot-screen-line"] : app.buttons["screen-take-over"]).firstMatch.waitForExistence(timeout: 30))
                try shot(what)
            }
        }
        XCUIDevice.shared.orientation = .portrait
    }
}
