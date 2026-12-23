import CoreGraphics
import UIKit
import XCTest
@testable import MossPhoneKit

/// Watching and driving the computer's screen: the displays list, the live view's model on the fake client, the touches
/// as the computer's input, the keys, and the cursor.
@MainActor
final class ScreenWatchTests: XCTestCase {
    func fake(_ s: FakeEngineClient.Scenario = .screenShare) -> FakeEngineClient { FakeEngineClient(scenario: s) }

    /// Polls until the condition holds (or fails after ten seconds).
    func until(_ what: String, _ condition: @MainActor () async -> Bool) async {
        for _ in 0..<200 {
            if await condition() { return }
            try? await Task.sleep(for: .milliseconds(50))
        }
        XCTFail("timed out waiting for \(what)")
    }

    let main = FakeScreenSamples.displays[0]
    /// The main display (1440 x 900 points) drawn 360 x 225 points: a point of the picture is four of the display.
    let surface = CGSize(width: 360, height: 225)

    /// A live model on the fake, with its watch.
    private func live(_ c: FakeEngineClient) async -> (ScreenWatchModel, FakeScreenWatch) {
        let m = ScreenWatchModel(display: main, client: c)
        m.start()
        await until("pictures shown") { m.framesShown == 2 }
        let w = await c.screenWatches
        return (m, w[0])
    }

    // MARK: The displays

    func testTheDisplaysAreListedMainFirst() async {
        let m = ScreenDisplaysModel(client: fake())
        await m.load()
        guard case .loaded(let displays) = m.state else { return XCTFail("not loaded: \(m.state)") }
        XCTAssertEqual(displays.map(\.id), [1, 2])
        XCTAssertEqual(displays[0].name, "Main display")
        XCTAssertEqual(displays[0].sizeText, "1440 × 900")
    }

    func testAComputerWithNoScreenSaysWhyAndAnOlderEngineSaysSo() async {
        let none = ScreenDisplaysModel(client: fake(.idle))
        await none.load()
        XCTAssertEqual(none.state, .empty("Your environment can't share its screen: screen control is not on this environment yet"))

        let c = fake()
        await c.setOffersScreen(false)
        let older = ScreenDisplaysModel(client: c)
        await older.load()
        XCTAssertEqual(older.state, .failed(ScreenDisplaysModel.notOfferedWords))

        // A client that doesn't watch screens yet offers none: the protocol's default.
        do { _ = try await NoEngineClient().computerDisplays(); XCTFail("offered") } catch { XCTAssertTrue(error is ScreenNotOffered) }
    }

    // MARK: The live view

    func testStillsAreShownAndEveryFrameIsAcknowledgedInOrder() async {
        let c = fake()
        let (m, w) = await live(c)
        XCTAssertEqual(m.state, .live)
        XCTAssertNotNil(m.picture)
        XCTAssertFalse(m.showsVideo)
        await until("two acks") { w.acked.count == 2 }
        XCTAssertEqual(w.acked, [1_000, 2_000])
        m.stop()
        XCTAssertTrue(w.stopped, "leaving the screen stops the watch")
    }

    func testASlowRelayIsSaidAboveTheStillsAndADirectLinkSaysNothing() async {
        let c = fake()
        await c.setScreenRelayed(true)
        let (m, _) = await live(c)
        XCTAssertTrue(m.relayed)
        XCTAssertEqual(ScreenWatchModel.relayWords, "Less detail: the connection goes through a relay")
        m.stop()
        let (plain, _) = await live(fake())
        XCTAssertFalse(plain.relayed)
        plain.stop()
    }

    func testTheEndIsSaidInPlainWords() async {
        XCTAssertEqual(ScreenWatchModel.words(.stopped, message: nil), "Your environment stopped sharing its screen.")
        XCTAssertEqual(ScreenWatchModel.words(.failed, message: nil), "Your environment couldn't keep sharing its screen.")
        XCTAssertEqual(ScreenWatchModel.words(.linkLost, message: nil), "The connection to your environment was lost.")
        XCTAssertEqual(ScreenWatchModel.words(.broken, message: nil), "Your environment sent something this phone couldn't show.")
        let c = fake()
        let (m, w) = await live(c)
        w.end(.failed, message: "the screen helper stopped")
        await until("ended") { if case .ended = m.state { return true } else { return false } }
        XCTAssertEqual(m.state, .ended("Your environment couldn't keep sharing its screen. It said: the screen helper stopped"))
        XCTAssertFalse(m.canControl)
    }

