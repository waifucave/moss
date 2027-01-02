import CoreMedia
import CoreVideo
import SwiftUI
import UIKit
import VideoToolbox
import XCTest
@testable import MossPhoneKit

/// Watching a tab: the Browser button, the live view's model on the fake client, and the decoder.
@MainActor
final class TabWatchTests: XCTestCase {
    func fake(_ s: FakeEngineClient.Scenario = .browserTab) -> FakeEngineClient { FakeEngineClient(scenario: s) }

    /// Polls until the condition holds (or fails after ten seconds).
    func until(_ what: String, _ condition: @MainActor () async -> Bool) async {
        for _ in 0..<200 {
            if await condition() { return }
            try? await Task.sleep(for: .milliseconds(50))
        }
        XCTFail("timed out waiting for \(what)")
    }

    // MARK: The Browser button

    func testOnlyTheBotThatHasATabOffersTheBrowser() async {
        let c = fake()
        let alpha = ConversationModel(source: .bot(SampleData.bots[0]), client: c)
        await alpha.refreshBrowser()
        XCTAssertEqual(alpha.browserTab?.id, "tab_alpha_1")
        XCTAssertNotNil(alpha.watchModel())
        // The bot's Screen page finds the same one by itself, and none for a bot that has none.
        let shown = await ConversationModel.browserTab(of: .bot(SampleData.bots[0]), client: c), none = await ConversationModel.browserTab(of: .bot(SampleData.bots[1]), client: c)
        XCTAssertEqual(shown?.tab.id, "tab_alpha_1")
        XCTAssertNil(none?.tab)

        let other = ConversationModel(source: .bot(SampleData.bots[1]), client: c)
        await other.refreshBrowser()
        XCTAssertNil(other.browserTab, "another bot has no tab")

        let coding = ConversationModel(source: .session(SampleData.sessions[0]), client: c)
        await coding.refreshBrowser()
        XCTAssertNil(coding.browserTab, "a session has none of its own here")

        let quiet = ConversationModel(source: .bot(SampleData.bots[0]), client: fake(.idle))
        await quiet.refreshBrowser()
        XCTAssertNil(quiet.browserTab, "nothing to watch, no button")
    }

    func testOnlyATurnStartingOrEndingLooksAtTheTabsAgain() async throws {
        let c = fake()
        let bot = SampleData.bots[0]
        let m = ConversationModel(source: .bot(bot), client: c)
        let before = await c.watchableCalls
        // A turn starts: one look. Many status lines while it runs: none. It ends: one.
        m.apply(.statusLine(subject: bot.mainSession, line: "Alpha is working"))
        for i in 0..<20 { m.apply(.statusLine(subject: bot.mainSession, line: "Step \(i)")) }
        try await Task.sleep(for: .milliseconds(300))
        let during = await c.watchableCalls
        XCTAssertEqual(during - before, 1)
        m.apply(.statusLine(subject: bot.mainSession, line: nil))
        try await Task.sleep(for: .milliseconds(300))
        let after = await c.watchableCalls
        XCTAssertEqual(after - before, 2)
        // A status line with no turn running, repeated, is not a start.
        m.apply(.statusLine(subject: bot.mainSession, line: nil))
        try await Task.sleep(for: .milliseconds(200))
        let still = await c.watchableCalls
        XCTAssertEqual(still, after)
    }

    func testAnEngineWithoutTheDoorShowsNoButton() async {
        let c = fake()
        await c.setOffersWatching(false)
        let m = ConversationModel(source: .bot(SampleData.bots[0]), client: c)
        await m.refreshBrowser()
        XCTAssertNil(m.browserTab)
    }

    // MARK: Watching: pictures, and no stream

    /// The page in front of the person, as it opens.
    private func watched(_ c: FakeEngineClient, tab: ViewableTab = SampleData.alphaTab) async -> TabWatchModel {
        let m = TabWatchModel(tab: tab, client: c)
        m.pace = .milliseconds(20)
        m.start()
        await until("the tab's picture") { m.state == .pictures }
        return m
    }

    func testOpeningTheViewShowsTheNewestPictureAndStartsNoStream() async {
        let c = fake()
        let m = await watched(c)
        XCTAssertTrue(m.seen)
        XCTAssertNotNil(m.picture)
        XCTAssertTrue(m.canTakeOver)
        // The one that is here isn't sent again.
        await until("asked again") { await c.pictureAsks.count > 3 }
        let asks = await c.pictureAsks, streams = await c.watches
        XCTAssertEqual(Array(asks.prefix(3)), [nil, 1, 1])
        XCTAssertTrue(streams.isEmpty, "nothing is streamed for a tab that is only watched")
        m.stop()
    }

