import XCTest

/// A computer's screen on the phone and the tablet, in both apps, used by touch: it opens at once, turns with the hand and by its button, and what each touch
/// sends is what the page's own line says. The sample computer says what came to it (`-screenSays`).
@MainActor
final class RemoteScreenUITests: XCTestCase {
    private var code: Bool { Bundle(for: Self.self).bundleURL.lastPathComponent.contains("MOSSCode") }
    private var pad: Bool { UIDevice.current.userInterfaceIdiom == .pad }
    private lazy var app = XCUIApplication(bundleIdentifier: code ? "com.waifucave.moss.code.ios" : "com.waifucave.moss.ios")

    private func identified(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }
    private func item(_ name: String) -> XCUIElement { app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", name)).firstMatch }
    private var picture: XCUIElement { identified("screen-picture") }
    private var done: XCUIElement { app.buttons["screen-done"].firstMatch }

    private func open(_ more: [String] = [], direct: Bool = true, there: String? = "Keyboard", held: UIDeviceOrientation = .portrait) {
        // As it is held to begin with, however the last one was left.
        XCUIDevice.shared.orientation = held
        app.launchArguments = (code ? ["-screen", "environments"] : ["-screen", "conversation", "-open", "alpha"])
            + ["-scenario", "screenShare", "-environmentScreen", "Studio", "-stillMotion", "-moss.phone.screen.directTouch", direct ? "YES" : "NO"] + more
        app.launch()
        if let there { XCTAssertTrue(app.buttons[there].firstMatch.waitForExistence(timeout: 60), app.debugDescription) }
    }

    private func wait(_ what: String, _ time: TimeInterval = 15, _ holds: @escaping () -> Bool) {
        let e = expectation(for: NSPredicate { _, _ in holds() }, evaluatedWith: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [e], timeout: time), .completed, what)
    }
    private var wide: Bool { app.frame.width > app.frame.height }

    // MARK: The way in and out

