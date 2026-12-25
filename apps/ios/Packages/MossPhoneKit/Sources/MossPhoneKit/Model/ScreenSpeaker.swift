@preconcurrency import AVFoundation
import Foundation

/// What became of the phone's sound without the person's press here.
enum ScreenSoundChange: Sendable {
    /// A call or an alarm has the sound, and gives it back.
    case held, back
    /// It is over: the headphones were taken off (never loud all of a sudden), or the call kept the sound.
    case gone
    /// It never began: a call is on, for one.
    case refused
}

/// What plays a watched computer's sound: the phone's own (`ScreenSpeaker`), or a test's.
protocol ScreenSounding: AnyObject, Sendable {
    /// One Opus packet (48 kHz, stereo, 20 ms).
    func packet(_ opus: Data)
    func close()
}

/// Opus packets as the samples the phone plays, by the system's own decoder.
final class OpusReader {
    static let rate = 48_000.0
    static let frames: AVAudioFrameCount = 960
    let format: AVAudioFormat
    private let opus: AVAudioFormat
    private let converter: AVAudioConverter

    init?() {
        var d = AudioStreamBasicDescription(mSampleRate: Self.rate, mFormatID: kAudioFormatOpus, mFormatFlags: 0, mBytesPerPacket: 0, mFramesPerPacket: Self.frames,
                                            mBytesPerFrame: 0, mChannelsPerFrame: 2, mBitsPerChannel: 0, mReserved: 0)
        guard let opus = AVAudioFormat(streamDescription: &d), let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: Self.rate, channels: 2, interleaved: false),
              let converter = AVAudioConverter(from: opus, to: format) else { return nil }
        self.opus = opus; self.format = format; self.converter = converter
    }

    private final class Once: @unchecked Sendable { var done = false }

    func read(_ packet: Data) -> AVAudioPCMBuffer? {
        guard !packet.isEmpty, let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: Self.frames * 2) else { return nil }
        let given = AVAudioCompressedBuffer(format: opus, packetCapacity: 1, maximumPacketSize: packet.count)
        packet.copyBytes(to: given.data.assumingMemoryBound(to: UInt8.self), count: packet.count)
        given.byteLength = UInt32(packet.count)
        given.packetCount = 1
        given.packetDescriptions?.pointee = AudioStreamPacketDescription(mStartOffset: 0, mVariableFramesInPacket: 0, mDataByteSize: UInt32(packet.count))
        let once = Once()
        var error: NSError?
        let status = converter.convert(to: out, error: &error) { _, said in
            if once.done { said.pointee = .noDataNow; return nil }
            once.done = true
            said.pointee = .haveData
            return given
        }
        // A packet it can't read is left out; the next one is read afresh.
        guard status != .error else { converter.reset(); return nil }
        return out.frameLength > 0 ? out : nil
    }
}

/// The watched computer, heard on this phone. The phone's sound is taken when this is made, on the person's press, and given back at `close`: whatever played
/// before goes on. It is heard with the phone on silent too, as anything he starts himself; it goes where the phone's sound goes (headphones, a car).
final class ScreenSpeaker: ScreenSounding, @unchecked Sendable {
    // Everything below is touched on `queue` only.
    private let queue = DispatchQueue(label: "moss.screen.sound", qos: .userInteractive)
    private let engine = AVAudioEngine()
    private let player = AVAudioPlayerNode()
    private let changed: @Sendable (ScreenSoundChange) -> Void
    private var reader: OpusReader?
    private var head = SoundPlayhead()
    private var watchers: [any NSObjectProtocol] = []
    private var playing = false
    private var closed = false

    init(changed: @escaping @Sendable (ScreenSoundChange) -> Void) {
        self.changed = changed
        queue.async { [self] in open() }
    }

    func packet(_ opus: Data) {
        queue.async { [self] in
            guard playing, let sound = reader?.read(opus) else { return }
            let now = player.lastRenderTime.flatMap { player.playerTime(forNodeTime: $0) }.map { Double($0.sampleTime) / $0.sampleRate } ?? 0
            guard let at = head.place(now: max(0, now), seconds: Double(sound.frameLength) / OpusReader.rate) else { return }
            player.scheduleBuffer(sound, at: AVAudioTime(sampleTime: AVAudioFramePosition(at * OpusReader.rate), atRate: OpusReader.rate), options: [], completionHandler: nil)
        }
    }

    func close() {
        queue.async { [self] in
            guard !closed else { return }
            end()
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
    }

    private func open() {
        guard !closed else { return }
        guard let reader = OpusReader() else { return over(.refused) }
        self.reader = reader
        engine.attach(player)
        engine.connect(player, to: engine.mainMixerNode, format: reader.format)
        do {
            try AVAudioSession.sharedInstance().setCategory(.playback, mode: .default)
            try start()
        } catch { return over(.refused) }
        watch()
    }

    private func start() throws {
        try AVAudioSession.sharedInstance().setActive(true)
        engine.prepare()
        try engine.start()
        player.play()
        head = SoundPlayhead()
        playing = true
    }

    private func end() {
        closed = true; playing = false
        for w in watchers { NotificationCenter.default.removeObserver(w) }
        watchers = []
        player.stop(); engine.stop()
    }

    private func over(_ why: ScreenSoundChange) {
        guard !closed else { return }
        end()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        changed(why)
    }

    private func watch() {
        let center = NotificationCenter.default
        watchers = [
            center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: nil) { [weak self] note in
                let kind = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap(AVAudioSession.InterruptionType.init)
                let options = AVAudioSession.InterruptionOptions(rawValue: note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0)
                self?.queue.async { [weak self] in
                    guard let self, !self.closed else { return }
                    if kind == .began { self.playing = false; self.changed(.held); return }
                    guard options.contains(.shouldResume), (try? self.start()) != nil else { return self.over(.gone) }
                    self.changed(.back)
                }
            },
            center.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: nil) { [weak self] note in
                let why = (note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt).flatMap(AVAudioSession.RouteChangeReason.init)
                if why == .oldDeviceUnavailable { self?.queue.async { [weak self] in self?.over(.gone) } }
            },
            // Another way out has another format: the engine stops, and goes on there. A moment later, so that headphones just taken off are known first.
            center.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil) { [weak self] _ in
                self?.queue.asyncAfter(deadline: .now() + 0.2) { [weak self] in
                    guard let self, !self.closed, self.playing, !self.engine.isRunning else { return }
                    self.player.stop()
                    if (try? self.start()) == nil { self.over(.gone) }
                }
            },
            center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: nil) { [weak self] _ in
                self?.queue.async { [weak self] in self?.over(.gone) }
            },
        ]
    }
}