    func testANewPictureOfTheAgentsArrivesInTheView() async {
        let c = fake()
        let m = await watched(c), first = m.picture
        await c.setTabPicture(SampleData.tabJPEG(shade: 0.4, label: "Next page"))
        await until("the new picture") { m.picture !== first }
        XCTAssertEqual(m.state, .pictures)
        // Left, nothing is asked for any more.
        m.stop()
        try? await Task.sleep(for: .milliseconds(100))
        let asks = await c.pictureAsks.count
        try? await Task.sleep(for: .milliseconds(150))
        let later = await c.pictureAsks.count, streams = await c.watches
        XCTAssertEqual(asks, later)
        XCTAssertTrue(streams.isEmpty)
    }

    func testATabWithNoPictureYetCanBeTakenOverAndShowsItsFirstWhenItComes() async {
        let c = fake()
        await c.setTabPicture(nil)
        let m = await watched(c)
        XCTAssertFalse(m.seen)
        XCTAssertTrue(m.canTakeOver)
        await c.setTabPicture(SampleData.tabJPEG(shade: 0.4))
        await until("its first picture") { m.seen }
        m.stop()
    }

    func testAPageWithNoPictureYetIsLoadingAndTheOneBeforeIsNotShownForIt() async {
        let c = fake()
        let m = await watched(c)
        await until("its picture") { m.seen }
        await c.setTabPicture(nil)
        await until("it is loading") { m.loading && !m.seen }
        XCTAssertEqual(m.state, .pictures)
        XCTAssertTrue(m.canTakeOver)
        await c.setTabPicture(SampleData.tabJPEG(shade: 0.4))
        await until("the new page") { m.seen && !m.loading }
        m.stop()
    }

    func testTheAppAwayFromTheFrontAsksForNothing() async {
        let c = fake()
        let m = await watched(c)
        m.rest()
        try? await Task.sleep(for: .milliseconds(100))
        let asks = await c.pictureAsks.count
        try? await Task.sleep(for: .milliseconds(150))
        let later = await c.pictureAsks.count
        XCTAssertEqual(asks, later)
        m.resume()
        await until("asked again") { await c.pictureAsks.count > later }
        m.stop()
    }

    func testAClosedTabEndsTheViewAndOneOutOfReachComesBackByItself() async {
        let c = fake()
        let m = await watched(c)
        await c.setTabProblem(FakeEngineClient.Failure("unreachable"))
        await until("the words") { m.state == .ended("The connection to your environment was lost.") }
        XCTAssertNotNil(m.picture, "what was seen stays")
        await c.setTabProblem(nil)
        await until("pictures again") { m.state == .pictures }
        await c.setTabProblem(TabGone())
        await until("the end") { m.state == .ended("The tab was closed.") }
        XCTAssertFalse(m.canTakeOver)
        m.stop()
    }

    func testAnOlderEnvironmentsTabIsStreamedAsBefore() async {
        let c = fake()
        await c.setOffersPictures(false)
        let m = TabWatchModel(tab: SampleData.alphaTab, client: c)
        m.start()
        await until("the stream") { m.state == .live && m.framesShown == 3 }
        XCTAssertTrue(m.canTakeOver)
        await m.takeOver()
        XCTAssertTrue(m.held)
        await m.giveBack()
        let w = await c.watches
        XCTAssertEqual(w.count, 1)
        XCTAssertEqual([w[0].takes, w[0].giveBacks], [1, 1])
        XCTAssertFalse(w[0].stopped, "it goes on showing the tab")
        XCTAssertTrue(m.canTakeOver)
        m.stop()
        XCTAssertTrue(w[0].stopped)
    }

    // MARK: The live view

    /// The tab taken over: its model, and its stream.
    private func taken(_ c: FakeEngineClient) async -> (TabWatchModel, FakeTabWatch) {
        let m = await watched(c)
        await m.takeOver()
        XCTAssertTrue(m.held)
        let w = await c.watches
        return (m, w.last ?? FakeTabWatch(pieces: []))
    }

