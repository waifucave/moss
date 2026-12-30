import XCTest

/// The app a person runs, on the runner's engine, watching and driving the runner's own screen by touch: moving pictures come, and a tap, two fingers' tap, a
/// drag and typed keys arrive there as what they are. What came is said by the window they land on (harness/screen.ts).
@MainActor
final class ScreenOnEngineUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
    private var card = CGRect.zero
    private var display = CGSize.zero
    private func element(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }
    private var picture: XCUIElement { element("screen-picture") }
    /// The code is off the screen: a picture of where it stopped may be kept.
    private var paired = false

    override func tearDown() async throws {
        if paired, (testRun?.failureCount ?? 0) > 0 { try keep("moss-screen-on-engine-stopped") }
    }

    private struct Stopped: Error, CustomStringConvertible { let description: String }
    /// It is so, or the test ends here. (By an error: with `continueAfterFailure = false` XCTest ends one by an exception, which never comes out of an `async`
    /// test: it stood until its ten minutes were over.) A touch that failed by itself ends it at the next of these.
    private func must(_ so: Bool, _ what: @autoclosure () -> String, file: StaticString = #filePath, line: UInt = #line) throws {
        if (testRun?.failureCount ?? 0) > 0 { throw Stopped(description: "stopped: the failure before") }
        guard !so else { return }
        let words = what()
        XCTFail(words, file: file, line: line)
        throw Stopped(description: "stopped: \(words.prefix(200))")
    }

    /// A point of the card, its own from its top left, as a place on the phone's picture.
    private func on(_ x: CGFloat, _ y: CGFloat) -> XCUICoordinate {
        picture.coordinate(withNormalizedOffset: CGVector(dx: (card.minX + x) / display.width, dy: (card.minY + y) / display.height))
    }

    func testThePhoneWatchesAndDrivesTheRunnersScreen() async throws {
        guard ProcessInfo.processInfo.environment["MOSS_IW_SCREEN"] == "1" else { throw XCTSkip("no screen to share on this machine (MOSS_IW_SCREEN=1)") }
        let harness = Harness()
        try await harness.open()
        defer { harness.close() }
        let at = try await harness.run("screenShow") as! [String: Any]
        card = CGRect(x: at["x"] as! Double, y: at["y"] as! Double, width: at["width"] as! Double, height: at["height"] as! Double)
        display = CGSize(width: at["ofWidth"] as! Double, height: at["ofHeight"] as! Double)
        _ = try await harness.run("makeBot", ["name": "Alpha"])
        try await pair(harness)
        paired = true

        try openScreen()
        let began = Date()
        try must(app.buttons["Keyboard"].firstMatch.waitForExistence(timeout: 90), app.debugDescription)
        print("IW screen: the first picture \(String(format: "%.1f", Date().timeIntervalSince(began))) s after the page opened")

        // Pictures that move: the card's code is another one each time, and the page counts them.
        let shape = picture.frame
        print("IW screen: images on the page: \(app.images.allElementsBoundByIndex.prefix(12).map { "'\($0.identifier)' '\($0.label)' \($0.frame)" }.joined(separator: "; "))")
        try must(abs(shape.width / shape.height - display.width / display.height) < 0.02, "the runner's own screen: \(picture.label) \(shape)")
        // What the computer has on its screen at that time, beside what the phone shows of it.
        let own = try await harness.run("screenNow")
        print("IW screen: the computer's own screen: \(own)")
        try await moves(shape, "the picture stands still", harness)
        try keep("moss-screen-on-engine")
        // A touch waits until the app is at rest, which one with a moving picture never is: the card holds still for them.
        _ = try await harness.run("screenStill", ["on": true])
        try await Task.sleep(for: .seconds(1))

        _ = try await harness.run("screenCame")
        try await says(harness, "a tap", ["down left", "up left"], near: CGPoint(x: 400, y: 100)) { on(400, 100).tap() }
        try await says(harness, "a drag", ["down left", "drag left", "up left"], near: CGPoint(x: 200, y: 100)) {
            on(200, 100).press(forDuration: 0.05, thenDragTo: on(600, 100), withVelocity: .slow, thenHoldForDuration: 0.2)
        }
        app.buttons["Keyboard"].firstMatch.tap()
        try must(app.keyboards.firstMatch.waitForExistence(timeout: 20), "the keyboard")
        try await says(harness, "typed letters, each once", ["key m", "key o", "key s", "key s"]) { for l in ["m", "o", "s", "s"] { app.keys[l].tap() } }
        try await says(harness, "a key only a computer has", ["key escape"]) { app.buttons["Escape"].firstMatch.tap() }
        app.buttons["Hide keyboard"].firstMatch.tap()

        // Like a trackpad the two fingers may be anywhere: the click is where the pointer was left, on the card.
        try await says(harness, "a tap", ["down left", "up left"], near: CGPoint(x: 400, y: 100)) { on(400, 100).tap() }
        app.buttons["screen-more"].firstMatch.tap()
        app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Direct touch'")).firstMatch.tap()
        try await says(harness, "two fingers' tap, like a trackpad", ["down right", "up right"]) { picture.twoFingerTap() }
        _ = try await harness.run("screenStill", ["on": false])
        try await Task.sleep(for: .seconds(1))
        try await moves(shape, "the picture stands still after all that", harness)
        try keep("moss-screen-on-engine-after")
        _ = try await harness.run("screenStill", ["on": true])
        app.buttons["screen-done"].firstMatch.tap()
        try must(picture.waitForNonExistence(timeout: 20), "the page is left")
        print("IW screen: watched and driven by touch, and left")
    }

    /// A bot works on the runner's screen by the engine's own calls: its card comes into the chat with the picture it took, a press opens the page where the
    /// person takes over, and the card goes when it is done. (After the row above, by its name: the phone is paired by then.)
    func testWhileABotUsesTheComputerItsCardIsInTheChat() async throws {
        guard ProcessInfo.processInfo.environment["MOSS_IW_SCREEN"] == "1" else { throw XCTSkip("no screen to share on this machine (MOSS_IW_SCREEN=1)") }
        let harness = Harness()
        try await harness.open()
        defer { harness.close() }
        let bot = try await harness.run("makeBot", ["name": "Alpha"]) as! [String: Any], session = bot["mainSession"] as! String
        try await pair(harness)
        paired = true
        let name = element("bot-top-name")
        if name.label != "Alpha" {
            app.buttons["Open the side panel"].firstMatch.tap()
            let row = element("rail-bot-\(bot["id"] as! String)")
            try must(row.waitForExistence(timeout: 20), app.debugDescription)
            row.tap()
        }
        let shown = element("computer-card")
        try must(!shown.exists, "a card before anything is used")

        _ = try await harness.run("worksOnScreen", ["bot": bot["id"] as! String, "session": session])
        let began = Date()
        _ = try await harness.run("appSend", ["session": session, "text": "work on the screen"])
        try must(shown.waitForExistence(timeout: 90), app.debugDescription)
        let there = Date()
        // What the phone shows by then, from its own screen: reading the page below waits until the app is at rest, which takes far longer.
        try await Task.sleep(for: .seconds(2))
        try XCUIScreen.main.screenshot().pngRepresentation.write(to: FileManager.default.temporaryDirectory.appendingPathComponent("moss-screen-on-engine-card-soon.png"), options: .atomic)
        let soon = Date()
        try must(shown.label == "Alpha is using Studio: Writing in Notes", shown.label)
        // Its bar alone is one line high; the picture makes it higher.
        for _ in 0..<60 where shown.frame.height < 200 { try await Task.sleep(for: .seconds(1)) }
        try must(shown.frame.height >= 200, "the card has no picture: \(shown.frame)")
        let pictured = Date()
        func acts() async throws -> [String: Any] { try await harness.run("screenActs") as! [String: Any] }
        let first = Date(timeIntervalSince1970: (try await acts()["first"] as! Double) / 1000)
        func after(_ d: Date) -> String { String(format: "%.1f", d.timeIntervalSince(began)) }
        print("IW screen: s after the work began: the engine had the first picture \(after(first)), the test saw the card \(after(there)), took the phone's screen \(after(soon)), and read its picture's size \(after(pictured))")
        try keep("moss-screen-on-engine-card")
        shown.tap()
        try must(app.buttons["screen-take-over"].firstMatch.waitForExistence(timeout: 60), app.debugDescription)
        try must(element("bot-screen-picture").exists, "the page has no picture")
        try keep("moss-screen-on-engine-card-page")
        app.buttons["bot-screen-done"].firstMatch.tap()
        try must(shown.waitForExistence(timeout: 20), "the card after the page is closed")

        // Taken over: the screen is in the person's hands, and the bot has stopped. Given back, it goes on.
        shown.tap()
        let take = app.buttons["screen-take-over"].firstMatch
        try must(take.waitForExistence(timeout: 60), app.debugDescription)
        let refused = try await acts()["refused"] as! Int
        let pressed = Date()
        take.tap()
        try must(app.buttons["Keyboard"].firstMatch.waitForExistence(timeout: 90), app.debugDescription)
        print("IW screen: in control \(String(format: "%.1f", Date().timeIntervalSince(pressed))) s after Take over")
        try must(picture.exists, "the screen's picture")
        try must(!element("start-card").exists, "the page is still opening over the picture")
        func eventually(_ what: String, _ holds: () async throws -> Bool) async throws {
            for _ in 0..<30 { if try await holds() { return }; try await Task.sleep(for: .seconds(1)) }
            try must(false, what)
        }
        try await eventually("the bot stops") { try await acts()["refused"] as! Int == refused + 1 }
        let acted = try await acts()["acted"] as! Int
        try keep("moss-screen-on-engine-card-taken")
        app.buttons["screen-done"].firstMatch.tap()
        try await eventually("the bot goes on") { try await acts()["acted"] as! Int > acted }
        try must(app.buttons["bot-screen-done"].firstMatch.waitForExistence(timeout: 20), app.debugDescription)
        app.buttons["bot-screen-done"].firstMatch.tap()
        _ = try await harness.run("screenDone")
        try must(shown.waitForNonExistence(timeout: 60), "the card after the bot is done")
        try keep("moss-screen-on-engine-card-gone")
        print("IW screen: the card came, opened its page and went")
    }

    /// What it shows is another picture two seconds later. By the phone's own screen, which waits for no rest.
    private func moves(_ frame: CGRect, _ what: String, _ harness: Harness) async throws {
        func seen() throws -> Data {
            let whole = XCUIScreen.main.screenshot().image, k = whole.scale
            let part = try XCTUnwrap(whole.cgImage?.cropping(to: CGRect(x: frame.minX * k, y: frame.minY * k, width: frame.width * k, height: frame.height * k)))
            return try XCTUnwrap(UIImage(cgImage: part).pngData())
        }
        let first = try seen()
        try await Task.sleep(for: .seconds(2))
        let second = try seen()
        print("IW screen: what it shows of the computer, two seconds apart: \(first.count) and \(second.count) bytes, \(first == second ? "the same" : "another"), at \(frame)")
        if first == second {
            for (n, shot) in [first, second].enumerated() { try shot.write(to: FileManager.default.temporaryDirectory.appendingPathComponent("moss-screen-on-engine-still-\(n + 1).png"), options: .atomic) }
            _ = try await harness.run("screenNow")
        }
        try must(first != second, what)
    }

    private func openScreen() throws {
        app.buttons["Open the side panel"].firstMatch.tap()
        let settings = element("rail-settings")
        try must(settings.waitForExistence(timeout: 20), app.debugDescription)
        settings.tap()
        let tab = element("settings-tab-phone")
        try must(tab.waitForExistence(timeout: 30), app.debugDescription)
        tab.tap()
        let row = element("settings-screen-watch")
        try must(row.waitForExistence(timeout: 20), app.debugDescription)
        for _ in 0..<5 where !row.isHittable { app.swipeUp() }
        row.tap()
    }

    /// `wanted` came to the card, in this order and nothing else, the first of it near a point of it.
    private func says(_ harness: Harness, _ what: String, _ wanted: [String], near: CGPoint? = nil, _ touch: () -> Void) async throws {
        _ = try await harness.run("screenCame")
        touch()
        var came: [String] = []
        for _ in 0..<50 {
            came += try await harness.run("screenCame") as! [String]
            if came.contains(where: { $0.hasPrefix(wanted.last!) }) { break }
            try await Task.sleep(for: .milliseconds(200))
        }
        try await Task.sleep(for: .milliseconds(500))
        came += try await harness.run("screenCame") as! [String]
        print("IW screen: \(what): \(came.joined(separator: "; "))")
        let kinds = came.map { one in wanted.first { one.hasPrefix($0) } ?? one }.reduce(into: [String]()) { all, one in if all.last != one || !one.hasPrefix("drag") { all.append(one) } }
        try must(kinds == wanted, "\(what): \(kinds)")
        if let near, let place = came.first?.split(separator: " ").last?.split(separator: ",").compactMap({ Double($0) }), place.count == 2 {
            try must(abs(place[0] - near.x) <= 12 && abs(place[1] - near.y) <= 12, "\(what): \(place) isn't near \(near)")
        }
    }

    private func pair(_ harness: Harness) async throws {
        // (Nothing of the screen is said on a failure until the code is off it.)
        app.launch()
        let start = app.buttons["Get started"], name = element("bot-top-name")
        for _ in 0..<90 where !start.exists && !name.exists { try await Task.sleep(for: .seconds(1)) }
        // Paired already, by the row before this one.
        guard !name.exists else { return print("IW screen: paired before") }
        try must(start.exists, "the welcome")
        start.tap()
        let enter = app.buttons["Enter a code"]
        try must(enter.waitForExistence(timeout: 20), "the way to type the code")
        enter.tap()
        let field = app.secureTextFields["pair-entry"]
        try must(field.waitForExistence(timeout: 20), "the code's field")
        // On a busy runner the keyboard comes late, or the touch before the field took any: nothing is typed before it is there.
        for _ in 0..<4 where !app.keyboards.firstMatch.exists { field.tap(); _ = app.keyboards.firstMatch.waitForExistence(timeout: 15) }
        try must(app.keyboards.firstMatch.exists, "the keyboard for the code")
        let begun = try await harness.run("begin") as! [String: Any], pairing = begun["pairingId"] as! String
        field.typeText(begun["qr"] as! String)
        app.buttons["Join"].firstMatch.tap()
        let words = try await harness.run("words", ["pairingId": pairing]) as! [String]
        let shown = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "The four words: \(words.joined(separator: ", "))")).firstMatch
        try must(shown.waitForExistence(timeout: 30), "the engine's own four words")
        _ = try await harness.run("confirm", ["pairingId": pairing, "words": words])
        print("IW screen: paired")
        let ask = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Don’t Allow"]
        // Once on this phone, before anything can be sent; another row of this run may have agreed.
        let agree = app.buttons["Agree and continue"], name = element("bot-top-name")
        let until = Date().addingTimeInterval(90)
        while !agree.exists, !name.exists, Date() < until { usleep(300_000) }
        if ask.exists { ask.tap() }
        // The opening lies over it for a moment and takes what is pressed.
        for _ in 0..<10 where agree.exists { agree.tap(); usleep(1_000_000) }
        try must(name.waitForExistence(timeout: 90), app.debugDescription)
        if ask.exists { ask.tap() }
    }

    private func keep(_ name: String) throws {
        try XCUIScreen.main.screenshot().pngRepresentation.write(to: FileManager.default.temporaryDirectory.appendingPathComponent(name + ".png"), options: .atomic)
    }
}
