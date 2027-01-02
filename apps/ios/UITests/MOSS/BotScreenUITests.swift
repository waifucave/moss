import XCTest

/// A bot's Screen page by touch: what it does shows with its own picture; Take over opens the screen titled with the bot, live, and stops it; Give back lets it go on.
@MainActor
final class BotScreenUITests: XCTestCase {
    private let app = XCUIApplication()
    private var pad: Bool { UIDevice.current.userInterfaceIdiom == .pad }
    private var wide: Bool { app.frame.width > app.frame.height }
    private func identified(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }
    private func wait(_ what: String, _ time: TimeInterval = 20, _ holds: @escaping () -> Bool) {
        XCTAssertEqual(XCTWaiter.wait(for: [expectation(for: NSPredicate { _, _ in holds() }, evaluatedWith: nil)], timeout: time), .completed, what)
    }

    /// The bot's page, reached as a person does: its block on the last tab; on an iPad the sidebar's entry.
    private func open(_ more: [String] = [], scenario: String = "everything", bot: String = "juniper") {
        XCUIDevice.shared.orientation = pad ? .landscapeLeft : .portrait
        app.launchArguments = ["-screen", "conversation", "-scenario", scenario, "-open", bot, "-settingsTab", "more", "-stillMotion", "-moss.phone.screen.directTouch", "YES"] + more
        app.launch()
        let entry = pad ? identified("side-Screen") : app.buttons["place-screen"].firstMatch
        if pad {
            XCTAssertTrue(app.buttons["side-open"].firstMatch.waitForExistence(timeout: 60), app.debugDescription)
            // (A closed sidebar lies beside the window, with its entries.)
            if !entry.isHittable { app.buttons["side-open"].firstMatch.tap() }
        }
        XCTAssertTrue(entry.waitForExistence(timeout: 60), "no way to the page")
        for _ in 0..<4 where !entry.isHittable { app.swipeUp() }
        entry.tap()
    }
    private func takeOver() {
        let take = app.buttons["screen-take-over"].firstMatch
        XCTAssertTrue(take.waitForExistence(timeout: 60), app.debugDescription)
        take.tap()
        XCTAssertTrue(app.buttons["Keyboard"].firstMatch.waitForExistence(timeout: 30), app.debugDescription)
    }

    func testTakeOverOpensTheBotsScreenAndGiveBackReturnsToItsPage() {
        open()
        XCTAssertTrue(identified("bot-screen-picture").waitForExistence(timeout: 60), app.debugDescription)
        XCTAssertTrue(app.staticTexts["Juniper’s screen"].firstMatch.exists, "the page says whose it is")
        let take = app.buttons["screen-take-over"].firstMatch, line = identified("bot-screen-line")
        XCTAssertTrue(take.waitForExistence(timeout: 20))
        XCTAssertGreaterThanOrEqual(take.frame.minY, line.frame.maxY, "the button covers neither the line nor the picture")
        XCTAssertGreaterThanOrEqual(take.frame.height, 45)
        takeOver()
        // (On its side the page is the picture alone, with the buttons.)
        if !wide { XCTAssertTrue(app.navigationBars["Juniper’s screen"].exists, "it is titled with the bot's screen") }
        let back = app.buttons["screen-done"].firstMatch
        XCTAssertEqual(back.label, "Give back")
        guard !pad else { back.tap(); XCTAssertTrue(app.buttons["screen-take-over"].firstMatch.waitForExistence(timeout: 20)); return }
        XCUIDevice.shared.orientation = .landscapeLeft
        wait("the wide page") { self.wide && back.exists }
        Thread.sleep(forTimeInterval: 1)
        XCTAssertEqual(back.label, "Give back", "in words on its side too")
        XCTAssertGreaterThanOrEqual(back.frame.minX, identified("screen-picture").frame.maxX - 1, "beside the picture")
        XCTAssertLessThanOrEqual(back.frame.maxX, app.frame.maxX)
        back.tap()
        XCTAssertTrue(app.buttons["screen-take-over"].firstMatch.waitForExistence(timeout: 20), "the bot's page again")
        XCUIDevice.shared.orientation = .portrait
    }

    /// The tab a bot works in: its picture, with the same button; live only once it is taken over, and pictures again after.
    func testATabIsPicturesUntilItIsTakenOver() {
        open(scenario: "browserTab", bot: "alpha")
        XCTAssertTrue(identified("tab-picture").waitForExistence(timeout: 60), app.debugDescription)
        let take = app.buttons["tab-take-over"].firstMatch, live = app.staticTexts["Live"].firstMatch
        XCTAssertTrue(take.waitForExistence(timeout: 30), app.debugDescription)
        XCTAssertFalse(live.exists, "nothing is live before")
        XCTAssertGreaterThanOrEqual(take.frame.minY, identified("tab-picture").frame.maxY - 1, "the button doesn't cover the picture")
        take.tap()
        let back = app.buttons["tab-give-back"].firstMatch
        XCTAssertTrue(back.waitForExistence(timeout: 30), app.debugDescription)
        XCTAssertTrue(live.exists)
        back.tap()
        XCTAssertTrue(take.waitForExistence(timeout: 30), "pictures again")
        XCTAssertFalse(live.exists)
    }