    func testTheStreamsFramesAreShownAndEachIsAcknowledgedInOrder() async {
        let c = fake()
        let (m, w) = await taken(c)
        await until("three frames shown") { m.framesShown == 3 }
        XCTAssertEqual(m.state, .live)
        XCTAssertNotNil(m.picture)
        XCTAssertFalse(m.showsVideo)
        XCTAssertEqual(m.size, CGSize(width: 640, height: 400))
        await until("three acks") { w.acked.count == 3 }
        XCTAssertEqual(w.acked, [1_000, 2_000, 3_000])
        // While it is live, no single picture is asked for.
        let asks = await c.pictureAsks.count
        try? await Task.sleep(for: .milliseconds(120))
        let later = await c.pictureAsks.count, all = await c.watches
        XCTAssertEqual(asks, later)
        XCTAssertEqual(all.count, 1)
        m.stop()
        await until("leaving the screen stops the stream") { w.stopped }
    }

    func testAFrameThatDoesNotDecodeIsDroppedAndStillAcknowledged() async {
        let c = fake()
        await c.setTabScript([
            .config(codec: .jpeg, width: 640, height: 400, codecString: "jpeg"),
            .frame(key: true, timestamp: 10, data: Data([1, 2, 3])),
            .frame(key: true, timestamp: 20, data: SampleData.tabJPEG(shade: 0.9)),
        ])
        let (m, w) = await taken(c)
        await until("both acks") { w.acked.count == 2 }
        XCTAssertEqual(m.framesShown, 1)
        XCTAssertEqual(w.acked, [10, 20], "a dropped frame is answered too, or the environment stops sending")
        m.stop()
    }

    func testASlowRelayIsSaidAboveTheStillsAndTheStillsStillShow() async {
        let c = fake()
        await c.setRelayed(true)
        let (m, _) = await taken(c)
        await until("frames shown") { m.framesShown == 3 }
        XCTAssertTrue(m.relayed)
        XCTAssertEqual(TabWatchModel.relayWords, "Connected through a slow relay: video is not available")
        m.stop()
        // A computer that doesn't say reads as not relayed.
        let (plain, _) = await taken(fake())
        await until("frames shown") { plain.framesShown == 3 }
        XCTAssertFalse(plain.relayed)
        plain.stop()
    }

    // MARK: Taking over

    func testTakingOverStreamsAndHoldsTheTabAndGivingBackIsPicturesAgain() async {
        let c = fake()
        let (m, w) = await taken(c)
        XCTAssertEqual(m.state, .live)
        XCTAssertEqual(w.takes, 1)
        XCTAssertFalse(m.canTakeOver)
        XCTAssertEqual(TabWatchModel.holdingWords, "You're using this tab. The agent waits until you give it back.")
        await until("frames shown") { m.framesShown == 3 }
        let live = m.picture
        await m.giveBack()
        XCTAssertFalse(m.held)
        XCTAssertEqual(w.giveBacks, 1)
        XCTAssertTrue(w.stopped, "nothing is streamed any more")
        XCTAssertEqual(m.state, .pictures)
        XCTAssertNotNil(m.picture, "what was live stays until there is a picture")
        await until("a picture") { m.picture !== live }
        let asks = await c.pictureAsks
        XCTAssertTrue(asks.dropFirst().contains(nil), "the newest is asked for, whatever its number")
        // It can be taken again, with a stream of its own.
        XCTAssertTrue(m.canTakeOver)
        await m.takeOver()
        let all = await c.watches
        XCTAssertEqual(all.count, 2)
        XCTAssertTrue(m.held)
        m.stop()
    }

    func testALeftScreenWhileTheComputerAnswersTheTakeGivesTheTabBack() async throws {
        let c = fake()
        await c.setTakeGated(true)
        let m = await watched(c)
        let taking = Task { await m.takeOver() }
        await until("the stream") { await c.watches.count == 1 }
        let w = await c.watches[0]
        try await Task.sleep(for: .milliseconds(150))
        XCTAssertFalse(m.canTakeOver, "it is being taken")
        // The person leaves the screen while the computer is still answering.
        m.stop()
        w.releaseTake()
        await taking.value
        XCTAssertFalse(m.held, "a hold that arrived after the screen was left is not kept")
        await until("given back") { w.giveBacks >= 1 && !w.held && w.stopped }
        XCTAssertEqual(w.takes, 1)
    }

