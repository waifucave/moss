import AudioToolbox
import CoreMedia
import Foundation
import ScreenCaptureKit

/// 48 kHz stereo in, Opus packets of 20 ms out, by macOS's own encoder. Not thread safe: one queue feeds it.
public final class OpusEncoder {
    public static let rate = 48_000.0
    /// The samples (a channel) of one packet.
    public static let frames = 960
    private var converter: AudioConverterRef?
    private var waiting: [Float] = []
    private var feeding: [Float] = []
    private var given = false

    public init?(kbps: Int) {
        var from = AudioStreamBasicDescription(mSampleRate: OpusEncoder.rate, mFormatID: kAudioFormatLinearPCM, mFormatFlags: kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked,
                                               mBytesPerPacket: 8, mFramesPerPacket: 1, mBytesPerFrame: 8, mChannelsPerFrame: 2, mBitsPerChannel: 32, mReserved: 0)
        var to = AudioStreamBasicDescription(mSampleRate: OpusEncoder.rate, mFormatID: kAudioFormatOpus, mFormatFlags: 0, mBytesPerPacket: 0, mFramesPerPacket: UInt32(OpusEncoder.frames),
                                             mBytesPerFrame: 0, mChannelsPerFrame: 2, mBitsPerChannel: 0, mReserved: 0)
        guard AudioConverterNew(&from, &to, &converter) == noErr, let c = converter else { return nil }
        var rate = UInt32(kbps * 1000)
        AudioConverterSetProperty(c, kAudioConverterEncodeBitRate, 4, &rate)
    }

    deinit { if let c = converter { AudioConverterDispose(c) } }

    /// Interleaved samples; what makes whole packets comes back encoded, each with how many samples (a channel) before the end of this input it began.
    public func encode(_ samples: [Float]) -> [(bytes: [UInt8], before: Int)] {
        waiting += samples
        var out: [(bytes: [UInt8], before: Int)] = []
        let n = OpusEncoder.frames * 2
        while waiting.count >= n {
            let before = waiting.count / 2
            feeding = Array(waiting.prefix(n))
            waiting.removeFirst(n)
            given = false
            if let p = packet() { out.append((p, before)) }
        }
        return out
    }

    /// The part of a packet left over is dropped (the sound fell silent).
    public func reset() { waiting = [] }

    private static let needsMore: OSStatus = 1

    private func packet() -> [UInt8]? {
        guard let c = converter else { return nil }
        var count = UInt32(1), about = AudioStreamPacketDescription(), bytes = [UInt8](repeating: 0, count: 4000)
        let me = Unmanaged.passUnretained(self).toOpaque()
        let status = bytes.withUnsafeMutableBytes { p -> OSStatus in
            var list = AudioBufferList(mNumberBuffers: 1, mBuffers: AudioBuffer(mNumberChannels: 2, mDataByteSize: UInt32(p.count), mData: p.baseAddress))
            return AudioConverterFillComplexBuffer(c, { _, n, list, _, me in
                let e = Unmanaged<OpusEncoder>.fromOpaque(me!).takeUnretainedValue()
                // Once for each packet; the encoder keeps what it looks ahead and gives a packet with a later one.
                guard !e.given else { n.pointee = 0; return OpusEncoder.needsMore }
                e.given = true
                n.pointee = UInt32(OpusEncoder.frames)
                e.feeding.withUnsafeMutableBytes { list.pointee.mBuffers = AudioBuffer(mNumberChannels: 2, mDataByteSize: UInt32($0.count), mData: $0.baseAddress) }
                return noErr
            }, me, &count, &list, &about)
        }
        guard status == noErr || status == OpusEncoder.needsMore, count == 1, about.mDataByteSize > 0 else { return nil }
        return Array(bytes[Int(about.mStartOffset)..<Int(about.mStartOffset) + Int(about.mDataByteSize)])
    }
}