    /// The same tab from the chat's Browser button: the whole button takes the finger, and at the largest letters Give back is reached with the keyboard up.
    func testTheChatsBrowserButtonOpensTheTabAndGiveBackIsReached() {
        for more in [[], ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]] {
            app.launchArguments = ["-screen", "conversation", "-scenario", "browserTab", "-open", "alpha", "-stillMotion"] + more
            app.launch()
            let browser = app.buttons["browser-button"].firstMatch
            XCTAssertTrue(browser.waitForExistence(timeout: 60), app.debugDescription)
            // Beside the drawing's lines.
            browser.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2)).tap()
            let take = app.buttons["tab-take-over"].firstMatch
            XCTAssertTrue(take.waitForExistence(timeout: 30), app.debugDescription)
            take.tap()
            let back = app.buttons["tab-give-back"].firstMatch
            XCTAssertTrue(back.waitForExistence(timeout: 30), app.debugDescription)
            let keys = app.keyboards.firstMatch
            XCTAssertTrue(keys.waitForExistence(timeout: 20))
            let sheet = app.scrollViews.containing(.button, identifier: "tab-give-back").firstMatch
            for _ in 0..<4 where back.frame.maxY > keys.frame.minY { sheet.swipeUp(velocity: .slow) }
            XCTAssertLessThanOrEqual(back.frame.maxY, keys.frame.minY, "over the keyboard")
            back.tap()
            XCTAssertTrue(take.waitForExistence(timeout: 30), "pictures again")
        }
    }

    func testWithNothingToShowOneLineSaysSo() {
        open(scenario: "quiet")
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'uses a tool that shows its work'")).firstMatch.waitForExistence(timeout: 60), app.debugDescription)
        XCTAssertFalse(app.buttons["screen-take-over"].exists)
    }

    /// For the picture job alone (Scripts/pictures.sh, `bot-screen`).
    func testPictures() throws {
        guard ProcessInfo.processInfo.environment["MOSS_SCREEN_PICTURES"] == "1" else { return }
        continueAfterFailure = true
        let device = ProcessInfo.processInfo.environment["MOSS_SCREEN_DEVICE"] ?? "iphone"
        for look in ["light", "dark"] {
            let dark = look == "dark" ? ["-dark"] : []
            func shot(_ what: String) throws {
                Thread.sleep(forTimeInterval: 2)
                try XCUIScreen.main.screenshot().pngRepresentation.write(to: FileManager.default.temporaryDirectory.appendingPathComponent("moss-bot-screen-\(device)-\(what)-\(look).png"), options: .atomic)
            }
            open(dark)
            XCTAssertTrue(app.buttons["screen-take-over"].firstMatch.waitForExistence(timeout: 60), app.debugDescription)
            try shot("page")
            if pad, app.buttons["side-full"].firstMatch.exists {
                app.buttons["side-full"].firstMatch.tap()
                try shot("page-full")
                XCTAssertLessThanOrEqual(app.buttons["screen-take-over"].firstMatch.frame.maxY, app.frame.maxY, "the button is whole in the full window")
                app.buttons["side-full"].firstMatch.tap()
            }
            takeOver()
            try shot("taken")
            if !pad {
                for (way, held) in [("side", UIDeviceOrientation.landscapeLeft), ("otherside", .landscapeRight)] {
                    XCUIDevice.shared.orientation = held
                    wait("the wide page") { self.wide }
                    try shot("taken-" + way)
                }
                for (name, more) in [("largest", ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]), ("sign", ["-giveBackSign"])] {
                    open(dark + more)
                    if name == "largest" {
                        XCTAssertTrue(app.buttons["screen-take-over"].firstMatch.waitForExistence(timeout: 60))
                        try shot("page-largest")
                    }
                    takeOver()
                    if name == "largest" { try shot("taken-largest") }
                    XCUIDevice.shared.orientation = .landscapeLeft
                    wait("the wide page") { self.wide }
                    try shot("taken-side-" + name)
                }
            }
            open(dark, scenario: "quiet")
            try shot("nothing")
            for (name, more) in [("", []), ("-largest", ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])] {
                open(dark + more, scenario: "browserTab", bot: "alpha")
                let take = app.buttons["tab-take-over"].firstMatch
                XCTAssertTrue(take.waitForExistence(timeout: 60), app.debugDescription)
                try shot("tab" + name)
                take.tap()
                XCTAssertTrue(app.buttons["tab-give-back"].firstMatch.waitForExistence(timeout: 30), app.debugDescription)
                try shot("tab-taken" + name)
                // The same tab from the chat's Browser button, on a sheet of its own (MOSS Code's sessions open the same one).
                app.launchArguments = ["-screen", "conversation", "-scenario", "browserTab", "-open", "alpha", "-stillMotion"] + dark + more
                app.launch()
                let browser = app.buttons["browser-button"].firstMatch
                XCTAssertTrue(browser.waitForExistence(timeout: 60), app.debugDescription)
                browser.tap()
                XCTAssertTrue(take.waitForExistence(timeout: 60), app.debugDescription)
                try shot("tab-sheet" + name)
            }
        }
        XCUIDevice.shared.orientation = .portrait
    }
}
