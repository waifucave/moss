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

    /// A point of the card, its own from its top left, as a place on the phone's picture.
    private func on(_ x: CGFloat, _ y: CGFloat) -> XCUICoordinate {
        picture.coordinate(withNormalizedOffset: CGVector(dx: (card.minX + x) / display.width, dy: (card.minY + y) / display.height))
    }

    func testThePhoneWatchesAndDrivesTheRunnersScreen() async throws {
        guard ProcessInfo.processInfo.environment["MOSS_IW_SCREEN"] == "1" else { throw XCTSkip("no screen to share on this machine (MOSS_IW_SCREEN=1)") }
        continueAfterFailure = false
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
        XCTAssertTrue(app.buttons["Keyboard"].firstMatch.waitForExistence(timeout: 90), app.debugDescription)
        print("IW screen: the first picture \(String(format: "%.1f", Date().timeIntervalSince(began))) s after the page opened")

        // Pictures that move: the card's code is another one each time, and the page counts them.
        let shape = picture.frame
        XCTAssertEqual(shape.width / shape.height, display.width / display.height, accuracy: 0.02, "the runner's own screen: \(picture.label) \(shape)")
        try await moves(shape, "the picture stands still")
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
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 20))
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
        try await moves(shape, "the picture stands still after all that")
        try keep("moss-screen-on-engine-after")
        _ = try await harness.run("screenStill", ["on": true])
        app.buttons["screen-done"].firstMatch.tap()
        XCTAssertTrue(picture.waitForNonExistence(timeout: 20))
        print("IW screen: watched and driven by touch, and left")
    }

    /// What it shows is another picture two seconds later. By the phone's own screen, which waits for no rest.
    private func moves(_ frame: CGRect, _ what: String) async throws {
        func seen() throws -> Data {
            let whole = XCUIScreen.main.screenshot().image, k = whole.scale
            let part = try XCTUnwrap(whole.cgImage?.cropping(to: CGRect(x: frame.minX * k, y: frame.minY * k, width: frame.width * k, height: frame.height * k)))
            return try XCTUnwrap(UIImage(cgImage: part).pngData())
        }
        let first = try seen()
        try await Task.sleep(for: .seconds(2))
        XCTAssertNotEqual(first, try seen(), what)
    }

    private func openScreen() throws {
        app.buttons["Open the side panel"].firstMatch.tap()
        let settings = element("rail-settings")
        XCTAssertTrue(settings.waitForExistence(timeout: 20), app.debugDescription)
        settings.tap()
        let tab = element("settings-tab-phone")
        XCTAssertTrue(tab.waitForExistence(timeout: 30), app.debugDescription)
        tab.tap()
        let row = element("settings-screen-watch")
        XCTAssertTrue(row.waitForExistence(timeout: 20), app.debugDescription)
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
        XCTAssertEqual(kinds, wanted, what)
        if let near, let place = came.first?.split(separator: " ").last?.split(separator: ",").compactMap({ Double($0) }), place.count == 2 {
            XCTAssertEqual(place[0], near.x, accuracy: 12, what); XCTAssertEqual(place[1], near.y, accuracy: 12, what)
        }
    }

    private func pair(_ harness: Harness) async throws {
        let begun = try await harness.run("begin") as! [String: Any], pairing = begun["pairingId"] as! String
        // (Nothing of the screen is said on a failure until the code is off it.)
        app.launch()
        let start = app.buttons["Get started"]
        XCTAssertTrue(start.waitForExistence(timeout: 90), "the welcome")
        start.tap()
        let enter = app.buttons["Enter a code"]
        XCTAssertTrue(enter.waitForExistence(timeout: 20), "the way to type the code")
        enter.tap()
        let field = app.secureTextFields["pair-entry"]
        XCTAssertTrue(field.waitForExistence(timeout: 20), "the code's field")
        // On a busy runner the keyboard comes late, or the touch before the field took any: nothing is typed before it is there.
        for _ in 0..<4 where !app.keyboards.firstMatch.exists { field.tap(); _ = app.keyboards.firstMatch.waitForExistence(timeout: 15) }
        XCTAssertTrue(app.keyboards.firstMatch.exists, "the keyboard for the code")
        field.typeText(begun["qr"] as! String)
        app.buttons["Join"].firstMatch.tap()
        let words = try await harness.run("words", ["pairingId": pairing]) as! [String]
        let shown = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "The four words: \(words.joined(separator: ", "))")).firstMatch
        XCTAssertTrue(shown.waitForExistence(timeout: 30), "the engine's own four words")
        _ = try await harness.run("confirm", ["pairingId": pairing, "words": words])
        print("IW screen: paired")
        let ask = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Don’t Allow"]
        XCTAssertTrue(element("bot-top-name").waitForExistence(timeout: 90), app.debugDescription)
        if ask.exists { ask.tap() }
    }

    private func keep(_ name: String) throws {
        try XCUIScreen.main.screenshot().pngRepresentation.write(to: FileManager.default.temporaryDirectory.appendingPathComponent(name + ".png"), options: .atomic)
    }
}