    func testAWatchThatCannotStartSaysSo() async {
        let c = fake()
        await c.setFail(FakeEngineClient.Failure("down"))
        let m = ScreenWatchModel(display: main, client: c)
        m.start()
        await until("failed") { if case .failed = m.state { return true } else { return false } }
        XCTAssertEqual(m.state, .failed("This screen can't be watched right now."))

        let older = fake()
        await older.setOffersScreen(false)
        let o = ScreenWatchModel(display: main, client: older)
        o.start()
        await until("failed") { if case .failed = o.state { return true } else { return false } }
        XCTAssertEqual(o.state, .failed(ScreenDisplaysModel.notOfferedWords))
    }

    func testARefusedWatchShowsTheComputersOwnWords() async {
        let c = fake()
        await c.setScreenRefusal("MOSS needs the Screen Recording grant to share this screen.")
        let m = ScreenWatchModel(display: main, client: c)
        m.start()
        await until("failed") { if case .failed = m.state { return true } else { return false } }
        XCTAssertEqual(m.state, .failed("MOSS needs the Screen Recording grant to share this screen."))
    }

    func testARefusalWithNoWordsFallsBackToTheGenericSentence() async {
        let c = fake()
        await c.setScreenRefusal("")
        let m = ScreenWatchModel(display: main, client: c)
        m.start()
        await until("failed") { if case .failed = m.state { return true } else { return false } }
        XCTAssertEqual(m.state, .failed(ScreenWatchModel.notWatchableWords))
        XCTAssertEqual(ScreenWatchModel.notWatchableWords, "This screen can't be watched right now.")
    }

    func testTheComputersNoticeIsShownUntilALaterOneReplacesIt() async {
        let c = fake()
        let (m, w) = await live(c)
        XCTAssertNil(m.computerNotice)
        w.say(.notice("MOSS needs the Accessibility grant to control this screen."))
        await until("the notice") { m.computerNotice == "MOSS needs the Accessibility grant to control this screen." }
        w.say(.notice("Control is back."))
        await until("the later notice") { m.computerNotice == "Control is back." }
        m.stop()
    }

    func testAScreenThatCanOnlyBeWatchedSaysSoAndSendsNothing() async {
        let c = fake()
        await c.setScreenControl(false)
        let (m, w) = await live(c)
        XCTAssertFalse(m.canControl)
        XCTAssertEqual(m.controlNote, ScreenWatchModel.watchOnlyWords)
        m.handle(.tap(CGPoint(x: 10, y: 10)), in: surface)
        m.type("hello")
        XCTAssertTrue(w.inputs.isEmpty)
        m.stop()
    }

    func testLeavingTheScreenLetsGoOfWhatIsHeldThenStops() async {
        let c = fake()
        let (m, w) = await live(c)
        XCTAssertTrue(m.canControl)
        m.handle(.press(.began, at: CGPoint(x: 10, y: 10), delta: .zero), in: surface)
        XCTAssertTrue(m.hardwareKey(down: true, hid: 0xE1, modifiers: [.shift]))
        XCTAssertEqual(w.inputs.count, 2)
        m.stop()
        XCTAssertEqual(Array(w.inputs.suffix(2)), [.up(.left, x: 720, y: 450, clicks: 1), .keyUp(code: 56, flags: [.shift])])
        XCTAssertTrue(w.stopped)
    }

    // MARK: The cursor

    func testTheCursorIsDrawnFromItsShapeAtItsHotspotScaledToTheView() async {
        let c = fake()
        let (m, w) = await live(c)
        await until("the pointer and its shape") { m.cursor != nil && m.cursorShape != nil }
        XCTAssertEqual(m.cursor, CGPoint(x: 720, y: 450))
        // The arrow is 12 x 18 display points, its hotspot at the tip; a display point is a quarter of a view point here.
        let arrow = m.cursorFrame(in: surface)
        XCTAssertEqual(arrow?.origin.x, 180)
        XCTAssertEqual(arrow?.origin.y, 112.5)
        XCTAssertEqual(arrow?.width, 3)
        XCTAssertEqual(arrow?.height, 4.5)

        w.say(.shape(id: "iBeam", png: FakeScreenSamples.arrowPNG, hotspot: CGPoint(x: 4, y: 8)))
        w.say(.cursor(x: 100, y: 40, shapeId: "iBeam"))
        await until("the new shape") { m.cursor == CGPoint(x: 100, y: 40) }
        let beam = m.cursorFrame(in: surface)
        XCTAssertEqual(beam?.origin.x, 24)
        XCTAssertEqual(beam?.origin.y, 8)
        XCTAssertEqual(beam?.width, 3)
        // The phone's pointer follows the computer's.
        XCTAssertEqual(m.pointer.position, CGPoint(x: 100, y: 40))
        m.stop()
    }