    func testARefusedTakeOverSaysSoHoldsNothingAndLeavesNoStream() async {
        let c = fake()
        await c.setTakeRefused(true)
        let m = await watched(c)
        await m.takeOver()
        XCTAssertFalse(m.held)
        XCTAssertEqual(m.state, .pictures)
        XCTAssertEqual(m.controlNote, "This tab can't be taken over right now.")
        m.handle(.tap(CGPoint(x: 10, y: 10)), in: CGSize(width: 100, height: 100))
        let w = await c.watches
        XCTAssertTrue(w[0].inputs.isEmpty)
        XCTAssertTrue(w[0].stopped)
        m.stop()
    }

    func testATapIsAPressAndARelease_ScaledToTheTabsOwnPixels() async {
        let c = fake()
        let m = await watched(c)
        // Nothing goes to the tab before it is held.
        m.handle(.tap(CGPoint(x: 160, y: 100)), in: CGSize(width: 320, height: 200))
        await m.takeOver()
        await until("frames shown") { m.framesShown == 3 }
        let w = await c.watches[0]
        // The tab is 640 x 400 (the stream's config); the picture is drawn 320 x 200 points: a point counts twice.
        m.handle(.tap(CGPoint(x: 160, y: 100)), in: CGSize(width: 320, height: 200))
        XCTAssertEqual(w.inputs, [.mouse(.down, x: 320, y: 200, clicks: 1), .mouse(.up, x: 320, y: 200, clicks: 1)])
        // A point outside the picture is kept inside the tab.
        m.handle(.tap(CGPoint(x: -5, y: 500)), in: CGSize(width: 320, height: 200))
        XCTAssertEqual(Array(w.inputs.suffix(2)), [.mouse(.down, x: 0, y: 400, clicks: 1), .mouse(.up, x: 0, y: 400, clicks: 1)])
        m.stop()
    }

    func testADragIsAPressMovesAndARelease_AndTwoFingersAreTheWheel() async {
        let c = fake()
        let (m, w) = await taken(c)
        await until("frames shown") { m.framesShown == 3 }
        let surface = CGSize(width: 320, height: 200)
        m.handle(.dragBegan(CGPoint(x: 10, y: 10)), in: surface)
        m.handle(.dragMoved(CGPoint(x: 20, y: 30)), in: surface)
        m.handle(.dragEnded(CGPoint(x: 30, y: 40)), in: surface)
        XCTAssertEqual(w.inputs, [
            .mouse(.move, x: 20, y: 20, clicks: nil), .mouse(.down, x: 20, y: 20, clicks: 1),
            .mouse(.move, x: 40, y: 60, clicks: nil),
            .mouse(.move, x: 60, y: 80, clicks: nil), .mouse(.up, x: 60, y: 80, clicks: 1),
        ])
        // The engine's sign (MOSS Code's view's): fingers dragged up by 10 points are dy -10, in the tab's pixels -20, and the
        // engine scrolls the page DOWN for a negative dy. Dragged down is positive and scrolls the page up.
        m.handle(.scroll(at: CGPoint(x: 160, y: 100), dx: 0, dy: -10), in: surface)
        XCTAssertEqual(w.inputs.last, .wheel(x: 320, y: 200, dx: 0, dy: -20))
        m.handle(.scroll(at: CGPoint(x: 160, y: 100), dx: 5, dy: 10), in: surface)
        XCTAssertEqual(w.inputs.last, .wheel(x: 320, y: 200, dx: 10, dy: 20))
        m.stop()
    }

    func testTypingSendsTextAndReturnAndBackspaceAsKeys() async {
        let c = fake()
        let m = await watched(c)
        // Not held: nothing is typed into the tab.
        m.type("hello")
        await m.takeOver()
        let w = await c.watches[0]
        m.type("héllo")
        m.type("\n")
        m.pressBackspace()
        XCTAssertEqual(w.inputs, [.ime("héllo"), .key(.down, key: "Enter"), .key(.up, key: "Enter"), .key(.down, key: "Backspace"), .key(.up, key: "Backspace")])
        m.stop()
    }