/// What this Mac plays, or one app of it, for a person who watches it: a capture of its own beside the pictures', so neither waits for the other. It comes with
/// the same permission (Screen & System Audio Recording) and goes on playing here as before. Silence costs nothing.
///
/// For one app, and for the app in front, only what that app and its helpers play is ever asked of macOS. While there is none of them, or macOS doesn't give it,
/// nothing runs: it is silent, and never everything instead.
public final class SoundCapture: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    /// One Opus packet, and the host time (ns) its first sample was played at.
    public typealias Handler = ([UInt8], UInt64) -> Void
    public let wish: SoundWish
    private let display: CGDirectDisplayID
    private let handler: Handler
    private let encoder: OpusEncoder
    private let queue = DispatchQueue(label: "screen.sound", autoreleaseFrequency: .workItem)
    /// Starting, stopping and changing it, one after the other.
    private let turns = DispatchQueue(label: "screen.sound.turns", autoreleaseFrequency: .workItem)
    private let lock = NSLock()
    private var stream: SCStream?
    private var over = false
    private var quiet = 0
    /// On `turns` alone: the processes the running capture hears. And whether everything was asked for once.
    private var heard: Set<pid_t> = []
    /// The app they are. Those of them that have played since they came. And when it is begun once more.
    private var app: String?
    private var played: Set<pid_t> = []
    private var again: Date?
    private var began = false
    /// Called once when macOS ends the sound of everything.
    public var onEnd: (() -> Void)?
    /// Hears why it couldn't start, once.
    public var onProblem: ((Error) -> Void)?
    private var problemSaid = false

    public init?(_ wish: SoundWish, displayID: CGDirectDisplayID, handler: @escaping Handler) {
        guard let e = OpusEncoder(kbps: wish.kbps) else { return nil }
        encoder = e
        self.wish = wish
        display = displayID
        self.handler = handler
        super.init()
    }

    /// Starts it, and later looks whether it still hears the right programs: another app is in front, the app was opened or has ended, or it has a new helper.
    /// Asked once a second and when macOS says that something changed.
    public func look() {
        turns.async { [weak self] in
            guard let self, !self.isOver else { return }
            do { try self.turn() } catch {
                // What can't be had as it was asked for is not had at all.
                self.halt()
                self.lock.lock(); let said = self.problemSaid; self.problemSaid = true; self.lock.unlock()
                if !said { self.onProblem?(error) }
            }
        }
    }

    private func turn() throws {
        guard wish.from != .all else {
            if began { return }
            began = true
            try begin { d, _ in SCContentFilter(display: d, excludingWindows: []) }
            return
        }
        if ProcessInfo.processInfo.environment["SOUND_ONLY_ALL"] != nil { return }
        let here = AppsHere.now()
        let id: String?
        if case .app(let a) = wish.from { id = a } else { id = AppsHere.front().flatMap { here.app(of: $0)?.id } }
        guard let id, case let programs = here.programs(of: id), !programs.isEmpty else { halt(); return }
        // With each process of it that has to do with sound: a capture hears those there were when it began, and a browser starts the one that plays when it
        // first plays.
        let wanted = programs.union(SoundingNow.clients().filter { here.app(of: $0)?.id == id })
        let plays = wanted.intersection(SoundingNow.pids())
        let same = running != nil && app == id, isNew = !wanted.isSubset(of: heard) || !plays.isSubset(of: played)
        // One that only went changes nothing.
        if same, !isNew, again.map({ Date() < $0 }) ?? true { heard = wanted; played.formIntersection(wanted); return }
        // Another app is another filter for the capture that runs. For a new process of the same one macOS 15 needs a new capture, for it doesn't look again for
        // the processes of an app the filter had already; once more a second later, for a process that had only just come.
        again = same && isNew ? Date().addingTimeInterval(1) : nil
        var known = false
        try begin(anew: same && ProcessInfo.processInfo.environment["SOUND_IN_PLACE"] == nil) { d, content in
            let apps = content.applications.filter { wanted.contains($0.processID) }
            known = !apps.isEmpty
            return apps.isEmpty ? nil : SCContentFilter(display: d, including: apps, exceptingWindows: [])
        }
        // An app that macOS doesn't offer yet is looked for again.
        if known { app = id; heard = wanted; played = played.intersection(wanted).union(plays) } else { halt() }
    }

    /// The running capture with another filter, or a new one, which takes the running one's place once it runs (`anew`). No filter: nothing is begun.
    private func begin(anew: Bool = false, _ filter: @escaping (SCDisplay, SCShareableContent) -> SCContentFilter?) throws {
        let now = running
        try Blocking.run(seconds: 8) { [self] in
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
            guard let d = content.displays.first(where: { $0.displayID == display }) ?? content.displays.first else { throw CaptureError.noDisplay }
            guard let f = filter(d, content) else { return }
            if let now, !anew { try await now.updateContentFilter(f); return }
            let c = SCStreamConfiguration()
            // The smallest picture macOS takes, and hardly ever: only the sound is wanted.
            c.width = 2; c.height = 2
            c.minimumFrameInterval = CMTime(value: 10, timescale: 1)
            c.capturesAudio = true
            c.sampleRate = Int(OpusEncoder.rate)
            c.channelCount = 2
            c.excludesCurrentProcessAudio = true
            let s = SCStream(filter: f, configuration: c, delegate: self)
            try s.addStreamOutput(self, type: .audio, sampleHandlerQueue: queue)
            try await s.startCapture()
            if !keep(s) { try? await s.stopCapture() }
            if let now { try? await now.stopCapture() }
        }
    }

    private func keep(_ s: SCStream) -> Bool {
        lock.lock(); defer { lock.unlock() }
        if !over { stream = s }
        return !over
    }
    private var running: SCStream? { lock.lock(); defer { lock.unlock() }; return stream }
    private var isOver: Bool { lock.lock(); defer { lock.unlock() }; return over }

    /// Silent from here on, until another look begins it again.
    private func halt() {
        app = nil; heard = []; played = []; again = nil
        lock.lock(); let s = stream; stream = nil; lock.unlock()
        if let s = s { Task.detached { try? await s.stopCapture() } }
    }

    public func stop() {
        lock.lock(); over = true; let s = stream; stream = nil; lock.unlock()
        if let s = s { Task.detached { try? await s.stopCapture() } }
    }

    public func stream(_ stream: SCStream, didStopWithError error: Error) {
        lock.lock()
        let told = over || self.stream !== stream
        if !told { self.stream = nil; if wish.from == .all { over = true } }
        lock.unlock()
        if !told, wish.from == .all { onEnd?() }
    }

    public func stream(_ stream: SCStream, didOutputSampleBuffer sb: CMSampleBuffer, of type: SCStreamOutputType) {
        // What a capture that was let go of still brings is no longer what is heard.
        guard type == .audio, sb.isValid, running === stream, let samples = SoundCapture.interleaved(sb), !samples.isEmpty else { return }
        // A second of silence, and nothing more is sent until something sounds.
        quiet = samples.contains(where: { abs($0) > 0.00003 }) ? 0 : quiet + samples.count / 2
        if quiet > Int(OpusEncoder.rate) { encoder.reset(); return }
        let now = Clock.nowNs()
        for p in encoder.encode(samples) { handler(p.bytes, now &- UInt64(Double(p.before) / OpusEncoder.rate * 1e9)) }
    }

    /// The buffer's samples as left, right, left, right; nil for a format other than the one asked for.
    static func interleaved(_ sb: CMSampleBuffer) -> [Float]? {
        guard let f = sb.formatDescription?.audioStreamBasicDescription, f.mFormatFlags & kAudioFormatFlagIsFloat != 0, f.mBitsPerChannel == 32, f.mSampleRate == OpusEncoder.rate else { return nil }
        return try? sb.withAudioBufferList { list, _ in
            let apart = f.mFormatFlags & kAudioFormatFlagIsNonInterleaved != 0
            guard let first = list.first, let a = first.mData?.assumingMemoryBound(to: Float.self) else { return [] }
            let n = Int(first.mDataByteSize) / 4
            if !apart { return f.mChannelsPerFrame == 2 ? Array(UnsafeBufferPointer(start: a, count: n)) : (0..<n).flatMap { [a[$0], a[$0]] } }
            let b = list.count > 1 ? list[1].mData?.assumingMemoryBound(to: Float.self) ?? a : a
            var out = [Float](repeating: 0, count: n * 2)
            for i in 0..<n { out[i * 2] = a[i]; out[i * 2 + 1] = b[i] }
            return out
        }
    }
}
