import XCTest
@testable import MossPhoneKit

/// No microphone, speaker, network or speech provider is opened by these tests.
private actor VoiceSessionDouble: VoiceTalkClient {
    let output: AsyncStream<VoiceAudio>
    nonisolated let replies: AsyncStream<VoiceAudio>.Continuation
    private(set) var sessions: [String] = []
    private(set) var stopped: [String] = []
    private(set) var heard: [Data] = []
    let wrote: XCTestExpectation
    let ended: XCTestExpectation

    init(wrote: XCTestExpectation, ended: XCTestExpectation) {
        (output, replies) = AsyncStream<VoiceAudio>.makeStream()
        self.wrote = wrote; self.ended = ended
    }
    func startVoice(_ session: String) async throws -> String { sessions.append(session); return "call" }
    func writeVoice(_ id: String, pcm: Data) async throws { heard.append(pcm); wrote.fulfill() }
    func readVoice(_ id: String) async throws -> VoiceAudio {
        for await frame in output { return frame }
        return VoiceAudio(ended: true)
    }
    func endVoice(_ id: String) async {
        stopped.append(id); replies.finish(); ended.fulfill()
    }
}

@MainActor
private final class VoiceDeviceDouble: TalkDevice {
    let audio: AsyncStream<Data>
    let samples: AsyncStream<Data>.Continuation
    let spoke: XCTestExpectation
    var playback: [VoiceAudio] = []
    var muted = false
    var closed = false
    init(_ spoke: XCTestExpectation) {
        (audio, samples) = AsyncStream<Data>.makeStream()
        self.spoke = spoke
    }
    func play(_ part: VoiceAudio) throws { playback.append(part); spoke.fulfill() }
    func mute(_ on: Bool) { muted = on }
    func close() { samples.finish(); closed = true }
}

@MainActor
final class VoiceConversationTests: XCTestCase {
    func testBotUsesMainSessionAndKeepsListeningOnLockUntilTheEnvironmentEndsIt() async {
        let spoke = expectation(description: "Cut before the new reply")
        let wrote = expectation(description: "Speech during playback")
        let ended = expectation(description: "Ended once")
        let client = VoiceSessionDouble(wrote: wrote, ended: ended)
        let device = VoiceDeviceDouble(spoke)
        var requests = 0
        let bot = Bot(id: "alpha", name: "Alpha", face: BotFaceSpec(color: "coral"), mainSession: "s_alpha")
        let model = VoiceConversationModel(client: client, bot: bot, permit: { requests += 1; return true }, make: { device })
        XCTAssertEqual(requests, 0)
        await model.begin()
        let sessions = await client.sessions
        XCTAssertEqual(sessions, [bot.mainSession])
        XCTAssertEqual(requests, 1)
        model.leaveForeground(background: false)
        model.leaveForeground(background: true)
        XCTAssertEqual(model.phase, .live)
        XCTAssertFalse(device.closed)
        device.samples.yield(Data([1, 0]))
        client.replies.yield(VoiceAudio(pcm: Data([2, 0]), cut: true))
        await fulfillment(of: [spoke, wrote], timeout: 3)
        XCTAssertEqual(device.playback.first?.cut, true)
        client.replies.yield(VoiceAudio(ended: true))
        await fulfillment(of: [ended], timeout: 3)
        XCTAssertTrue(device.closed)
        XCTAssertEqual(model.phase, .ended)
    }

    func testLockDuringPermissionDoesNotStartBotAudio() async {
        let client = VoiceSessionDouble(wrote: XCTestExpectation(), ended: XCTestExpectation())
        let bot = Bot(id: "alpha", name: "Alpha", mainSession: "s_alpha")
        var permission: CheckedContinuation<Bool, Never>?
        let model = VoiceConversationModel(client: client, bot: bot, permit: {
            await withCheckedContinuation { permission = $0 }
        }, make: { XCTFail("No background start"); throw SessionPanelUnavailable() })
        let opening = Task { await model.begin() }
        while permission == nil { await Task.yield() }
        model.leaveForeground(background: true)
        permission?.resume(returning: true)
        await opening.value
        let sessions = await client.sessions
        XCTAssertTrue(sessions.isEmpty)
        XCTAssertEqual(model.phase, .ended)
    }

    func testOpeningIsByPressAndBothDirectionsStopTogether() async {
        let spoke = expectation(description: "Played one frame")
        let wrote = expectation(description: "Sent one frame")
        let ended = expectation(description: "Closed the environment talk")
        let client = VoiceSessionDouble(wrote: wrote, ended: ended)
        let device = VoiceDeviceDouble(spoke)
        let model = VoiceConversationModel(client: client, session: "s1", permit: { true }, make: { device })
        let before = await client.sessions
        XCTAssertTrue(before.isEmpty)
        await model.begin()
        model.toggleMute()
        XCTAssertTrue(device.muted)
        model.toggleMute()
        let input = Data([1, 0, 2, 0])
        device.samples.yield(input)
        client.replies.yield(VoiceAudio(pcm: Data([3, 0]), cut: true))
        await fulfillment(of: [spoke, wrote], timeout: 3)
        XCTAssertEqual(device.playback.first?.cut, true)
        XCTAssertEqual(device.playback.first?.pcm, Data([3, 0]))
        let sent = await client.heard
        XCTAssertEqual(sent, [input])
        model.stop(); model.stop()
        XCTAssertTrue(device.closed)
        await fulfillment(of: [ended], timeout: 3)
        let ids = await client.stopped
        XCTAssertEqual(ids, ["call"])
    }

    func testNoPermissionOpensNothingAndSamplesAreBounded() async {
        let client = VoiceSessionDouble(wrote: XCTestExpectation(), ended: XCTestExpectation())
        let model = VoiceConversationModel(client: client, session: "s1", permit: { false }, make: {
            XCTFail("No device without a grant"); throw SessionPanelUnavailable()
        })
        await model.begin()
        let sessions = await client.sessions
        XCTAssertTrue(sessions.isEmpty)
        XCTAssertTrue(model.phase == .permission)
        XCTAssertFalse(VoiceAudio.accepts(Data()))
        XCTAssertFalse(VoiceAudio.accepts(Data([1])))
        XCTAssertTrue(VoiceAudio.accepts(Data(count: 24_000)))
        XCTAssertFalse(VoiceAudio.accepts(Data(count: 24_002)))
    }
}