    func testTheComputersInputErrorSentenceIsShownBrieflyAndTheHoldStays() async throws {
        let c = fake()
        let (m, w) = await taken(c)
        XCTAssertNil(m.inputNote)
        w.failInput("The page isn't taking your input right now.")
        await until("the sentence") { m.inputNote == "The page isn't taking your input right now." }
        XCTAssertTrue(m.held, "the tab stays held: the person can try again or give it back")
        // The person's next input takes it away.
        m.type("a")
        XCTAssertNil(m.inputNote)
        // An unknown code still shows the computer's sentence.
        w.failInput("Try again in a moment.", code: "something_new")
        await until("the second sentence") { m.inputNote == "Try again in a moment." }
        XCTAssertEqual(TabWatchModel.inputNoteSeconds, 5)
        await m.giveBack()
        m.stop()
    }

    func testLeavingTheScreenGivesTheTabBackAndEndsTheStream() async {
        let c = fake()
        let (m, w) = await taken(c)
        XCTAssertTrue(w.held)
        m.stop()
        XCTAssertFalse(m.held)
        await until("given back and stopped") { w.giveBacks == 1 && w.stopped }
        XCTAssertFalse(w.held)
    }

    func testTheEndOfTheStreamEndsTheHold() async {
        let c = fake()
        let (m, w) = await taken(c)
        // It ended by itself, the tab is still there: pictures again, and why.
        w.end(.failed)
        await until("pictures again") { m.state == .pictures && !m.held }
        XCTAssertEqual(m.controlNote, "Your environment couldn't keep showing this tab.")
        await m.takeOver()
        XCTAssertNil(m.controlNote)
        let next = await c.watches[1]
        next.end(.closed)
        await until("ended") { m.state == .ended("The tab was closed.") }
        XCTAssertFalse(m.held, "the environment gives the tab back when the watch ends")
        m.stop()
    }

    func testVP8IsSaidPlainlyAndTheStreamIsLetGo() async {
        let c = fake()
        await c.setTabScript([.config(codec: .vp8, width: 1280, height: 800, codecString: "vp8"), .frame(key: true, timestamp: 1, data: Data([0]))])
        let m = await watched(c)
        await m.takeOver()
        await until("the words that say how to go on") { m.controlNote == "Update MOSS on \(m.tab.computer) to watch this here." }
        await until("nothing held") { !m.held && m.state == .pictures }
        let w = await c.watches
        XCTAssertTrue(w[0].stopped)
        XCTAssertEqual(m.framesShown, 0)
        m.stop()
    }

    func testAKeyframeTheDecoderCannotUseIsAnsweredAndAsksForAnother() async {
        let c = fake()
        await c.setTabScript([.config(codec: .h264, width: 64, height: 64, codecString: "avc1.42E01E"), .frame(key: true, timestamp: 7, data: Data([0, 0, 0, 1, 0x65, 1, 2]))])
        let (m, _) = await taken(c)
        await until("the request") { await c.watches.first?.keyframeRequests == 1 }
        let w = await c.watches
        await until("the ack") { w[0].acked == [7] }
        XCTAssertEqual(m.framesShown, 0)
        m.stop()
    }

    func testTheEndIsExplainedAndTheTabCanBeWatchedAgain() async {
        let c = fake()
        let m = await watched(c)
        await c.setTabProblem(TabGone())
        await until("the end") { m.state == .ended("The tab was closed.") }
        await c.setTabProblem(nil)
        m.retry()
        await until("pictures again") { m.state == .pictures && m.seen }
        m.stop()
    }

    func testATabTheComputerWillNotStreamIsSaidPlainly() async {
        let m = TabWatchModel(tab: ViewableTab(id: "tab_gone", computer: "Studio", owner: .bot("alpha"), title: "", url: ""), client: fake())
        m.start()
        await until("the failure") { if case .failed = m.state { return true } else { return false } }
        XCTAssertEqual(m.state, .failed("This tab can't be watched right now."))
    }

    // MARK: Annex B and the H.264 decoder

    func testAnnexBSplitsOnBothStartCodes() {
        let a: [UInt8] = [9, 9, 0, 0, 0, 1, 0x67, 1, 2, 0, 0, 1, 0x68, 3, 0, 0, 0, 1, 0x65, 4, 5, 6]
        let nals = AnnexB.nalUnits(Data(a))
        XCTAssertEqual(nals.map { [UInt8]($0) }, [[0x67, 1, 2], [0x68, 3], [0x65, 4, 5, 6]])
        XCTAssertEqual(nals.map(AnnexB.type), [7, 8, 5])
        XCTAssertEqual([UInt8](AnnexB.avcc(nals)), [0, 0, 0, 3, 0x67, 1, 2, 0, 0, 0, 2, 0x68, 3, 0, 0, 0, 4, 0x65, 4, 5, 6])
        XCTAssertEqual(AnnexB.nalUnits(Data([1, 2, 3])).count, 0, "no start code, no unit")
    }

