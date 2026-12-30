@preconcurrency import AVFoundation
import Foundation
import Observation

/// The audio thread owns the converter. Conversion is streaming, so sample-rate changes
/// between the device and the environment do not lose the remainder of each input block.
private final class VoiceInput: @unchecked Sendable {
    private let converter: AVAudioConverter
    private let format: AVAudioFormat
    private let out: AsyncStream<Data>.Continuation

    init(input: AVAudioFormat, out: AsyncStream<Data>.Continuation) throws {
        guard input.sampleRate > 0, input.channelCount > 0,
              let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: Double(VoiceAudio.rate), channels: 1, interleaved: true),
              let converter = AVAudioConverter(from: input, to: format) else { throw DictationRefusal.busy }
        self.converter = converter; self.format = format; self.out = out
    }

    func hear(_ buffer: AVAudioPCMBuffer) {
        let count = ceil(Double(buffer.frameLength) * format.sampleRate / buffer.format.sampleRate) + 32
        guard count > 0, count < 96_000, let pcm = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(count)) else {
            out.finish(); return
        }
        var error: NSError?
        nonisolated(unsafe) var used = false
        let status = converter.convert(to: pcm, error: &error) { _, flag in
            if used { flag.pointee = .noDataNow; return nil }
            used = true; flag.pointee = .haveData; return buffer
        }
        guard status != .error, let samples = pcm.int16ChannelData?[0] else { out.finish(); return }
        let length = Int(pcm.frameLength)
        for offset in stride(from: 0, to: length, by: 12_000) {
            out.yield(Data(bytes: samples.advanced(by: offset), count: min(length - offset, 12_000) * 2))
        }
    }
}

@MainActor
protocol TalkDevice: AnyObject {
    var audio: AsyncStream<Data> { get }
    /// How many seconds of sound wait before what is played next, once it was handed over.
    var ahead: Double { get }
    func play(_ part: VoiceAudio) throws
    func mute(_ on: Bool)
    func close()
}
extension TalkDevice { var ahead: Double { 0 } }

/// One engine for echo cancellation in both directions. No file, draft, or transcription on the phone.
@MainActor
private final class TalkHardware: TalkDevice {
    let audio: AsyncStream<Data>
    private let microphone: AsyncStream<Data>.Continuation
    private let engine = AVAudioEngine()
    private let player = AVAudioPlayerNode()
    private var watchers: [any NSObjectProtocol] = []
    private var installed = false
    private var closed = false
    private var scheduled = 0
    private var generation = 0

    var ahead: Double { Double(scheduled) / Double(VoiceAudio.rate) + AVAudioSession.sharedInstance().outputLatency }

    init() throws {
        let (stream, input) = AsyncStream<Data>.makeStream(bufferingPolicy: .bufferingNewest(6))
        audio = stream; microphone = input
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .allowBluetoothHFP])
            try session.setActive(true)
            try engine.inputNode.setVoiceProcessingEnabled(true)
            let format = engine.inputNode.outputFormat(forBus: 0)
            let sink = try VoiceInput(input: format, out: input)
            guard let output = AVAudioFormat(standardFormatWithSampleRate: Double(VoiceAudio.rate), channels: 1) else { throw DictationRefusal.busy }
            engine.attach(player)
            engine.connect(player, to: engine.mainMixerNode, format: output)
            engine.inputNode.installTap(onBus: 0, bufferSize: 4096, format: format) { @Sendable buffer, _ in sink.hear(buffer) }
            installed = true
            watchers = OpenMicrophone.watch(engine) { input.finish() }
            engine.prepare(); try engine.start(); player.play()
        } catch { close(); throw error }
    }

    func play(_ part: VoiceAudio) throws {
        guard !closed else { return }
        if part.cut == true || scheduled > VoiceAudio.rate * 2 {
            generation += 1; player.stop(); scheduled = 0; player.play()
        }
        guard let data = part.pcm else { return }
        guard VoiceAudio.accepts(data), let format = AVAudioFormat(standardFormatWithSampleRate: Double(VoiceAudio.rate), channels: 1),
              let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(data.count / 2)),
              let samples = buffer.floatChannelData?[0] else { throw SessionPanelUnavailable() }
        let count = data.count / 2, turn = generation
        buffer.frameLength = AVAudioFrameCount(count)
        data.withUnsafeBytes { (bytes: UnsafeRawBufferPointer) in
            for i in 0..<count {
                let raw: Int16 = bytes.loadUnaligned(fromByteOffset: i * 2, as: Int16.self)
                samples[i] = Float(Int16(littleEndian: raw)) / 32768
            }
        }
        scheduled += count
        player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.generation == turn else { return }
                self.scheduled = max(0, self.scheduled - count)
            }
        }
    }

    func mute(_ on: Bool) { if !closed { engine.inputNode.isVoiceProcessingInputMuted = on } }

    func close() {
        guard !closed else { return }
        closed = true; generation += 1
        watchers.forEach { NotificationCenter.default.removeObserver($0) }; watchers = []
        if installed { engine.inputNode.removeTap(onBus: 0) }
        microphone.finish(); player.stop(); engine.stop()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}