    func testTheCursorFrameScalesThePictureAndItsHotspot() {
        let f = ScreenGeometry.cursorFrame(at: CGPoint(x: 100, y: 50), hotspot: CGPoint(x: 4, y: 6), picture: CGSize(width: 16, height: 24), surface: CGSize(width: 720, height: 450), display: CGSize(width: 1440, height: 900))
        XCTAssertEqual(f?.origin.x, 48)
        XCTAssertEqual(f?.origin.y, 22)
        XCTAssertEqual(f?.width, 8)
        XCTAssertEqual(f?.height, 12)
        XCTAssertNil(ScreenGeometry.cursorFrame(at: .zero, hotspot: .zero, picture: CGSize(width: 1, height: 1), surface: CGSize(width: 10, height: 10), display: .zero))
    }

    // MARK: View points and display points

    func testThePointerIsNeverASpeckAndItsTipStaysWhereItPoints() {
        let f = ScreenGeometry.cursorFrame(at: CGPoint(x: 720, y: 450), hotspot: CGPoint(x: 4, y: 2), picture: CGSize(width: 12, height: 18), surface: surface, display: CGSize(width: 1440, height: 900), least: 0.75)
        XCTAssertEqual(f, CGRect(x: 180 - 3, y: 112.5 - 1.5, width: 9, height: 13.5))
    }

    func testViewPointsMapToDisplayPointsAndBack() {
        let d = main.size
        let p = ScreenGeometry.displayPoint(CGPoint(x: 180, y: 112.5), in: surface, display: d)
        XCTAssertEqual(p?.x, 720)
        XCTAssertEqual(p?.y, 450)
        // A point off the picture is brought to the display's edge.
        let off = ScreenGeometry.displayPoint(CGPoint(x: -10, y: 500), in: surface, display: d)
        XCTAssertEqual(off?.x, 0)
        XCTAssertEqual(off?.y, 900)
        XCTAssertNil(ScreenGeometry.displayPoint(CGPoint(x: 1, y: 1), in: .zero, display: d), "a surface with no size has no point")
        let back = ScreenGeometry.surfacePoint(CGPoint(x: 720, y: 450), in: surface, display: d)
        XCTAssertEqual(back?.x, 180)
        XCTAssertEqual(back?.y, 112.5)
        XCTAssertEqual(ScreenGeometry.ratio(surface: surface, display: d), 4)
    }

    // MARK: Touches as input

    func testTrackpadModeMovesThePointerByTheFingerAndClicksWhereItIs() {
        var p = ScreenPointer(display: main.size)
        XCTAssertFalse(p.direct, "trackpad mode is the default")
        XCTAssertEqual(p.position, CGPoint(x: 720, y: 450), "the pointer starts in the middle")
        let at = CGPoint(x: 5, y: 5)
        XCTAssertEqual(p.handle(.tap(at), surface: surface, now: 0), [.down(.left, x: 720, y: 450, clicks: 1), .up(.left, x: 720, y: 450, clicks: 1)])
        XCTAssertEqual(p.handle(.pan(.began, at: at, delta: .zero), surface: surface, now: 10), [])
        XCTAssertEqual(p.handle(.pan(.changed, at: at, delta: CGVector(dx: 10, dy: 5)), surface: surface, now: 10), [.move(x: 760, y: 470)])
        XCTAssertEqual(p.handle(.pan(.changed, at: at, delta: CGVector(dx: 1000, dy: -1000)), surface: surface, now: 10), [.move(x: 1440, y: 0)], "kept on the display")
        XCTAssertEqual(p.handle(.pan(.ended, at: at, delta: .zero), surface: surface, now: 10), [])
        XCTAssertEqual(p.handle(.twoFingerTap(at), surface: surface, now: 20), [.down(.right, x: 1440, y: 0, clicks: 1), .up(.right, x: 1440, y: 0, clicks: 1)])
        // Two fingers dragged down scroll the computer's view up: a positive wheel, in display points.
        XCTAssertEqual(p.handle(.scroll(at: at, delta: CGVector(dx: 0, dy: 10)), surface: surface, now: 30), [.wheel(dx: 0, dy: 40)])
        XCTAssertEqual(p.handle(.scroll(at: at, delta: .zero), surface: surface, now: 30), [])
        // Held, then dragged: the button goes down, the pointer moves with it, and it comes up at the end.
        XCTAssertEqual(p.handle(.press(.began, at: at, delta: .zero), surface: surface, now: 40), [.down(.left, x: 1440, y: 0, clicks: 1)])
        XCTAssertEqual(p.held, [.left])
        XCTAssertEqual(p.handle(.press(.changed, at: at, delta: CGVector(dx: -10, dy: 10)), surface: surface, now: 40), [.move(x: 1400, y: 40)])
        XCTAssertEqual(p.handle(.press(.ended, at: at, delta: .zero), surface: surface, now: 40), [.up(.left, x: 1400, y: 40, clicks: 1)])
        XCTAssertTrue(p.held.isEmpty)
    }

