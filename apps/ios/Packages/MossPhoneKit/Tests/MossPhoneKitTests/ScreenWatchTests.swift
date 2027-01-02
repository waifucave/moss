import AVFoundation
import CoreGraphics
import SwiftUI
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

    /// One finger's tap is a click, two fingers' a right-click; a mouse's right button is asked of a pointer alone.
    func testAFingersTapIsNeverTheMousesRightButton() throws {
        let window = UIWindow(frame: CGRect(origin: .zero, size: surface))
        window.rootViewController = UIHostingController(rootView: ScreenTouchSurface(active: true, zooms: true, onGesture: { _, _ in }, onPinch: { _, _, _ in }))
        window.isHidden = false
        window.layoutIfNeeded()
        defer { window.isHidden = true }
        func all(_ v: UIView) -> [UIView] { [v] + v.subviews.flatMap(all) }
        let taps = all(window).flatMap { $0.gestureRecognizers ?? [] }.compactMap { $0 as? UITapGestureRecognizer }
        let finger = NSNumber(value: UITouch.TouchType.direct.rawValue), pointer = NSNumber(value: UITouch.TouchType.indirectPointer.rawValue)
        let right = taps.filter { $0.buttonMaskRequired == .secondary }
        XCTAssertEqual(right.count, 1)
        XCTAssertEqual(right.first?.allowedTouchTypes, [pointer])
        XCTAssertEqual(taps.filter { $0.buttonMaskRequired != .secondary && $0.allowedTouchTypes.contains(finger) }.map(\.numberOfTouchesRequired).sorted(), [1, 2])
    }

    @Observable final class Watched { var model: ScreenWatchModel; init(_ m: ScreenWatchModel) { model = m } }
    private struct WatchedPage: View {
        let watched: Watched
        var body: some View {
            NavigationStack { ScreenWatchScreen(model: watched.model, computerName: "Studio", displays: FakeScreenSamples.displays, watch: { _ in watched.model }).id(ObjectIdentifier(watched.model)) }
        }
    }

    /// A video has one view. It is where the picture is, and as large, whatever part of the page held it before.
    func testTheVideosViewIsOnThePageAsLargeAsThePicture() async throws {
        let c = fake()
        await c.setScreenScript([.config(codec: .h264, width: 160, height: 100, codecString: "avc1.42E01E")]
            + (try TabWatchTests.encodeSamples(frames: 3, width: 160, height: 100)).map { .frame(key: $0.key, timestamp: $0.timestamp, data: $0.data) })
        let watched = Watched(ScreenWatchModel(display: main, client: c))
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        window.rootViewController = UIHostingController(rootView: WatchedPage(watched: watched))
        window.isHidden = false
        defer { window.isHidden = true }
        func placed(_ what: String, wide: ClosedRange<CGFloat>) async throws {
            let m = watched.model
            func right() -> Bool { m.video.window === window && wide.contains(m.video.bounds.width) && abs(m.video.bounds.width / max(1, m.video.bounds.height) - 1.6) < 0.03 }
            await until(what) { m.seen && right() }
            // What was there before has left the page by now, and took nothing with it.
            try await Task.sleep(for: .milliseconds(600))
            XCTAssertTrue(right(), "\(what): \(m.video.condition)")
        }
        try await placed("opened", wide: 370...402)
        window.frame = CGRect(x: 0, y: 0, width: 874, height: 402)
        try await placed("on its side", wide: 560...874)
        window.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        try await placed("upright again", wide: 370...402)
        watched.model.retry()
        try await placed("after Watch again", wide: 370...402)
        watched.model = ScreenWatchModel(display: main, client: c)
        try await placed("after Try again", wide: 370...402)
        watched.model.stop()
    }

    /// A live model on the fake, with its watch.
    private func live(_ c: FakeEngineClient) async -> (ScreenWatchModel, FakeScreenWatch) {
        let m = ScreenWatchModel(display: main, client: c)
        m.start()
        await until("pictures shown") { m.framesShown == 2 }
        XCTAssertTrue(m.seen, "a still picture is to be seen the moment it is there")
        let w = await c.screenWatches
        return (m, w[0])
    }

    // MARK: The better videos

    /// A stream whose keyframe carries parameter sets and no decoder takes.
    private func unreadable(_ stamps: Int64...) -> [TabPiece] {
        let data = Data([0, 0, 0, 1, 0x40, 1, 1, 0, 0, 0, 1, 0x42, 1, 1, 0, 0, 0, 1, 0x44, 1, 1, 0, 0, 0, 1, 0x28, 1, 1])
        return [.config(codec: .hevc, width: 160, height: 100, codecString: "hev1.1.6.L153.B0")] + stamps.map { .frame(key: true, timestamp: $0, data: data) }
    }
    private func baseline(width: Int = 160, height: Int = 100, from: Int64 = 100) throws -> [TabPiece] {
        [.config(codec: .h264, width: width, height: height, codecString: "avc1.42E01E")]
            + (try TabWatchTests.encodeSamples(frames: 3, width: width, height: height)).map { .frame(key: $0.key, timestamp: $0.timestamp + from, data: $0.data) }
    }

    func testThePhoneNamesWhatItsOwnSystemSaysItCanDecode() async {
        let c = fake()
        let (m, w) = await live(c)
        let named = await c.screenCodecs
        XCTAssertEqual(named, [ScreenCodec.here])
        XCTAssertEqual(w.named, [], "nothing failed: nothing is asked again")
        m.stop()
    }

    func testWhereTheDecoderFailsTheComputerIsAskedOnceWithoutThatVideoAndItIsNotNamedAgain() async throws {
        let c = fake()
        await c.setScreenScript(unreadable(1, 2, 3))
        let m = ScreenWatchModel(display: main, client: c)
        m.codecs = [.hevc, .high]
        m.start()
        await until("the three answered") { await c.screenWatches.first?.acked.count == 3 }
        let w = await c.screenWatches[0]
        XCTAssertEqual(w.named, [[.high]], "asked once, and what still came of that video asks nothing more")
        XCTAssertEqual(m.framesShown, 0)
        let next = try baseline()
        w.another = { _ in next }
        try await w.nameCodecs([])
        await until("the other video shown") { m.framesShown == 3 }
        XCTAssertEqual(m.state, .live)
        XCTAssertFalse(w.stopped, "the same watch goes on")
        m.retry()
        await until("watched again") { await c.screenWatches.count == 2 }
        let named = await c.screenCodecs
        XCTAssertEqual(named, [[.hevc, .high], [.high]])
        m.stop()
    }

    /// Another video follows (one joined who can't decode the first): the last picture stays until the first of the new one.
    func testTheLastPictureStaysWhileOneVideoFollowsAnother() async throws {
        let c = fake()
        await c.setScreenScript(try baseline() + [.config(codec: .h264, width: 80, height: 50, codecString: "avc1.640014")])
        let m = ScreenWatchModel(display: main, client: c)
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        window.rootViewController = UIHostingController(rootView: WatchedPage(watched: Watched(m)))
        window.isHidden = false
        defer { window.isHidden = true }
        await until("the first video to be seen") { m.framesShown == 3 && m.video.seen }
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertTrue(m.video.seen, "the picture was taken away before another came")
        XCTAssertTrue(m.showsVideo)
        m.stop()
    }

    // MARK: The displays

    func testTheDisplaysAreListedMainFirst() async {
        let c = fake()
        func display(_ id: UInt32, main: Bool = false) -> ComputerDisplay { ComputerDisplay(id: id, width: 1920, height: 1080, main: main) }
        // The computer may list the main one anywhere; with none marked the first is taken.
        for (listed, wanted) in [([display(7), display(3, main: true), display(9)], [3, 7, 9]), ([display(7), display(3)], [7, 3])] as [([ComputerDisplay], [UInt32])] {
            await c.setScreenDisplays(listed)
            let m = ScreenDisplaysModel(client: c)
            await m.load()
            XCTAssertEqual(m.displays.map(\.id), wanted)
        }
        let three = [display(3, main: true), display(7), display(9)]
        XCTAssertEqual(three.map { ComputerDisplay.title($0, among: three) }, ["Main display", "Display 2", "Display 3"])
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
        XCTAssertEqual(Array(w.inputs.prefix(2)), [.move(x: 40, y: 40), .down(.left, x: 40, y: 40, clicks: 1)], "direct touch to begin with")
        XCTAssertEqual(w.inputs.count, 3)
        m.stop()
        XCTAssertEqual(Array(w.inputs.suffix(2)), [.up(.left, x: 40, y: 40, clicks: 1), .keyUp(code: 56, flags: [.shift])])
        XCTAssertTrue(w.stopped)
    }

    // MARK: The phone kept awake

    @Observable final class Page { var phase = ScenePhase.active; var watched: ScreenWatchModel? }
    private struct PageView: View {
        let page: Page
        var body: some View {
            NavigationStack {
                if let m = page.watched {
                    ScreenWatchScreen(model: m, computerName: "Studio", displays: [], watch: { _ in m }).id(ObjectIdentifier(m)).environment(\.scenePhase, page.phase)
                } else { Text("The displays") }
            }
        }
    }

    func testThePhoneStaysAwakeOnlyWhileTheScreenIsInFrontAndItsPicturesCome() async {
        let c = fake(), page = Page()
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 800))
        window.rootViewController = UIHostingController(rootView: PageView(page: page))
        window.isHidden = false
        defer { window.isHidden = true; PhoneAwake.keep(false) }
        XCTAssertFalse(PhoneAwake.kept)

        page.watched = ScreenWatchModel(display: main, client: c)
        await until("awake while it is watched") { PhoneAwake.kept }
        page.phase = .background
        await until("not with the app put away") { !PhoneAwake.kept }
        page.phase = .active
        await until("awake again") { PhoneAwake.kept }
        page.watched = nil
        await until("not once the view is left") { !PhoneAwake.kept }

        let second = ScreenWatchModel(display: main, client: c)
        page.watched = second
        await until("awake in the next one") { PhoneAwake.kept }
        await c.screenWatches.last?.end(.linkLost)
        await until("not once the environment has gone") { !PhoneAwake.kept }
        if case .ended = second.state {} else { XCTFail("the watch has ended: \(second.state)") }
    }

    // MARK: The sound

    /// What a test hears with: it keeps what it was given, and says what the phone would.
    private final class Ear: ScreenSounding, @unchecked Sendable {
        private let lock = NSLock()
        private var _packets: [Data] = []
        private var _closed = false
        let changed: @Sendable (ScreenSoundChange) -> Void
        init(_ changed: @escaping @Sendable (ScreenSoundChange) -> Void) { self.changed = changed }
        var packets: [Data] { lock.withLock { _packets } }
        var closed: Bool { lock.withLock { _closed } }
        func packet(_ opus: Data) { lock.withLock { _packets.append(opus) } }
        func close() { lock.withLock { _closed = true } }
    }
    private final class Ears { var all: [Ear] = [] }

    private func hearing(_ c: FakeEngineClient) async -> (ScreenWatchModel, FakeScreenWatch, Ears) {
        let (m, w) = await live(c)
        let ears = Ears()
        m.makeSpeaker = { let e = Ear($0); ears.all.append(e); return e }
        await until("what it offers") { m.canHear && m.canShareClipboard }
        return (m, w, ears)
    }

    func testTheComputerIsHeardOnlyWhileThePersonWantsIt() async {
        let (m, w, ears) = await hearing(fake())
        XCTAssertFalse(m.hears, "off at every opening")
        w.play(Data([1]))
        try? await Task.sleep(for: .milliseconds(100))
        XCTAssertTrue(ears.all.isEmpty, "the phone's sound isn't touched before the press")
        XCTAssertEqual(w.sound, [])
        m.setSound(true)
        XCTAssertEqual(w.sound, [true])
        w.play(Data([2]))
        await until("a packet") { ears.all.first?.packets == [Data([2])] }
        m.setSound(false)
        XCTAssertFalse(m.hears)
        XCTAssertEqual(w.sound, [true, false])
        XCTAssertTrue(ears.all[0].closed)
        m.setSound(true)
        m.stop()
        XCTAssertFalse(m.hears)
        XCTAssertTrue(ears.all[1].closed, "leaving gives the phone's sound back")
    }

    func testACallHoldsTheSoundAndHeadphonesTakenOffEndIt() async {
        let (m, w, ears) = await hearing(fake())
        m.setSound(true)
        ears.all[0].changed(.held)
        await until("held") { w.sound == [true, false] }
        XCTAssertTrue(m.hears, "it comes back after the call")
        ears.all[0].changed(.back)
        await until("back") { w.sound == [true, false, true] }
        ears.all[0].changed(.gone)
        await until("over") { !m.hears }
        XCTAssertEqual(w.sound, [true, false, true, false])
        XCTAssertNil(m.said)
        // A word about a sound that is over changes nothing in the next one.
        m.setSound(true)
        ears.all[0].changed(.gone)
        try? await Task.sleep(for: .milliseconds(100))
        XCTAssertTrue(m.hears)
        ears.all[1].changed(.refused)
        await until("refused") { !m.hears }
        XCTAssertEqual(m.said, ScreenWatchModel.noSoundWords)
        m.stop()
    }

    func testBackgroundReleasesHeldInputAndSessionUpdatesCannotRestartSound() async {
        let (m, w, ears) = await hearing(fake())
        defer { m.stop() }
        m.setSound(true)
        m.handle(.press(.began, at: CGPoint(x: 10, y: 10), delta: .zero), in: surface)
        XCTAssertTrue(m.hardwareKey(down: true, hid: 0xE1, modifiers: [.shift]))
        m.rest()
        XCTAssertEqual(Array(w.inputs.suffix(2)), [.up(.left, x: 40, y: 40, clicks: 1), .keyUp(code: 56, flags: [.shift])])
        w.say(.session(ScreenSession(sound: true, clip: false)))
        await until("the session update") { m.session?.clip == false }
        XCTAssertFalse(m.hears)
        XCTAssertEqual(ears.all.count, 1)
        XCTAssertEqual(w.sound, [true, false])
        m.resume()
        XCTAssertTrue(m.hears)
        XCTAssertEqual(w.sound, [true, false, true])
    }

    func testTheSoundRestsWithTheAppAndGoesWhereTheComputerCannotSendIt() async {
        let (m, w, ears) = await hearing(fake())
        m.rest()
        m.resume()
        XCTAssertEqual(w.sound, [], "it was off, and stays off")
        m.setSound(true)
        m.rest()
        XCTAssertFalse(m.hears)
        m.resume()
        XCTAssertTrue(m.hears)
        XCTAssertEqual(w.sound, [true, false, true])
        XCTAssertEqual(ears.all.count, 2)
        w.say(.session(ScreenSession(sound: false, clip: true)))
        await until("not offered") { !m.canHear && !m.hears }
        w.say(.session(ScreenSession(sound: true, clip: true)))
        await until("offered again") { m.hears }
        m.stop()
    }

    func testOneAppIsHeardAloneAndNeverEverythingInItsPlace() async {
        let (m, w, ears) = await hearing(fake())
        defer { m.stop() }
        let music = SoundingApp(id: "com.example.music", name: "Music")
        XCTAssertTrue(m.canChooseSound)
        XCTAssertEqual(m.soundSource, .all)
        m.choose(.app(music))
        XCTAssertTrue(m.hears, "choosing it is the press")
        XCTAssertEqual([w.heard, [m.soundWords]], [["com.example.music"], ["Music"]])
        ears.all[0].changed(.held)
        await until("held") { w.sound == [false] }
        ears.all[0].changed(.back)
        await until("back") { w.heard == ["com.example.music", "com.example.music"] }
        m.rest(); m.resume()
        XCTAssertEqual(w.heard.count, 3, "the app away and back: the same one")
        // It ends there: it is silent, it is said, and it stays in the list.
        w.say(.session(ScreenSession(sound: true, clip: true, soundFrom: ScreenSoundOffer(apps: [], gone: true))))
        await until("gone") { m.soundGone }
        XCTAssertEqual(m.soundWords, "Music isn't open")
        XCTAssertEqual(m.soundApps, [music])
        m.choose(.front)
        XCTAssertFalse(m.soundGone)
        XCTAssertEqual([w.heard.last, m.soundWords], ["front", "App in front"])
        XCTAssertEqual(m.soundApps, [])
        // A computer that stops offering it (an older MOSS there now) sends nothing, and the choice comes back with the offer.
        w.say(.session(ScreenSession(sound: true, clip: true)))
        await until("not offered") { !m.hears }
        m.setSound(true)
        XCTAssertFalse(m.hears)
        w.say(.session(ScreenSession(sound: true, clip: true, soundFrom: ScreenSoundOffer(apps: [music]))))
        await until("offered again") { m.hears }
        XCTAssertEqual(w.heard.last, "front")
        XCTAssertFalse(w.sound.contains(true), "everything was never asked for")
        m.choose(nil)
        XCTAssertFalse(m.hears)
        m.choose(.all)
        XCTAssertEqual(w.sound.last, true)
        XCTAssertEqual(m.soundWords, "On")
    }

    func testAComputerThatSendsOnlyEverythingOffersNoChoice() async {
        let (m, w, _) = await hearing(fake())
        defer { m.stop() }
        w.say(.session(ScreenSession(sound: true, clip: true)))
        await until("an older one") { m.canHear && !m.canChooseSound }
        m.choose(.front)
        XCTAssertFalse(m.hears)
        m.setSound(true)
        XCTAssertEqual([w.sound.map(String.init), w.heard], [["true"], []])
    }

    func testSoundIsLaidOneAfterTheOtherAndLateSoundIsLeftOut() {
        var h = SoundPlayhead()
        XCTAssertEqual(h.place(now: 1, seconds: 0.02) ?? 0, 1.08, accuracy: 0.0001)
        XCTAssertEqual(h.place(now: 1.01, seconds: 0.02) ?? 0, 1.10, accuracy: 0.0001)
        // A gap: a little is kept in hand again.
        XCTAssertEqual(h.place(now: 5, seconds: 0.02) ?? 0, 5.08, accuracy: 0.0001)
        var placed = 0
        for _ in 0..<50 where h.place(now: 5, seconds: 0.02) != nil { placed += 1 }
        XCTAssertEqual(placed, 13, "a third of a second ahead, no more")
        XCTAssertNotNil(h.place(now: 5.2, seconds: 0.02))
    }

    func testThePhonesOwnDecoderReadsWhatAComputerSends() throws {
        // A tone, encoded as the computers do it: 48 kHz, stereo, packets of 20 ms.
        var d = AudioStreamBasicDescription(mSampleRate: 48_000, mFormatID: kAudioFormatOpus, mFormatFlags: 0, mBytesPerPacket: 0, mFramesPerPacket: 960, mBytesPerFrame: 0, mChannelsPerFrame: 2, mBitsPerChannel: 0, mReserved: 0)
        let opus = try XCTUnwrap(AVAudioFormat(streamDescription: &d))
        let pcm = try XCTUnwrap(AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 48_000, channels: 2, interleaved: false))
        let encoder = try XCTUnwrap(AVAudioConverter(from: pcm, to: opus))
        let tone = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: pcm, frameCapacity: 960 * 25))
        tone.frameLength = tone.frameCapacity
        for c in 0..<2 { for i in 0..<Int(tone.frameLength) { tone.floatChannelData![c][i] = 0.5 * sin(Float(i) * 2 * .pi * 440 / 48_000) } }
        let out = AVAudioCompressedBuffer(format: opus, packetCapacity: 30, maximumPacketSize: max(1500, encoder.maximumOutputPacketSize))
        var given = false
        var error: NSError?
        encoder.convert(to: out, error: &error) { _, said in
            if given { said.pointee = .endOfStream; return nil }
            given = true; said.pointee = .haveData
            return tone
        }
        XCTAssertNil(error)
        XCTAssertGreaterThan(out.packetCount, 10)
        let reader = try XCTUnwrap(OpusReader())
        var frames = 0, loudest: Float = 0
        for i in 0..<Int(out.packetCount) {
            let at = out.packetDescriptions![i]
            guard let b = reader.read(Data(bytes: out.data + Int(at.mStartOffset), count: Int(at.mDataByteSize))) else { continue }
            frames += Int(b.frameLength)
            for f in 0..<Int(b.frameLength) { loudest = max(loudest, abs(b.floatChannelData![0][f])) }
        }
        XCTAssertGreaterThan(frames, 960 * 10)
        XCTAssertGreaterThan(loudest, 0.3)
        XCTAssertLessThan(loudest, 0.8)
        XCTAssertNil(reader.read(Data()))
    }

    // MARK: Copy and paste

    func testCopyPressesTheComputersKeysAndWhatComesGoesOnThePhonesClipboard() async {
        let c = fake()
        let (m, w) = await live(c)
        var put: [ScreenClip] = []
        m.putOnClipboard = { put.append($0) }
        XCTAssertTrue(m.canControl)
        await until("what it offers") { m.canShareClipboard }
        XCTAssertEqual(w.takesCopies, 1)
        XCTAssertEqual(put, [])
        m.toggle(.option)
        m.copy()
        XCTAssertEqual(w.inputs, [.keyDown(code: 8, flags: [.command]), .keyUp(code: 8, flags: [.command])], "its own modifier, whatever is held for the next key")
        XCTAssertEqual(m.heldForNext, [.option])
        w.say(.copied(.text("from there")))
        await until("copied") { m.said == ScreenWatchModel.copiedWords }
        XCTAssertEqual(put, [.text("from there")])
        m.copyWait = .milliseconds(50)
        m.copy()
        await until("nothing came") { m.said == ScreenWatchModel.nothingCopiedWords }
        // The computer says itself why nothing comes: that is the answer.
        m.copyWait = .milliseconds(300)
        m.copy()
        w.say(.notice("Files aren't copied between the two screens.", brief: true))
        await until("the computer's words") { m.said == "Files aren't copied between the two screens." }
        try? await Task.sleep(for: .milliseconds(500))
        XCTAssertEqual(m.said, "Files aren't copied between the two screens.")
        XCTAssertNil(m.computerNotice, "about this moment, not about the watch")
        m.stop()
    }

    func testAPasteGoesBeforeItsKeysAndARefusedOneSendsNone() async {
        let c = fake()
        let (m, w) = await live(c)
        m.paste(.text("too early"))
        await until("what it offers") { m.canShareClipboard }
        let before = w.inputs.count
        w.refusePastes("Pictures aren't pasted while the connection goes through a relay.")
        m.paste(.picture(Data([1])))
        XCTAssertEqual(m.said, "Pictures aren't pasted while the connection goes through a relay.")
        XCTAssertEqual(w.inputs.count, before)
        w.refusePastes(nil)
        m.paste(.text("from here"))
        XCTAssertEqual(w.pasted.last, .text("from here"))
        XCTAssertEqual(Array(w.inputs.suffix(2)), [.keyDown(code: 9, flags: [.command]), .keyUp(code: 9, flags: [.command])])
        m.paste(nil)
        XCTAssertEqual(m.said, ScreenWatchModel.nothingToPasteWords)
        m.stop()
    }

    func testAWindowsOrLinuxComputerGetsItsOwnCopyAndPasteKeys() async {
        var linux = main
        linux.os = .linux
        let c = fake()
        let m = ScreenWatchModel(display: linux, client: c)
        m.start()
        await until("what it offers") { m.canShareClipboard }
        let w = (await c.screenWatches)[0]
        m.copy()
        m.paste(.text("x"))
        XCTAssertEqual(w.inputs, [.keyDown(code: 114, flags: [.control]), .keyUp(code: 114, flags: [.control]), .keyDown(code: 9, flags: [.control]), .keyUp(code: 9, flags: [.control])])
        m.stop()
    }

    func testAComputerThatOffersNeitherShowsNoButtonForThem() async {
        let c = fake()
        let (m, w) = await live(c)
        await until("the first word") { m.session != nil }
        w.say(.session(ScreenSession(locked: true)))
        await until("the later word") { m.session?.clip == false }
        XCTAssertFalse(m.canHear); XCTAssertFalse(m.canShareClipboard)
        XCTAssertEqual(m.session?.words, "Locked. Type its password as you would there.")
        m.copy(); m.setSound(true)
        XCTAssertTrue(w.inputs.isEmpty); XCTAssertEqual(w.sound, [])
        XCTAssertEqual(ScreenSession(locked: true, otherUser: true).words, "Another user is on that screen.")
        XCTAssertNil(ScreenSession(sound: true).words)
        m.stop()
    }

    func testWhatAPasteBringsIsTextBeforePicturesAndAPhotoBecomesPNG() async {
        let format = UIGraphicsImageRendererFormat(); format.scale = 1
        let photo = UIGraphicsImageRenderer(size: CGSize(width: 3000, height: 1500), format: format).jpegData(withCompressionQuality: 0.5) { UIColor.gray.setFill(); $0.fill(CGRect(x: 0, y: 0, width: 3000, height: 1500)) }
        let jpeg = NSItemProvider(item: photo as NSData, typeIdentifier: "public.jpeg")
        let png = NSItemProvider(item: FakeScreenSamples.arrowPNG as NSData, typeIdentifier: "public.png")
        let words = NSItemProvider(object: "words" as NSString)
        let both = await ScreenClipboard.clip(from: [png, words])
        XCTAssertEqual(both, .text("words"))
        let asIs = await ScreenClipboard.clip(from: [png])
        XCTAssertEqual(asIs, .picture(FakeScreenSamples.arrowPNG), "a PNG goes as it is")
        guard case .picture(let made)? = await ScreenClipboard.clip(from: [jpeg]) else { return XCTFail("no picture") }
        XCTAssertEqual(Array(made.prefix(4)), [0x89, 0x50, 0x4E, 0x47])
        XCTAssertEqual(UIImage(data: made)?.size, CGSize(width: 2048, height: 1024))
        let link = await ScreenClipboard.clip(from: [NSItemProvider(object: URL(string: "https://example.com/a")! as NSURL)])
        XCTAssertEqual(link, .text("https://example.com/a"))
        let nothing = await ScreenClipboard.clip(from: [])
        XCTAssertNil(nothing)
    }

    // MARK: How it runs

    func testTheDelayIsFromAPressToTheFirstPictureTakenAfterIt() {
        var t = ScreenMeter(now: 0)
        XCTAssertEqual(t.pressed(now: 1), 1)
        XCTAssertNil(t.pressed(now: 1.1), "one at a time")
        t.drew(timestamp: 500, tookSeconds: 0.004, now: 1.02)
        t.answered(id: 9, at: 0)
        t.answered(id: 1, at: 1_000)
        t.drew(timestamp: 900, tookSeconds: 0.004, now: 1.04)
        t.drew(timestamp: 1_000, tookSeconds: 0.004, now: 1.05)
        let (n, report) = t.count(now: 2, size: CGSize(width: 1920, height: 1080), session: ScreenSession(path: .direct), relayed: false)
        XCTAssertEqual(n.delayMs ?? 0, 50, accuracy: 0.001)
        XCTAssertEqual(n.decodeMs ?? 0, 4, accuracy: 0.001)
        XCTAssertEqual(n.fps, 1.5)
        XCTAssertFalse(report)
        // An answer that never came: after two seconds the next press measures.
        XCTAssertNotNil(t.pressed(now: 3))
        XCTAssertFalse(t.count(now: 4, size: .zero, session: nil, relayed: false).report)
        XCTAssertNil(t.pressed(now: 4.5))
        _ = t.count(now: 5.5, size: .zero, session: nil, relayed: false)
        XCTAssertNotNil(t.pressed(now: 6))
        XCTAssertFalse(t.count(now: 7, size: .zero, session: nil, relayed: false).report)
        XCTAssertTrue(t.count(now: 8, size: .zero, session: nil, relayed: false).report, "the fifth second")
        XCTAssertEqual((0..<60).filter { t.count(now: 9 + Double($0), size: .zero, session: nil, relayed: false).report }.count, 2)
    }

    func testTheFiguresAreSaidInAFewWords() {
        func n(_ fps: Double, _ delay: Double? = nil, _ path: ScreenPath? = nil, _ limit: ScreenLimit? = nil) -> ScreenNumbers { ScreenNumbers(fps: fps, width: 1, height: 1, delayMs: delay, path: path, limit: limit) }
        XCTAssertEqual(n(30.6, 45.2, .direct).line, "31 pictures a second · 45 ms · Direct")
        XCTAssertEqual(n(1, nil, .lan).line, "1 picture a second · Same network")
        XCTAssertEqual(n(2.54, 200, .relay, .relay).line, "2.5 pictures a second · 200 ms · Through a relay")
        XCTAssertEqual(n(0, nil, .direct, .quiet).line, "Screen is still · Direct")
        XCTAssertNil(n(0, nil, .direct, .quiet).why)
        XCTAssertEqual(n(12, nil, .direct, .link).why, "The connection is slow")
        XCTAssertNil(n(30).why)
    }

    func testAPressIsMarkedAndTheLastFiguresGoToTheLogs() async {
        let c = fake()
        let (m, w) = await live(c)
        await until("what it offers") { m.session != nil }
        m.press(.escape)
        XCTAssertEqual(w.marks, [1])
        m.handle(.hover(CGPoint(x: 10, y: 10)), in: surface)
        XCTAssertEqual(w.marks, [1], "a move is no press")
        m.count()
        XCTAssertEqual(m.numbers?.path, .direct)
        XCTAssertEqual(m.numbers?.width, 1440)
        m.stop()
        XCTAssertEqual(w.reports.count, 1)
        XCTAssertNil(m.numbers)
    }

    func testWhatCannotBeDoneWhileNoOneIsThereComesWithTheDisplays() async {
        let m = ScreenDisplaysModel(client: fake())
        await m.load()
        XCTAssertEqual(m.away, FakeScreenSamples.away)
    }

    // MARK: The cursor

    func testASharpPointerIsAsLargeAsAPlainOne() async {
        let c = fake()
        let (m, w) = await live(c)
        w.say(.shape(id: "sharp", png: FakeScreenSamples.arrowPNG, hotspot: CGPoint(x: 1, y: 2), scale: 2))
        w.say(.cursor(x: 100, y: 40, shapeId: "sharp"))
        await until("the sharp shape") { m.cursorShape?.scale == 2 }
        XCTAssertEqual(m.cursorShape?.size, CGSize(width: 6, height: 9))
        m.stop()
    }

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
        // With direct touch what lies under the fingers scrolls: the pointer goes there as they begin, once.
        var d = ScreenPointer(display: CGSize(width: 1440, height: 900))
        d.direct = true
        let fingers = CGPoint(x: 90, y: 100)
        XCTAssertEqual(d.handle(.scroll(at: fingers, delta: CGVector(dx: 0, dy: 10)), surface: surface, now: 30), [.move(x: 360, y: 400), .wheel(dx: 0, dy: 40)])
        XCTAssertEqual(d.handle(.scroll(at: CGPoint(x: 90, y: 110), delta: CGVector(dx: 0, dy: 10)), surface: surface, now: 30.1), [.wheel(dx: 0, dy: 40)])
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
        // A phone whose shape keeps both sides free: the strip is what is free at the right anyway, whichever way it lies and whatever the screen's shape.
        for phone in [CGSize(width: 874, height: 402), CGSize(width: 956, height: 440)] {
            for display in [mac, hd, wide] {
                let s = ScreenSide(page: phone, left: 62, right: 62, display: display)
                XCTAssertEqual([s.left, s.right], [62, 62]); XCTAssertTrue(s.beside)
            }
        }
        // One with a plain edge: beside a Mac's screen, over the edge of one that fills the phone.
        let beside = ScreenSide(page: CGSize(width: 740, height: 360), left: 0, right: 0, display: mac)
        XCTAssertEqual([beside.left, beside.right], [0, 60]); XCTAssertTrue(beside.beside)
        let small = CGSize(width: 667, height: 375)
        let over = ScreenSide(page: small, left: 0, right: 0, display: hd)
        XCTAssertEqual([over.left, over.right], [0, 0]); XCTAssertFalse(over.beside)
        XCTAssertTrue(ScreenSide(page: small, left: 0, right: 0, display: mac).beside)
        // The free edge at the left alone: the buttons stay at the right.
        XCTAssertEqual(ScreenSide(page: CGSize(width: 874, height: 402), left: 62, right: 0, display: mac).right, 60)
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