@MainActor @Observable
final class VoiceConversationModel {
    enum Phase { case ready, asking, opening, live, ended, failed, permission }
    private(set) var phase: Phase = .ready
    private(set) var muted = false
    private var turn = 0
    @ObservationIgnored private var current: String?
    @ObservationIgnored private var hardware: (any TalkDevice)?
    @ObservationIgnored private var reader: Task<Void, Never>?
    @ObservationIgnored private var writer: Task<Void, Never>?
    @ObservationIgnored private let client: any VoiceTalkClient
    @ObservationIgnored private let session: String
    @ObservationIgnored private var botCall = false
    @ObservationIgnored private let permit: () async -> Bool
    @ObservationIgnored private let make: () throws -> any TalkDevice

    init(client: any VoiceTalkClient, session: String, permit: @escaping () async -> Bool = { await AVAudioApplication.requestRecordPermission() },
         make: (() throws -> any TalkDevice)? = nil) {
        self.client = client; self.session = session; self.permit = permit; self.make = make ?? { try TalkHardware() }
    }

    convenience init(client: any VoiceTalkClient, bot: Bot, permit: @escaping () async -> Bool = { await AVAudioApplication.requestRecordPermission() },
                     make: (() throws -> any TalkDevice)? = nil) {
        self.init(client: client, session: bot.mainSession, permit: permit, make: make)
        botCall = true
    }

    /// Only an established bot call can use MOSS's background audio mode.
    /// The scene reports the same background state on lock, Home and app switch.
    /// A permission prompt makes the scene inactive, but must never start capture after a lock.
    func leaveForeground(background: Bool) {
        switch phase {
        case .live where botCall, .asking where !background: return
        case .live, .asking, .opening: stop()
        default: break
        }
    }

    func begin() async {
        guard phase != .asking && phase != .opening && phase != .live else { return }
        turn += 1
        let now = turn
        phase = .asking
        let allowed = await permit()
        guard turn == now, !Task.isCancelled else { return }
        guard allowed else { phase = .permission; return }
        phase = .opening
        do {
            let id = try await client.startVoice(session)
            guard turn == now, !Task.isCancelled else { await client.endVoice(id); return }
            current = id
            let device = try make()
            hardware = device; muted = false; phase = .live
            let incoming = device.audio
            writer = Task { [weak self, client] in
                do {
                    for await pcm in incoming {
                        guard !Task.isCancelled, let self, turn == now else { return }
                        if !muted { try await client.writeVoice(id, pcm: pcm) }
                    }
                    if self?.turn == now { self?.stop(failed: true) }
                } catch { if self?.turn == now { self?.stop(failed: true) } }
            }
            reader = Task { [weak self, client] in
                do {
                    while !Task.isCancelled {
                        let part = try await client.readVoice(id)
                        guard !Task.isCancelled, let self, turn == now else { return }
                        if part.ended == true { stop(); return }
                        try hardware?.play(part)
                        heard(part)
                    }
                } catch { if self?.turn == now { self?.stop(failed: true) } }
            }
        } catch { if turn == now { stop(failed: true) } }
    }

    /// How loud what plays now is, for who moves a mouth to it (`VoiceLevels`).
    private func heard(_ part: VoiceAudio) {
        guard let hardware else { return }
        let pcm = part.pcm ?? Data(), rate = Double(VoiceAudio.rate)
        let begins = max(0, hardware.ahead - Double(pcm.count / 2) / rate)
        VoiceLevels.shared.say(session, VoiceLevels.measure(pcm, rate: rate, ahead: begins), cut: part.cut == true)
    }

    func toggleMute() {
        guard phase == .live else { return }
        muted.toggle(); hardware?.mute(muted)
    }

    func stop(failed: Bool = false) {
        turn += 1
        if hardware != nil { VoiceLevels.shared.say(session, [], cut: true) }
        hardware?.close(); hardware = nil
        writer?.cancel(); writer = nil
        reader?.cancel(); reader = nil
        if let id = current { current = nil; Task { [client] in await client.endVoice(id) } }
        phase = failed ? .failed : .ended
    }
}