    func testTwoQuickTapsAreADoubleClick() {
        var p = ScreenPointer(display: main.size)
        let at = CGPoint(x: 5, y: 5)
        XCTAssertEqual(p.handle(.tap(at), surface: surface, now: 0), [.down(.left, x: 720, y: 450, clicks: 1), .up(.left, x: 720, y: 450, clicks: 1)])
        XCTAssertEqual(p.handle(.tap(at), surface: surface, now: 0.2), [.down(.left, x: 720, y: 450, clicks: 2), .up(.left, x: 720, y: 450, clicks: 2)])
        XCTAssertEqual(p.handle(.tap(at), surface: surface, now: 0.4), [.down(.left, x: 720, y: 450, clicks: 3), .up(.left, x: 720, y: 450, clicks: 3)])
        XCTAssertEqual(p.handle(.tap(at), surface: surface, now: 5), [.down(.left, x: 720, y: 450, clicks: 1), .up(.left, x: 720, y: 450, clicks: 1)], "a slow tap is a new click")
    }

    func testDirectTouchPutsThePointerWhereTheFingerIs() {
        var p = ScreenPointer(display: main.size)
        p.direct = true
        XCTAssertEqual(p.handle(.tap(CGPoint(x: 90, y: 45)), surface: surface, now: 0), [.move(x: 360, y: 180), .down(.left, x: 360, y: 180, clicks: 1), .up(.left, x: 360, y: 180, clicks: 1)])
        XCTAssertEqual(p.handle(.pan(.began, at: .zero, delta: .zero), surface: surface, now: 10), [.move(x: 0, y: 0), .down(.left, x: 0, y: 0, clicks: 1)])
        XCTAssertEqual(p.handle(.pan(.changed, at: CGPoint(x: 360, y: 225), delta: .zero), surface: surface, now: 10), [.move(x: 1440, y: 900)])
        XCTAssertEqual(p.handle(.pan(.ended, at: CGPoint(x: 400, y: 300), delta: .zero), surface: surface, now: 10), [.move(x: 1440, y: 900), .up(.left, x: 1440, y: 900, clicks: 1)])
        XCTAssertEqual(p.handle(.twoFingerTap(CGPoint(x: 180, y: 112.5)), surface: surface, now: 20), [.move(x: 720, y: 450), .down(.right, x: 720, y: 450, clicks: 1), .up(.right, x: 720, y: 450, clicks: 1)])
    }

    func testACancelledTouchLetsGoOfEveryButtonHeld() {
        var p = ScreenPointer(display: main.size)
        _ = p.handle(.press(.began, at: .zero, delta: .zero), surface: surface, now: 0)
        XCTAssertEqual(p.handle(.press(.cancelled, at: .zero, delta: .zero), surface: surface, now: 0), [.up(.left, x: 720, y: 450, clicks: 1)])
        XCTAssertTrue(p.held.isEmpty)
        var d = ScreenPointer(display: main.size)
        d.direct = true
        _ = d.handle(.pan(.began, at: .zero, delta: .zero), surface: surface, now: 0)
        XCTAssertEqual(d.handle(.pan(.cancelled, at: .zero, delta: .zero), surface: surface, now: 0), [.up(.left, x: 0, y: 0, clicks: 1)])
        // With nothing held, a cancel sends nothing.
        XCTAssertEqual(d.handle(.cancelled, surface: surface, now: 0), [])
    }