extension ScreenWatchTests {
    func testFanUsesTheWholeHeightOnceTheNavigationBarIsGone() {
        var fan = ScreenFanPull()
        let actions = ScreenFanAct.allCases
        fan.move(from: CGPoint(x: 6, y: 150), to: CGPoint(x: 90, y: 150), height: 300, acts: actions)
        fan.move(from: CGPoint(x: 6, y: 201), to: CGPoint(x: 34, y: 65), height: 402, acts: actions)
        XCTAssertEqual(fan.middle, 201)
        XCTAssertEqual(fan.aim, .search)
        XCTAssertEqual(fan.out, 1)
    }

    func testFanStaysOutOnTheWayBackToEitherEndAtEveryHeight() {
        let actions = ScreenFanAct.allCases
        for y in [CGFloat(0), 400, 800] {
            for (dy, end) in [(CGFloat(-136), ScreenFanAct.search), (136, .screenshot)] {
                var fan = ScreenFanPull()
                let start = CGPoint(x: 4, y: y)
                fan.move(from: start, to: CGPoint(x: 84, y: y), height: 800, acts: actions)
                guard let center = fan.middle else { return XCTFail("closed") }
                XCTAssertTrue((165...635).contains(center))
                fan.move(from: start, to: CGPoint(x: 12, y: center + dy), height: 800, acts: actions)
                XCTAssertEqual(fan.out, 1)
                XCTAssertEqual(fan.release(), end)
                XCTAssertNil(fan.middle)
            }
        }
        var fan = ScreenFanPull()
        fan.move(from: .zero, to: CGPoint(x: 40, y: 1), height: 390, acts: actions)
        XCTAssertNil(fan.release())
        XCTAssertTrue(fan.stays)
        XCTAssertEqual(fan.out, 1)
    }