    func testItOpensAtOnceAndTheCrossLeavesInOneGo() {
        open()
        XCTAssertFalse(item("Main display").exists, "no list of displays")
        XCTAssertFalse(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS '1440'")).firstMatch.exists, "no sizes")
        XCTAssertEqual(done.label, "Done", "what it is read out as")
        done.tap()
        XCTAssertTrue(picture.waitForNonExistence(timeout: 15))
        XCTAssertFalse(done.exists)
        XCTAssertTrue((code ? item("Environments") : identified("chrome-composer")).waitForExistence(timeout: 20), app.debugDescription)
    }

    func testItOpensFromSettingsAsAPageOfItsOwn() {
        XCUIDevice.shared.orientation = .portrait
        app.launchArguments = ["-screen", "settings", "-scenario", "screenShare", "-stillMotion"]
        app.launch()
        let tab = SettingsTabsChecks.element(app, "settings-tab-phone")
        XCTAssertTrue(tab.waitForExistence(timeout: 60))
        tab.tap()
        let row = identified("settings-screen-watch")
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        while !row.isHittable { app.swipeUp() }
        row.tap()
        XCTAssertTrue(app.buttons["Keyboard"].firstMatch.waitForExistence(timeout: 30), app.debugDescription)
        if pad { XCTAssertGreaterThan(picture.frame.width, app.frame.width * 0.9, "the whole page, not a sheet's") }
        done.tap()
        XCTAssertTrue(row.waitForExistence(timeout: 15), "back where it was opened")
    }

    func testWhenItCannotBeHadOneLineSaysWhy() {
        for (kind, words) in [("refused", "Screen viewing isn't allowed on this Mac yet"), ("none", "Your environment has no screen to share right now.")] {
            open(["-screenKind", kind], there: "screen-again")
            XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", words)).firstMatch.exists, app.debugDescription)
            XCTAssertFalse(app.buttons["Keyboard"].exists)
            app.buttons["screen-again"].tap()
            XCTAssertTrue(app.buttons["screen-again"].waitForExistence(timeout: 15))
            done.tap()
            XCTAssertTrue(done.waitForNonExistence(timeout: 15))
        }
    }

    // MARK: Turning

    /// The phone turned by hand, by the page's own button, and straight from one side to the other. The simulator has no rotation lock: only a phone shows that.
    func testItTurnsWithTheHandAndByItsButtonAndComesBackUpright() throws {
        try XCTSkipIf(pad, "only on an iPhone")
        open()
        XCTAssertFalse(wide)
        for way in [UIDeviceOrientation.landscapeLeft, .landscapeRight] {
            XCUIDevice.shared.orientation = way
            wait("the wide page, \(way.rawValue)") { self.wide && self.done.exists }
            Thread.sleep(forTimeInterval: 1)
            sides()
        }
        XCUIDevice.shared.orientation = .portrait
        wait("upright again") { !self.wide }
        turn()
        wait("turned by its button") { self.wide }
        sides()
        done.tap()
        XCTAssertTrue(picture.waitForNonExistence(timeout: 15), "the cross leaves")
        wait("the app is upright") { !self.wide }
        // The page it was opened from is still there, and opens it again.
        XCTAssertTrue((code ? item("Environments") : identified("chrome-composer")).waitForExistence(timeout: 20), app.debugDescription)
        // Held on its side already when it opens, and left like that.
        XCUIDevice.shared.orientation = .landscapeRight
        Thread.sleep(forTimeInterval: 1)
        XCTAssertFalse(wide, "the app itself stays upright")
        XCUIDevice.shared.orientation = .portrait
    }

    /// The app started with the phone on its side. The app itself is upright then; the screen's page opened from it lies as the phone does. Opened in the app's
    /// first moment, which only `-environmentScreen` does, it is whole, takes touches and turns with the hand.
    func testStartedWithThePhoneOnItsSideThePageIsWhole() throws {
        try XCTSkipIf(pad, "only on an iPhone")
        for way in [UIDeviceOrientation.landscapeLeft, .landscapeRight] {
            open(["-screenSays"], held: way)
            says("a tap", "move \\d+,\\d+; down left 1; up left 1") { at(0.5, 0.5).tap() }
            print("REMOTE started on its side and opened at once: \(wide ? "wide" : "upright")")
            XCUIDevice.shared.orientation = .portrait
            wait("upright") { !self.wide }
            XCUIDevice.shared.orientation = way
            wait("the wide page") { self.wide && self.done.exists }
            Thread.sleep(forTimeInterval: 1)
            sides()
            done.tap()
            XCTAssertTrue(picture.waitForNonExistence(timeout: 15))
            wait("the app is upright") { !self.wide }
            app.terminate()
        }
        // From the app's own pages, as a person gets there.
        XCUIDevice.shared.orientation = .landscapeLeft
        app.launchArguments = ["-screen", "settings", "-scenario", "screenShare", "-stillMotion", "-screenSays", "-moss.phone.screen.directTouch", "YES"]
        app.launch()
        let tab = SettingsTabsChecks.element(app, "settings-tab-phone")
        XCTAssertTrue(tab.waitForExistence(timeout: 60))
        XCTAssertFalse(wide, "the app itself is upright")
        tab.tap()
        let row = identified("settings-screen-watch")
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        while !row.isHittable { app.swipeUp() }
        row.tap()
        wait("the wide page", 40) { self.wide && self.done.exists }
        Thread.sleep(forTimeInterval: 1)
        sides()
        says("a tap", "move \\d+,\\d+; down left 1; up left 1") { at(0.5, 0.5).tap() }
        XCUIDevice.shared.orientation = .portrait
        wait("upright") { !self.wide }
    }

    /// With the keyboard up the last clicked place stays in sight: low on the picture, where the keyboard would leave no room for it.
    func testWhatIsTypedInStaysInSight() throws {
        try XCTSkipIf(pad, "only on an iPhone")
        open(["-screenSays"])
        XCUIDevice.shared.orientation = .landscapeLeft
        wait("the wide page") { self.wide }
        at(0.5, 0.9).tap()
        app.buttons["Keyboard"].firstMatch.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 15))
        let keys = identified("screen-keys")
        XCTAssertTrue(keys.waitForExistence(timeout: 10))
        // (By the frames: a coordinate's own point isn't turned with the page.)
        var clicked: CGFloat { picture.frame.minY + picture.frame.height * 0.9 }
        wait("the clicked place over the keys") { clicked < keys.frame.minY && clicked > 0 }
        XCTAssertLessThan(clicked, keys.frame.minY, "picture \(picture.frame), keys \(keys.frame), page \(app.frame)")
        app.buttons["Hide keyboard"].firstMatch.tap()
        XCUIDevice.shared.orientation = .portrait
    }

    private func turn() {
        app.buttons["screen-more"].firstMatch.tap()
        let row = app.buttons["Turn the picture"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 15))
        row.tap()
    }

    /// The cross and the keyboard at the top of the right side, more at its foot, none over the picture, and the middle free for the camera.
    private func sides() {
        let page = app.frame, cross = done.frame, keys = app.buttons["Keyboard"].firstMatch.frame, more = app.buttons["screen-more"].firstMatch.frame, seen = picture.frame
        for (name, b) in [("cross", cross), ("keyboard", keys), ("more", more)] {
            XCTAssertGreaterThanOrEqual(b.minX, seen.maxX - 1, "\(name) \(b) beside \(seen)")
            XCTAssertLessThanOrEqual(b.maxX, page.maxX, name)
        }
        XCTAssertEqual(cross.minY, 22, accuracy: 3)
        XCTAssertEqual(page.maxY - more.maxY, 22, accuracy: 3)
        XCTAssertGreaterThan(keys.minY, cross.maxY)
        XCTAssertGreaterThan(more.minY, page.midY + 63, "the camera is as long as that")
        XCTAssertLessThan(keys.maxY, page.midY - 63)
        XCTAssertEqual(seen.height, page.height, accuracy: 2, "the whole picture, as high as the phone")
    }

    func testTheOtherDisplayIsChosenUnderThePictureAndUnderMoreOnItsSide() throws {
        open()
        app.buttons["Display"].firstMatch.tap()
        XCTAssertTrue(item("Display 2").waitForExistence(timeout: 15))
        item("Display 2").tap()
        wait("the other display's shape") { abs(self.picture.frame.width / max(1, self.picture.frame.height) - 1920.0 / 1080) < 0.05 }
        try XCTSkipIf(pad, "only on an iPhone")
        XCUIDevice.shared.orientation = .landscapeLeft
        wait("the wide page") { self.wide }
        sides()
        app.buttons["screen-more"].firstMatch.tap()
        for name in ["Turn the picture", "Main display", "Display 2", "Clipboard", "Sound", "Direct touch"] { XCTAssertTrue(item(name).waitForExistence(timeout: 10), name) }
        item("Clipboard").tap()
        XCTAssertTrue(app.buttons["Paste"].firstMatch.waitForExistence(timeout: 15), "copy and paste have no button there")
        XCUIDevice.shared.orientation = .portrait
    }

    // MARK: The touches

    /// What the sample computer says last came to it, and which go it was ("3: down left 1; up left 1"). It stands there until something else comes.
    private func said() -> (go: Int, words: String)? {
        guard let line = try? identified("screen-said").snapshot().label, let colon = line.range(of: ": "), let go = Int(line[..<colon.lowerBound]) else { return nil }
        return (go, String(line[colon.upperBound...]))
    }
    private func says(_ what: String, _ wanted: String, _ touch: () -> Void) {
        // Apart from the one before: another go, and no double click.
        Thread.sleep(forTimeInterval: 1.5)
        let before = said()?.go ?? 0
        touch()
        // All that came is kept: a red row has to say it.
        var came: [String] = []
        let end = Date().addingTimeInterval(15)
        while Date() < end {
            if let now = said(), now.go > before {
                if came.last != now.words { came.append(now.words) }
                if now.words.range(of: "^" + wanted + "$", options: .regularExpression) != nil { return }
            }
            Thread.sleep(forTimeInterval: 0.1)
        }
        XCTFail("\(what): \(came.isEmpty ? "nothing came" : came.joined(separator: " | "))")
    }
    /// How many messages further up a long conversation, an ordinary list of the system's, stands after the same scrolling. (How far it goes differs from one
    /// time to the next, and it glides on: only the way it goes is held against the computer's page.)
    private func listGoesUp(_ points: CGFloat) -> Int {
        app.launchArguments = ["-screen", "conversation", "-open", "alpha", "-scenario", "botStepsLong", "-messages", "240", "-numbered", "YES"]
        app.launch()
        let list = app.scrollViews["conversation-transcript"]
        XCTAssertTrue(list.waitForExistence(timeout: 60), app.debugDescription)
        Thread.sleep(forTimeInterval: 4)
        // The first of the numbered messages on the page.
        func first() -> Int? {
            guard let page = try? app.snapshot() else { return nil }
            var all: [Int] = []
            func look(_ e: any XCUIElementSnapshot) {
                if page.frame.intersects(e.frame), let r = e.label.range(of: "Message ", options: .backwards), let n = Int(e.label[r.upperBound...].prefix { $0.isNumber }) { all.append(n) }
                e.children.forEach(look)
            }
            look(page)
            return all.min()
        }
        let before = first()
        list.scroll(byDeltaX: 0, deltaY: points)
        Thread.sleep(forTimeInterval: 2)
        guard let before, let after = first() else { XCTFail("no numbered message on the page"); return 0 }
        print("REMOTE a trackpad's \(Int(points)) points over a list: from message \(before) to \(after)")
        return before - after
    }
    private func at(_ x: CGFloat, _ y: CGFloat) -> XCUICoordinate { picture.coordinate(withNormalizedOffset: CGVector(dx: x, dy: y)) }

    func testDirectTouchesDoWhatTheLineSays() {
        open(["-screenSays"])
        XCTAssertTrue(item("Tap to click, tap with two fingers to right-click, drag to drag. Drag with two fingers to scroll, pinch to zoom.").exists)
        says("a tap", "move 3[56]\\d,22\\d; down left 1; up left 1") { at(0.25, 0.25).tap() }
        says("two taps", "move \\d+,\\d+; down left 1; up left 1; move \\d+,\\d+; down left 2; up left 2") { at(0.25, 0.25).doubleTap() }
        says("two fingers' tap", "move \\d+,\\d+; down right 1; up right 1") { picture.twoFingerTap() }
        // It begins where the finger was put down: a quarter in, and ends three quarters in.
        says("a drag", "move 3[56]\\d,4[45]\\d; down left 1; move 1[01]\\d\\d,4[45]\\d; up left 1") { at(0.25, 0.5).press(forDuration: 0.05, thenDragTo: at(0.75, 0.5), withVelocity: .slow, thenHoldForDuration: 0.1) }
        says("held, then dragged", "move \\d+,\\d+; down left 1; move \\d+,\\d+; up left 1") { at(0.25, 0.5).press(forDuration: 0.8, thenDragTo: at(0.75, 0.5)) }
        keys()
    }

    /// At the picture's left edge, where the round menu is pulled out: the Apple menu, a sidebar and a window's side are the computer's as anywhere else.
    /// (Two fingers there: ScreenWatchTests, as a coordinate takes only one.)
    func testAtTheLeftEdgeOnlyAPullToTheRightIsTheMenus() {
        for direct in [true, false] {
            open(["-screenSays"], direct: direct)
            let choice = identified("screen-fan-search")
            says("a tap at the Apple menu", direct ? "move 1\\d,1\\d; down left 1; up left 1" : "down left 1; up left 1") { at(0.01, 0.015).tap() }
            XCTAssertFalse(choice.exists, "no menu for a tap")
            says("down the edge", direct ? "move 1\\d,1[78]\\d; down left 1; move \\d+,7[0-3]\\d; up left 1" : "move \\d+,\\d+") {
                at(0.01, 0.2).press(forDuration: 0.05, thenDragTo: at(0.01, 0.8), withVelocity: .slow, thenHoldForDuration: 0.1)
            }
            XCTAssertFalse(choice.exists, "no menu for a drag down")
            says("held at the edge", "(move \\d+,\\d+; )?down left 1; (move \\d+,\\d+; )?up left 1") { at(0.01, 0.5).press(forDuration: 0.8) }
            XCTAssertFalse(choice.exists, "no menu for a hold")
            // A pull opens it, and nothing of the pull goes to the computer.
            Thread.sleep(forTimeInterval: 1.5)
            let before = said()?.go ?? 0
            XCTAssertGreaterThan(before, 0)
            let start = at(0.01, 0.5)
            start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 45, dy: 0)), withVelocity: .slow, thenHoldForDuration: 0.2)
            XCTAssertTrue(choice.waitForExistence(timeout: 5), app.debugDescription)
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.65)).tap()
            XCTAssertTrue(choice.waitForNonExistence(timeout: 5))
            Thread.sleep(forTimeInterval: 1.5)
            wait("the line of the last touch") { self.said() != nil }
            XCTAssertEqual(said()?.go, before, said()?.words ?? "")
        }
    }

    func testTrackpadTouchesDoWhatTheLineSays() {
        // The computer's page goes the way an ordinary list goes: further up is the wheel's "up".
        if pad, !code { XCTAssertGreaterThan(listGoesUp(-200), 0, "the list's own way") }
        open(["-screenSays"], direct: false)
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Drag to move the pointer'")).firstMatch.exists)
        says("a tap", "down left 1; up left 1") { at(0.25, 0.25).tap() }
        says("two fingers' tap", "down right 1; up right 1") { picture.twoFingerTap() }
        says("a drag", "move \\d+,\\d+") { at(0.25, 0.5).press(forDuration: 0.05, thenDragTo: at(0.5, 0.6), withVelocity: .slow, thenHoldForDuration: 0.1) }
        says("held, then dragged", "down left 1; move \\d+,\\d+; up left 1") { at(0.6, 0.5).press(forDuration: 0.8, thenDragTo: at(0.4, 0.5)) }
        if pad {
            says("a trackpad's scrolling", "(move \\d+,\\d+; )?wheel up \\d+(; move \\d+,\\d+)?") { picture.scroll(byDeltaX: 0, deltaY: -200) }
        }
        // Two fingers apart are for the phone's picture alone.
        Thread.sleep(forTimeInterval: 1.5)
        let before = said()?.go ?? 0
        XCTAssertGreaterThan(before, 0)
        let fits = picture.frame.width
        picture.pinch(withScale: 2, velocity: 2)
        XCTAssertGreaterThan(picture.frame.width, fits * 1.3)
        Thread.sleep(forTimeInterval: 1.5)
        XCTAssertEqual(said()?.go, before, said()?.words ?? "")
    }

    /// The phone's keyboard, and over it the keys only a computer has.
    private func keys() {
        app.buttons["Keyboard"].firstMatch.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 15))
        says("a letter", "text a") { app.keys["a"].tap() }
        app.buttons["Command"].firstMatch.tap()
        says("a letter with Command held", "key 55 command; key 0 command") { app.keys["a"].tap() }
        says("Escape", "key 53") { app.buttons["Escape"].firstMatch.tap() }
        let left = app.buttons["Left arrow"].firstMatch
        says("an arrow", "key 123") { left.tap() }
        app.buttons["Hide keyboard"].firstMatch.tap()
    }

    // MARK: Pictures

    /// For the picture job alone (Scripts/pictures.sh, `remote-screen`): what the computer has, every way the phone lies, light and dark.
    func testPictures() throws {
        guard ProcessInfo.processInfo.environment["MOSS_SCREEN_PICTURES"] == "1" else { return }
        continueAfterFailure = true
        let name = (code ? "code" : "moss") + "-remote-screen-" + (ProcessInfo.processInfo.environment["MOSS_SCREEN_DEVICE"] ?? "iphone")
        for look in ["light", "dark"] {
            func shot(_ what: String) throws {
                Thread.sleep(forTimeInterval: 1.5)
                let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(name)-\(what)-\(look).png")
                try XCUIScreen.main.screenshot().pngRepresentation.write(to: url, options: .atomic)
            }
            for kind in ["two", "one", "hd", "refused", "none"] {
                let had = !["refused", "none"].contains(kind)
                open(["-screenKind", kind] + (look == "dark" ? ["-dark"] : []), there: had ? "Keyboard" : "screen-again")
                try shot("\(kind)-upright")
                if kind == "two" {
                    app.buttons["Display"].firstMatch.tap()
                    try shot("displays-upright")
                    app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.97)).tap()
                    app.buttons["screen-more"].firstMatch.tap()
                    try shot("more-upright")
                    app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.97)).tap()
                }
                guard had else { continue }
                // The camera at the left, then at the right.
                for (way, held) in [("side", UIDeviceOrientation.landscapeLeft), ("otherside", .landscapeRight)] where way == "side" || kind != "one" {
                    XCUIDevice.shared.orientation = held
                    wait("the wide page") { self.wide }
                    try shot("\(kind)-\(way)")
                }
                if kind == "two" {
                    app.buttons["screen-more"].firstMatch.tap()
                    try shot("more-side")
                    app.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.5)).tap()
                    app.buttons["Keyboard"].firstMatch.tap()
                    try shot("keys-side")
                }
            }
        }
        XCUIDevice.shared.orientation = .portrait
    }
}