    func testAnIPadPointerActsWhereItPoints() {
        var p = ScreenPointer(display: main.size)
        XCTAssertEqual(p.handle(.hover(CGPoint(x: 180, y: 0)), surface: surface, now: 0), [.move(x: 720, y: 0)])
        XCTAssertEqual(p.handle(.pointerDown(CGPoint(x: 180, y: 0), .right), surface: surface, now: 0), [.move(x: 720, y: 0), .down(.right, x: 720, y: 0, clicks: 1)])
        XCTAssertEqual(p.handle(.cancelled, surface: surface, now: 0), [.up(.right, x: 720, y: 0, clicks: 1)])
        XCTAssertEqual(p.handle(.pointerUp(CGPoint(x: 180, y: 0), .right), surface: surface, now: 0), [.move(x: 720, y: 0)], "a button let go already isn't let go twice")
    }

    func testThePointerFollowsTheComputersCursorExceptDuringADrag() {
        var p = ScreenPointer(display: main.size)
        p.follow(CGPoint(x: 100, y: 200))
        XCTAssertEqual(p.position, CGPoint(x: 100, y: 200))
        p.follow(CGPoint(x: -50, y: 2000))
        XCTAssertEqual(p.position, CGPoint(x: 0, y: 900), "a pointer on another display is brought to this one's edge")
        _ = p.handle(.press(.began, at: .zero, delta: .zero), surface: surface, now: 0)
        p.follow(CGPoint(x: 5, y: 5))
        XCTAssertEqual(p.position, CGPoint(x: 0, y: 900), "the environment's late reports don't pull a drag back")
    }

    // MARK: Keys

    func testCommandIsSentAsControlToAWindowsOrLinuxComputerAndAMacKeepsItsOwn() async {
        XCTAssertEqual(ScreenKeys.flags([.command], os: .windows), [.control])
        XCTAssertEqual(ScreenKeys.flags([.shift, .control, .command], os: .linux), [.shift, .control])
        XCTAssertEqual(ScreenKeys.flags([.command], os: .macos), [.command])
        XCTAssertEqual(ScreenKeys.flags([.command]), [.command])
        XCTAssertEqual(ScreenKeys.code(hid: 0xE3, os: .windows), 59)
        XCTAssertEqual(ScreenKeys.code(hid: 0xE7, os: .linux), 62)
        XCTAssertEqual(ScreenKeys.code(hid: 0xE3, os: .macos), 55)
        XCTAssertEqual(ScreenKeys.code(hid: 0xE3, os: nil), 55)
        var win = main
        win.os = .windows
        let c = fake()
        let m = ScreenWatchModel(display: win, client: c)
        m.start()
        await until("pictures shown") { m.framesShown == 2 }
        let w = (await c.screenWatches)[0]
        XCTAssertTrue(m.hardwareKey(down: true, hid: 0xE3, modifiers: [.command]))
        XCTAssertTrue(m.hardwareKey(down: true, hid: 0x06, modifiers: [.command]))
        XCTAssertEqual(Array(w.inputs.suffix(2)), [.keyDown(code: 59, flags: [.control]), .keyDown(code: 8, flags: [.control])])
        m.stop()
    }

