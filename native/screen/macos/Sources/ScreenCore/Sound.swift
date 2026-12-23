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

/// What this Mac plays, for a person who watches it: a capture of its own beside the pictures', so neither waits for the other. It comes with the same
/// permission (Screen & System Audio Recording) and goes on playing here as before. Silence costs nothing.
public final class SoundCapture: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    /// One Opus packet, and the host time (ns) its first sample was played at.
    public typealias Handler = ([UInt8], UInt64) -> Void
    private let handler: Handler
    private let encoder: OpusEncoder
    private let queue = DispatchQueue(label: "screen.sound", autoreleaseFrequency: .workItem)
    private let lock = NSLock()
    private var stream: SCStream?
    private var over = false
    private var quiet = 0
    /// Called once when macOS ends it.
    public var onEnd: (() -> Void)?

    public init?(kbps: Int, handler: @escaping Handler) {
        guard let e = OpusEncoder(kbps: kbps) else { return nil }
        encoder = e
        self.handler = handler
        super.init()
    }

    public func start(displayID: CGDirectDisplayID) async throws {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        guard let d = content.displays.first(where: { $0.displayID == displayID }) ?? content.displays.first else { throw CaptureError.noDisplay }
        let c = SCStreamConfiguration()
        // The smallest picture macOS takes, and hardly ever: only the sound is wanted.
        c.width = 2; c.height = 2
        c.minimumFrameInterval = CMTime(value: 10, timescale: 1)
        c.capturesAudio = true
        c.sampleRate = Int(OpusEncoder.rate)
        c.channelCount = 2
        c.excludesCurrentProcessAudio = true
        let s = SCStream(filter: SCContentFilter(display: d, excludingWindows: []), configuration: c, delegate: self)
        try s.addStreamOutput(self, type: .audio, sampleHandlerQueue: queue)
        try await s.startCapture()
        if !keep(s) { try? await s.stopCapture() }
    }

    private func keep(_ s: SCStream) -> Bool {
        lock.lock(); defer { lock.unlock() }
        if !over { stream = s }
        return !over
    }

    public func stop() {
        lock.lock(); over = true; let s = stream; stream = nil; lock.unlock()
        if let s = s { Task.detached { try? await s.stopCapture() } }
    }

    public func stream(_ stream: SCStream, didStopWithError error: Error) {
        lock.lock(); let told = over; over = true; self.stream = nil; lock.unlock()
        if !told { onEnd?() }
    }

    public func stream(_ stream: SCStream, didOutputSampleBuffer sb: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .audio, sb.isValid, let samples = SoundCapture.interleaved(sb), !samples.isEmpty else { return }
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