    // MARK: The left edge

    /// Upright, as the page lays it: the picture stands 12 points from the edge, and the menu's handle under it.
    private var upright: ScreenEdge {
        let picture = CGRect(x: 12, y: 8, width: 378, height: 236)
        return ScreenEdge(size: CGSize(width: 402, height: 758), room: picture, picture: picture)
    }

    private final class Finger: UITouch {
        var at = CGPoint.zero
        override func location(in view: UIView?) -> CGPoint { at }
    }
    private final class Tap: UITapGestureRecognizer {
        var at = CGPoint.zero, on: UIView?
        override var view: UIView? { on }
        override var state: UIGestureRecognizer.State { get { .ended } set {} }
        override func location(in view: UIView?) -> CGPoint { at }
    }
    private final class Hold: UILongPressGestureRecognizer {
        var at = CGPoint.zero, on: UIView?, now = UIGestureRecognizer.State.began
        override var view: UIView? { on }
        override var state: UIGestureRecognizer.State { get { now } set {} }
        override func location(in view: UIView?) -> CGPoint { at }
    }
    private final class Pan: UIPanGestureRecognizer {
        var at = CGPoint.zero, on: UIView?, now = UIGestureRecognizer.State.began
        override var view: UIView? { on }
        override var state: UIGestureRecognizer.State { get { now } set {} }
        override func location(in view: UIView?) -> CGPoint { at }
        override func translation(in view: UIView?) -> CGPoint { .zero }
        override func setTranslation(_ translation: CGPoint, in view: UIView?) {}
    }