    func testHardwareKeysMapFromHIDUsageToVirtualKeyCodes() {
        XCTAssertEqual(ScreenKeys.code(hid: 0x04), 0, "A")
        XCTAssertEqual(ScreenKeys.code(hid: 0x1D), 6, "Z")
        XCTAssertEqual(ScreenKeys.code(hid: 0x1E), 18, "1")
        XCTAssertEqual(ScreenKeys.code(hid: 0x27), 29, "0")
        XCTAssertEqual(ScreenKeys.code(hid: 0x28), 36, "return")
        XCTAssertEqual(ScreenKeys.code(hid: 0x29), 53, "escape")
        XCTAssertEqual(ScreenKeys.code(hid: 0x2A), 51, "delete")
        XCTAssertEqual(ScreenKeys.code(hid: 0x2B), 48, "tab")
        XCTAssertEqual(ScreenKeys.code(hid: 0x2C), 49, "space")
        XCTAssertEqual(ScreenKeys.code(hid: 0x3A), 122, "F1")
        XCTAssertEqual(ScreenKeys.code(hid: 0x4C), 117, "forward delete")
        XCTAssertEqual(ScreenKeys.code(hid: 0x50), 123, "left")
        XCTAssertEqual(ScreenKeys.code(hid: 0x4F), 124, "right")
        XCTAssertEqual(ScreenKeys.code(hid: 0x51), 125, "down")
        XCTAssertEqual(ScreenKeys.code(hid: 0x52), 126, "up")
        XCTAssertEqual(ScreenKeys.code(hid: 0xE1), 56, "left shift")
        XCTAssertEqual(ScreenKeys.code(hid: 0xE3), 55, "left command")
        XCTAssertEqual(ScreenKeys.code(hid: 0xE7), 54, "right command")
        XCTAssertNil(ScreenKeys.code(hid: 0x00), "a key with no code isn't sent")
        XCTAssertEqual(ScreenKeys.flags([.command, .shift]), [.shift, .command])
        XCTAssertEqual(ScreenKeys.flags([.alternate, .control]), [.control, .option])
        XCTAssertEqual(ScreenKeys.flags([.alphaShift]), [], "caps lock is not a modifier the environment takes")
        XCTAssertEqual(ScreenKeys.Soft.allCases.map(\.code), [53, 48, 123, 126, 125, 124, 117, 115, 119, 116, 121, 122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111])
    }

    func testTheSoftwareKeyboardSendsTextAndItsKeysAsKeys() async {
        let c = fake()
        let (m, w) = await live(c)
        m.type("hi")
        m.type("\n")
        m.type("\t")
        m.deleteBackward()
        m.press(.escape)
        m.press(.left)
        XCTAssertEqual(w.inputs, [
            .text("hi"),
            .keyDown(code: 36, flags: []), .keyUp(code: 36, flags: []),
            .keyDown(code: 48, flags: []), .keyUp(code: 48, flags: []),
            .keyDown(code: 51, flags: []), .keyUp(code: 51, flags: []),
            .keyDown(code: 53, flags: []), .keyUp(code: 53, flags: []),
            .keyDown(code: 123, flags: []), .keyUp(code: 123, flags: []),
        ])
        m.stop()
    }

    func testAModifierIsHeldForTheNextKeyAndItsOwnKeyGoesDownFirst() async {
        let c = fake()
        let (m, w) = await live(c)
        m.toggle(.command)
        XCTAssertEqual(m.heldForNext, [.command])
        m.type("c")
        XCTAssertEqual(w.inputs, [.keyDown(code: 55, flags: [.command]), .keyDown(code: 8, flags: [.command]), .keyUp(code: 8, flags: [.command]), .keyUp(code: 55, flags: [])])
        XCTAssertEqual(m.heldForNext, [])
        m.type("c")
        XCTAssertEqual(w.inputs.last, .text("c"))
        // Pressed again before a key: let go, and nothing was sent.
        let sent = w.inputs.count
        m.toggle(.option); m.toggle(.option)
        m.press(.left)
        XCTAssertEqual(Array(w.inputs.dropFirst(sent)), [.keyDown(code: 123, flags: []), .keyUp(code: 123, flags: [])])
        // Two at once, and a character that needs Shift: in one order down, in the other up.
        m.toggle(.control); m.toggle(.option)
        m.press(.forwardDelete)
        XCTAssertEqual(w.inputs.suffix(6).map { i -> Int in switch i { case .keyDown(let k, _): Int(k); case .keyUp(let k, _): -Int(k); default: 0 } }, [58, 59, 117, -117, -59, -58])
        m.toggle(.command)
        m.type("?")
        XCTAssertTrue(w.inputs.contains(.keyDown(code: 44, flags: [.shift, .command])))
        m.stop()
    }

    func testCharactersAreOnTheirKeysAndEachComputersModifiersHaveItsNames() {
        for (c, code, shift) in [("a", 0, false), ("Z", 6, true), ("1", 18, false), ("!", 18, true), (" ", 49, false), ("/", 44, false), ("_", 27, true)] as [(Character, UInt16, Bool)] {
            let k = ScreenKeys.key(for: c)
            XCTAssertEqual(k?.code, code, "\(c)"); XCTAssertEqual(k?.shift, shift, "\(c)")
        }
        XCTAssertNil(ScreenKeys.key(for: "ž"))
        XCTAssertEqual(ScreenKeys.modifiers(nil).map(\.label), ["⌘", "⌥", "⌃", "⇧"])
        XCTAssertEqual(ScreenKeys.modifiers(.windows).map(\.label), ["ctrl", "alt", "shift", "super"])
        XCTAssertEqual(ScreenKeys.Soft.f5.label, "F5")
    }