    /// H.264 made here by VideoToolbox, as the computer's encoder makes it (Annex B, the SPS and PPS before each keyframe).
    static func encodeSamples(frames: Int, width: Int = 64, height: Int = 64, codec: ScreenCodec? = nil) throws -> [(data: Data, key: Bool, timestamp: Int64)] {
        var session: VTCompressionSession?
        let made = VTCompressionSessionCreate(allocator: nil, width: Int32(width), height: Int32(height), codecType: codec == .hevc ? kCMVideoCodecType_HEVC : kCMVideoCodecType_H264, encoderSpecification: nil, imageBufferAttributes: nil, compressedDataAllocator: nil, outputCallback: nil, refcon: nil, compressionSessionOut: &session)
        guard made == noErr, let session else { throw XCTSkip("no \(codec?.rawValue ?? "H.264") encoder on this machine (status \(made))") }
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_RealTime, value: kCFBooleanTrue)
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_AllowFrameReordering, value: kCFBooleanFalse)
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_ProfileLevel, value: codec == .hevc ? kVTProfileLevel_HEVC_Main_AutoLevel : codec == .high ? kVTProfileLevel_H264_High_AutoLevel : kVTProfileLevel_H264_Baseline_AutoLevel)
        final class Out: @unchecked Sendable { let lock = NSLock(); var items: [(Data, Bool, Int64)] = [] }
        let out = Out()
        for i in 0..<frames {
            var pixels: CVPixelBuffer?
            CVPixelBufferCreate(nil, width, height, kCVPixelFormatType_32BGRA, nil, &pixels)
            guard let pixels else { throw XCTSkip("no pixel buffer") }
            CVPixelBufferLockBaseAddress(pixels, [])
            memset(CVPixelBufferGetBaseAddress(pixels), Int32(40 + i * 60), CVPixelBufferGetDataSize(pixels))
            CVPixelBufferUnlockBaseAddress(pixels, [])
            let ts = Int64(i) * 33_333
            let status = VTCompressionSessionEncodeFrame(session, imageBuffer: pixels, presentationTimeStamp: CMTime(value: ts, timescale: 1_000_000), duration: .invalid, frameProperties: i == 0 ? [kVTEncodeFrameOptionKey_ForceKeyFrame: true] as CFDictionary : nil, infoFlagsOut: nil) { status, _, sample in
                guard status == noErr, let sample, let annexB = Self.annexB(sample, hevc: codec == .hevc) else { return }
                out.lock.withLock { out.items.append((annexB.data, annexB.key, ts)) }
            }
            if status != noErr { throw XCTSkip("the encoder refused a frame (status \(status))") }
        }
        VTCompressionSessionCompleteFrames(session, untilPresentationTimeStamp: .invalid)
        VTCompressionSessionInvalidate(session)
        return out.lock.withLock { out.items.map { (data: $0.0, key: $0.1, timestamp: $0.2) } }
    }

    nonisolated private static func annexB(_ sample: CMSampleBuffer, hevc: Bool) -> (data: Data, key: Bool)? {
        guard let block = CMSampleBufferGetDataBuffer(sample), let format = CMSampleBufferGetFormatDescription(sample) else { return nil }
        var length = 0
        var pointer: UnsafeMutablePointer<CChar>?
        guard CMBlockBufferGetDataPointer(block, atOffset: 0, lengthAtOffsetOut: nil, totalLengthOut: &length, dataPointerOut: &pointer) == kCMBlockBufferNoErr, let pointer else { return nil }
        let bytes = Data(bytes: pointer, count: length)
        let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[CFString: Any]]
        let key = !((attachments?.first?[kCMSampleAttachmentKey_NotSync] as? Bool) ?? false)
        let code = Data([0, 0, 0, 1])
        var out = Data()
        if key {
            for index in 0..<(hevc ? 3 : 2) {
                var p: UnsafePointer<UInt8>?
                var n = 0
                let got = hevc
                    ? CMVideoFormatDescriptionGetHEVCParameterSetAtIndex(format, parameterSetIndex: index, parameterSetPointerOut: &p, parameterSetSizeOut: &n, parameterSetCountOut: nil, nalUnitHeaderLengthOut: nil)
                    : CMVideoFormatDescriptionGetH264ParameterSetAtIndex(format, parameterSetIndex: index, parameterSetPointerOut: &p, parameterSetSizeOut: &n, parameterSetCountOut: nil, nalUnitHeaderLengthOut: nil)
                guard got == noErr, let p else { return nil }
                out.append(code); out.append(Data(bytes: p, count: n))
            }
        }
        var at = 0
        while at + 4 <= bytes.count {
            let n = bytes[at..<at + 4].reduce(0) { ($0 << 8) | Int($1) }
            guard at + 4 + n <= bytes.count else { return nil }
            out.append(code); out.append(bytes[at + 4..<at + 4 + n])
            at += 4 + n
        }
        return (out, key)
    }

    func testH264MadeHereIsDecodedAndAFrameBeforeAKeyframeIsDropped() async throws {
        let frames = try Self.encodeSamples(frames: 3)
        XCTAssertEqual(frames.count, 3)
        XCTAssertTrue(frames[0].key)
        XCTAssertFalse(frames[1].key)
        let decoder = StreamDecoder()
        // A delta frame with no keyframe before it is dropped.
        let early = await decoder.decode(annexB: frames[1].data, key: false, timestampUs: frames[1].timestamp)
        XCTAssertNil(early)
        XCTAssertTrue(decoder.needsKey)
        let first = await decoder.decode(annexB: frames[0].data, key: true, timestampUs: frames[0].timestamp)
        XCTAssertEqual(first.map { CVPixelBufferGetWidth($0) }, 64)
        XCTAssertEqual(first.map { CVPixelBufferGetHeight($0) }, 64)
        XCTAssertFalse(decoder.needsKey)
        let next = await decoder.decode(annexB: frames[1].data, key: false, timestampUs: frames[1].timestamp)
        XCTAssertNotNil(next)
        // A picture of the decoded frame can be put on the display layer's queue.
        if let image = next { XCTAssertNotNil(TabPictureSample.make(image, timestampUs: frames[1].timestamp)) }
    }

    func testHighAndHevcMadeHereAreDecoded() async throws {
        print("IW video: this phone names \(ScreenCodec.here.map(\.rawValue)), HEVC in hardware: \(VTIsHardwareDecodeSupported(kCMVideoCodecType_HEVC))")
        for codec in ScreenCodec.here {
            let frames = try Self.encodeSamples(frames: 3, codec: codec)
            let decoder = StreamDecoder()
            for (i, f) in frames.enumerated() {
                let picture = await decoder.decode(annexB: f.data, key: f.key, timestampUs: f.timestamp, hevc: codec == .hevc)
                XCTAssertEqual(picture.map { CVPixelBufferGetWidth($0) }, 64, "\(codec.rawValue), picture \(i)")
                XCTAssertFalse(decoder.cantDecode)
            }
            XCTAssertEqual(frames.count, 3)
        }
    }

    func testASessionTheSystemInvalidatedIsDroppedAndTheNextKeyframeBuildsANewOne() async throws {
        let frames = try Self.encodeSamples(frames: 3)
        let decoder = StreamDecoder()
        let first = await decoder.decode(annexB: frames[0].data, key: true, timestampUs: frames[0].timestamp)
        XCTAssertNotNil(first)
        // The system invalidates the session in the background: the next frame fails, and the decoder waits for a keyframe.
        decoder.invalidateSessionForTest()
        let lost = await decoder.decode(annexB: frames[1].data, key: false, timestampUs: frames[1].timestamp)
        XCTAssertNil(lost)
        XCTAssertTrue(decoder.needsKey)
        // The keyframe carries the same parameter sets as before, and still builds a new session: the video goes on.
        let again = await decoder.decode(annexB: frames[0].data, key: true, timestampUs: frames[0].timestamp + 1_000_000)
        XCTAssertNotNil(again)
        XCTAssertFalse(decoder.needsKey)
        // Coming back to the front drops the session the same way.
        decoder.reset()
        XCTAssertTrue(decoder.needsKey)
        let resumed = await decoder.decode(annexB: frames[0].data, key: true, timestampUs: frames[0].timestamp + 2_000_000)
        XCTAssertNotNil(resumed)
    }

    func testComingBackToTheFrontAsksForAKeyframe() async {
        let c = fake()
        let (m, w) = await taken(c)
        await until("frames shown") { m.framesShown == 3 }
        m.resume()
        XCTAssertEqual(w.keyframeRequests, 1)
        m.stop()
    }

    /// The display layer draws only what lies in an IOSurface: every picture the decoder gives does.
    func testADecodedPictureIsOneTheLayerCanDraw() async throws {
        let first = try XCTUnwrap(try Self.encodeSamples(frames: 1).first)
        let unasked = await StreamDecoder(attributes: [kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange]).decode(annexB: first.data, key: true, timestampUs: 0)
        print("IW video: a decoder that isn't asked gives a picture \(try XCTUnwrap(unasked).surface ? "in an IOSurface" : "in plain memory")")
        let picture = await StreamDecoder().decode(annexB: first.data, key: true, timestampUs: 0)
        // Whether the layer then has something to show, on the page and off it.
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 200, height: 200))
        window.isHidden = false
        for (memory, image) in [("unasked", try XCTUnwrap(unasked)), ("asked", try XCTUnwrap(picture))] {
            for onPage in [true, false] {
                let view = TabVideoView(frame: CGRect(x: 0, y: 0, width: 64, height: 64))
                if onPage { window.addSubview(view) }
                view.show(image, timestampUs: 0)
                let began = Date()
                while !view.seen, Date().timeIntervalSince(began) < 3 { try await Task.sleep(for: .milliseconds(20)) }
                print("IW video: \(memory), \(onPage ? "on the page" : "off it"): \(view.seen ? "to be seen after \(Int(Date().timeIntervalSince(began) * 1000)) ms" : "nothing to see after 3 s"), layer status \(view.displayLayer.status.rawValue)")
                view.removeFromSuperview()
            }
        }
        XCTAssertTrue(try XCTUnwrap(picture).surface)
    }

    /// Taken over, the video's one view is where the picture was, as large; taken over again too.
    func testAWatchedTabsVideoIsOnThePageAsLargeAsThePicture() async throws {
        let c = fake()
        await c.setTabScript([.config(codec: .h264, width: 160, height: 100, codecString: "avc1.42E01E")]
            + (try Self.encodeSamples(frames: 3, width: 160, height: 100)).map { .frame(key: $0.key, timestamp: $0.timestamp, data: $0.data) })
        let m = TabWatchModel(tab: SampleData.alphaTab, client: c)
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        window.rootViewController = UIHostingController(rootView: TabWatchScreen(model: m))
        window.isHidden = false
        defer { window.isHidden = true }
        func right() -> Bool { m.video.window === window && m.video.bounds.width > 340 && abs(m.video.bounds.width / max(1, m.video.bounds.height) - 1.6) < 0.03 }
        for what in ["taken over", "taken over again"] {
            await until("\(what): its picture") { m.state == .pictures && m.seen }
            XCTAssertFalse(m.held)
            await m.takeOver()
            await until(what) { m.videoSeen && right() }
            try await Task.sleep(for: .milliseconds(600))
            XCTAssertTrue(right(), "\(what): \(m.video.condition)")
            await m.giveBack()
            await until("\(what), given back: a picture") { !m.showsVideo }
        }
        m.stop()
    }

    func testTheModelShowsH264VideoAndAcknowledgesEveryFrame() async throws {
        let frames = try Self.encodeSamples(frames: 3)
        let c = fake()
        var script: [TabPiece] = [.config(codec: .h264, width: 64, height: 64, codecString: "avc1.42E01E")]
        // The first delta frame comes before any keyframe was seen: dropped, and answered.
        script.append(.frame(key: false, timestamp: 5, data: frames[1].data))
        for f in frames { script.append(.frame(key: f.key, timestamp: f.timestamp + 100, data: f.data)) }
        await c.setTabScript(script)
        let (m, w) = await taken(c)
        await until("the video shown") { m.framesShown == 3 }
        XCTAssertTrue(m.showsVideo)
        XCTAssertEqual(m.state, .live)
        await until("every frame acknowledged") { w.acked.count == 4 }
        XCTAssertEqual(w.acked, [5] + frames.map { $0.timestamp + 100 })
        XCTAssertEqual(w.keyframeRequests, 0, "a delta frame waiting for the first keyframe is not a loss")
        m.stop()
    }
}

private extension CVPixelBuffer {
    var surface: Bool { CVPixelBufferGetIOSurface(self) != nil }
}