    /// The picture's touch surface at the Apple menu's place, 4 points in: a tap, two fingers' tap, a hold and a drag down are the computer's, where the
    /// finger was put down. A pull to the right is the menu's, to its end, and the computer gets nothing of it.
    func testOverThePictureOnlyAPullToTheRightIsTheMenus() {
        let v = UIView(frame: CGRect(origin: .zero, size: upright.room.size))
        let c = ScreenTouchSurface.Coordinator()
        var sent: [ScreenGesture] = [], menu: [ScreenEdge.Touch] = []
        c.parent = ScreenTouchSurface(active: true, zooms: true, onGesture: { g, _ in sent.append(g) }, onPinch: { _, _, _ in }, edge: upright, onEdge: { menu.append($0) })
        let corner = CGPoint(x: 4, y: 4)
        let tap = Tap(); tap.on = v; tap.at = corner
        c.tapped(tap)
        c.twoTapped(tap)
        let hold = Hold(); hold.on = v; hold.at = corner
        c.held(hold); hold.now = .ended; c.held(hold)
        XCTAssertEqual(sent, [.tap(corner), .twoFingerTap(corner), .press(.began, at: corner, delta: .zero), .press(.ended, at: corner, delta: .zero)])
        XCTAssertTrue(menu.isEmpty)

        func drag(_ points: [CGPoint]) {
            sent = []; menu = []
            let pan = Pan(), finger = Finger()
            pan.on = v; finger.at = points[0]
            XCTAssertTrue(c.gestureRecognizer(pan, shouldReceive: finger))
            for p in points.dropFirst() { pan.at = p; c.panned(pan); pan.now = .changed }
            pan.now = .ended; c.panned(pan)
        }
        // Down, and with a slant: a sidebar scrolls, a selection grows.
        for way in [CGVector(dx: 0, dy: 11), CGVector(dx: 7, dy: 9), CGVector(dx: 0, dy: -11), CGVector(dx: -4, dy: 10)] {
            let start = CGPoint(x: 4, y: 100), known = CGPoint(x: start.x + way.dx, y: start.y + way.dy)
            drag([start, known, CGPoint(x: 90, y: known.y)])
            XCTAssertTrue(menu.isEmpty, "\(way)")
            XCTAssertEqual(sent.first, .pan(.began, at: start, delta: .zero), "the press is where the finger went down")
            XCTAssertEqual(sent.last, .pan(.ended, at: CGPoint(x: 90, y: known.y), delta: .zero))
        }
        drag([CGPoint(x: 4, y: 100), CGPoint(x: 15, y: 102), CGPoint(x: 60, y: 20)])
        XCTAssertTrue(sent.isEmpty, "\(sent)")
        // In the menu's own points: the picture begins 12 and 8 from the page's corner.
        let start = CGPoint(x: 16, y: 108), last = CGPoint(x: 72, y: 28)
        XCTAssertEqual(menu, [.pull(.began, from: start, to: CGPoint(x: 27, y: 110)), .pull(.changed, from: start, to: last), .pull(.ended, from: start, to: last)])
        // Further in than the edge a drag to the right is a drag.
        drag([CGPoint(x: 20, y: 100), CGPoint(x: 31, y: 100)])
        XCTAssertTrue(menu.isEmpty)
        XCTAssertEqual(sent.first, .pan(.began, at: CGPoint(x: 20, y: 100), delta: .zero))
    }