    // MARK: Larger, and moved

    func testThePictureFitsAndTwoFingersMakeItLargerAroundThemselves() {
        var z = ScreenZoom()
        let display = CGSize(width: 1440, height: 900), room = CGSize(width: 360, height: 500)
        z.lay(room: room, display: display)
        XCTAssertEqual(z.size, CGSize(width: 360, height: 225))
        XCTAssertEqual(z.origin, CGPoint(x: 0, y: 137.5))
        XCTAssertFalse(z.isPart)
        // What is under the fingers stays there.
        let at = CGPoint(x: 90, y: 250)
        z.pinch(4, around: at, by: .zero)
        XCTAssertEqual(z.size.width, 1440, accuracy: 0.01)
        XCTAssertEqual((at.x - z.origin.x) / z.size.width, 0.25, accuracy: 0.001)
        XCTAssertEqual((at.y - z.origin.y) / z.size.height, 0.5, accuracy: 0.001)
        // Never past its edges, never over six times, never smaller than it fits.
        z.pinch(1, around: at, by: CGVector(dx: 5000, dy: 5000))
        XCTAssertEqual(z.origin, .zero)
        z.pinch(100, around: at, by: .zero)
        XCTAssertEqual(z.scale, 6)
        z.pinch(0.001, around: at, by: .zero)
        XCTAssertEqual([z.origin.x, z.origin.y, z.scale], [0, 137.5, 1])
    }

    func testALargerPictureMovesWithThePointerAndTheKeyboardLeavesItsSize() {
        var z = ScreenZoom()
        let display = CGSize(width: 1440, height: 900)
        z.lay(room: CGSize(width: 360, height: 500), display: display)
        z.follow(CGPoint(x: 1440, y: 900), display: display)
        XCTAssertEqual(z.origin, CGPoint(x: 0, y: 137.5), "it fits: nothing moves")
        z.pinch(4, around: .zero, by: .zero)
        z.follow(CGPoint(x: 1440, y: 900), display: display)
        XCTAssertEqual(z.origin, CGPoint(x: 360 - 1440, y: 500 - 900), "the corner is seen")
        z.follow(CGPoint(x: 1200, y: 700), display: display)
        XCTAssertEqual(z.origin, CGPoint(x: 360 - 1440, y: 500 - 900), "well inside: it stays")
        z.follow(CGPoint(x: 1100, y: 700), display: display)
        XCTAssertGreaterThan(z.origin.x, 360 - 1440)
        // On its side with the keyboard up the room is low: the picture keeps its size, and the pointer is brought into what is left.
        var side = ScreenZoom()
        side.lay(room: CGSize(width: 700, height: 390), display: display)
        side.lay(room: CGSize(width: 700, height: 150), display: display)
        XCTAssertEqual(side.size.height, 390, accuracy: 0.01)
        side.follow(CGPoint(x: 720, y: 890), display: display)
        XCTAssertEqual(side.origin.y, 150 - 390, accuracy: 0.01)
    }

    func testOnItsSideTheButtonsAreBesideThePictureWhereverThatCostsItNothing() {
        let mac = CGSize(width: 1440, height: 900), hd = CGSize(width: 1920, height: 1080), wide = CGSize(width: 3440, height: 1440)
        // A phone with its camera at the left: the strip is the edge its shape keeps free at the right anyway, whatever the screen's shape.
        let phone = CGSize(width: 874, height: 402)
        for display in [mac, hd, wide] {
            let s = ScreenSide(page: phone, left: 62, right: 62, cameraLeft: true, display: display)
            XCTAssertEqual([s.left, s.right], [62, 62]); XCTAssertTrue(s.beside); XCTAssertFalse(s.onLeft)
        }
        XCTAssertTrue(ScreenSide(page: phone, left: 62, right: 62, cameraLeft: false, display: mac).onLeft)
        // One with a plain edge: beside a Mac's screen, over the edge of one that fills the phone.
        let plain = CGSize(width: 740, height: 360)
        let beside = ScreenSide(page: plain, left: 0, right: 0, cameraLeft: true, display: mac)
        XCTAssertEqual([beside.left, beside.right], [0, 60]); XCTAssertTrue(beside.beside)
        let small = CGSize(width: 667, height: 375)
        let over = ScreenSide(page: small, left: 0, right: 0, cameraLeft: true, display: hd)
        XCTAssertEqual([over.left, over.right], [0, 0]); XCTAssertFalse(over.beside)
        XCTAssertTrue(ScreenSide(page: small, left: 0, right: 0, cameraLeft: true, display: mac).beside)
    }