    func testTheHandleTakesATapWhereItIsAndMoreOnlyBesideThePicture() {
        let h = upright.handle
        XCTAssertGreaterThan(h.y, upright.room.maxY)
        XCTAssertTrue(upright.opens(h))
        XCTAssertTrue(upright.opens(CGPoint(x: 40, y: h.y + 40)), "a finger's room around it")
        XCTAssertFalse(upright.opens(CGPoint(x: 13, y: 12)), "the Apple menu")
        XCTAssertFalse(upright.opens(CGPoint(x: 13, y: h.y - 60)), "the edge away from the handle")
        // A tablet on its side: the picture fills the page's width, and the handle lies over it.
        let whole = CGRect(x: 0, y: 44, width: 1194, height: 746)
        let tablet = ScreenEdge(size: CGSize(width: 1194, height: 834), room: CGRect(x: 0, y: 0, width: 1194, height: 834), picture: whole)
        XCTAssertTrue(tablet.opens(tablet.handle))
        XCTAssertFalse(tablet.opens(CGPoint(x: 20, y: tablet.handle.y)))
        XCTAssertFalse(tablet.opens(CGPoint(x: 6, y: tablet.handle.y + 30)))
        XCTAssertTrue(tablet.free(beyond: 0).isEmpty, "nothing of the menu lies over the picture")
        // A phone on its side: the handle stands in the black beside the picture.
        let side = ScreenEdge(size: CGSize(width: 750, height: 402), room: CGRect(x: 0, y: 0, width: 750, height: 402), picture: CGRect(x: 53, y: 0, width: 643, height: 402))
        XCTAssertTrue(side.opens(CGPoint(x: 40, y: side.handle.y)))
        XCTAssertEqual(side.free(beyond: 62).map(\.maxX).max(), 0, "beside the camera, up to the room")
    }

    func testBesideThePictureTheEdgeIsTheMenusAndTheKeysKeepTheirs() {
        var edge = upright
        edge.keys = CGRect(x: 12, y: 700, width: 378, height: 50)
        let free = edge.free(beyond: 0)
        func has(_ x: CGFloat, _ y: CGFloat) -> Bool { free.contains { $0.contains(CGPoint(x: x, y: y)) } }
        XCTAssertTrue(has(4, 100)); XCTAssertFalse(has(13, 100), "the picture's")
        XCTAssertTrue(has(20, 400)); XCTAssertTrue(has(40, edge.handle.y)); XCTAssertFalse(has(40, 400))
        XCTAssertFalse(has(20, 720), "Escape")
    }

    func testFanUsesTheWatchedSystemsShortcutsAndCurrentFrame() async {
        for os in [ComputerOs.macos, .windows, .linux] {
            let client = fake()
            var display = main
            display.os = os
            let model = ScreenWatchModel(display: display, client: client)
            XCTAssertTrue(model.fanActions.isEmpty)
            model.start()
            await until("the picture and clipboard") { model.seen && model.canShareClipboard }
            let watch = (await client.screenWatches)[0]
            XCTAssertEqual(model.fanActions, ScreenFanAct.allCases)
            XCTAssertNotNil(model.screenshot())
            model.toggle(.shift)
            for action in [ScreenFanAct.search, .windows, .undo] { model.shortcut(action) }
            let keys: [(UInt16, [ScreenModifier])]
            switch os {
            case .macos: keys = [(49, [.command]), (126, [.control]), (6, [.command])]
            case .windows: keys = [(1, [.command]), (48, [.command]), (6, [.control])]
            case .linux: keys = [(55, []), (55, []), (6, [.control])]
            }
            XCTAssertEqual(watch.inputs, keys.flatMap { [ScreenInput.keyDown(code: $0.0, flags: $0.1), .keyUp(code: $0.0, flags: $0.1)] })
            XCTAssertTrue(model.heldForNext.contains(.shift))
            watch.say(.session(ScreenSession()))
            await until("without clipboard") { model.session?.clip == false }
            XCTAssertEqual(model.fanActions, [.search, .windows, .keyboard, .undo, .screenshot])
            watch.say(.session(ScreenSession(locked: true)))
            await until("locked") { model.session?.locked == true }
            XCTAssertEqual(model.fanActions, [.keyboard])
            model.stop()
        }
    }
}