    func testATouchInTheRoomIsOneOnThePicture() {
        var z = ScreenZoom()
        z.lay(room: CGSize(width: 360, height: 500), display: CGSize(width: 1440, height: 900))
        XCTAssertEqual(z.onPicture(.tap(CGPoint(x: 180, y: 250))), .tap(CGPoint(x: 180, y: 112.5)))
        z.pinch(2, around: CGPoint(x: 180, y: 250), by: .zero)
        XCTAssertEqual(z.onPicture(.tap(CGPoint(x: 180, y: 250))), .tap(CGPoint(x: 360, y: 225)))
    }

    func testALongPasteGoesIn1024UnitLines() async {
        let c = fake()
        let (m, w) = await live(c)
        m.type(String(repeating: "a", count: 2050))
        XCTAssertEqual(w.inputs.count, 3)
        guard case .text(let first) = w.inputs[0], case .text(let last) = w.inputs[2] else { return XCTFail("not text") }
        XCTAssertEqual(first.utf16.count, 1024)
        XCTAssertEqual(last.utf16.count, 2)
        m.stop()
    }

    func testAHardwareKeyGoesDownAndUpWithItsModifiersAndACancelLetsGo() async {
        let c = fake()
        let (m, w) = await live(c)
        XCTAssertTrue(m.hardwareKey(down: true, hid: 0x04, modifiers: [.shift, .command]))
        XCTAssertFalse(m.hardwareKey(down: true, hid: 0x00, modifiers: []), "a key with no code goes to the system")
        XCTAssertEqual(w.inputs, [.keyDown(code: 0, flags: [.shift, .command])])
        m.cancelKeys()
        XCTAssertEqual(w.inputs.last, .keyUp(code: 0, flags: [.shift, .command]))
        XCTAssertTrue(m.hardwareKey(down: true, hid: 0x28, modifiers: []))
        XCTAssertTrue(m.hardwareKey(down: false, hid: 0x28, modifiers: []))
        XCTAssertEqual(Array(w.inputs.suffix(2)), [.keyDown(code: 36, flags: []), .keyUp(code: 36, flags: [])])
        m.stop()
    }

    // MARK: The wire

    private func object(_ i: ScreenInput) -> [String: Any] {
        (try? JSONSerialization.jsonObject(with: Data(i.json.utf8))) as? [String: Any] ?? [:]
    }

    func testEachInputIsTheProtocolsJSONObject() {
        let mv = object(.move(x: 1.5, y: 2))
        XCTAssertEqual(mv["kind"] as? String, "move")
        XCTAssertEqual(mv["x"] as? Double, 1.5)
        XCTAssertEqual(mv["y"] as? Double, 2)
        let down = object(.down(.right, x: 3, y: 4, clicks: 2))
        XCTAssertEqual(down["kind"] as? String, "down")
        XCTAssertEqual(down["button"] as? String, "right")
        XCTAssertEqual(down["clicks"] as? Int, 2)
        let wheel = object(.wheel(dx: 0, dy: -40))
        XCTAssertEqual(wheel["kind"] as? String, "wheel")
        XCTAssertEqual(wheel["dy"] as? Double, -40)
        let key = object(.keyDown(code: 36, flags: [.shift, .command]))
        XCTAssertEqual(key["kind"] as? String, "keyDown")
        XCTAssertEqual(key["code"] as? Int, 36)
        XCTAssertEqual(key["flags"] as? [String], ["shift", "command"])
        let up = object(.keyUp(code: 36, flags: []))
        XCTAssertEqual(up["kind"] as? String, "keyUp")
        XCTAssertNil(up["flags"], "no flags, no field")
        let text = object(.text("héllo \"x\"\n"))
        XCTAssertEqual(text["kind"] as? String, "text")
        XCTAssertEqual(text["text"] as? String, "héllo \"x\"\n")
        XCTAssertFalse(ScreenInput.text("a\nb").json.contains("\n"), "one line: a newline in the text is escaped")
    }
}
