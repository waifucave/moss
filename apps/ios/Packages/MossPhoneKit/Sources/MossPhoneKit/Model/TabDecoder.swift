import AVFoundation
import CoreMedia
import CoreVideo
import os
import OSLog
import UIKit
import VideoToolbox

// What a watched tab's or screen's frames become on the phone: H.264 or HEVC (Annex B, the parameter sets in band before each keyframe) goes
// through VideoToolbox into pictures an `AVSampleBufferDisplayLayer` shows at once; a JPEG frame is a picture already.
// VP8 has no decoder on an iPhone and none is added here: the screen says so.

/// Annex B: NAL units separated by start codes (`00 00 01` or `00 00 00 01`).
enum AnnexB {
    /// The NAL units of a run, without their start codes. Bytes before the first start code are not a unit.
    static func nalUnits(_ data: Data) -> [Data] {
        let b = [UInt8](data)
        var starts: [(code: Int, payload: Int)] = []
        var i = 0
        while i + 3 <= b.count {
            if b[i] == 0, b[i + 1] == 0, b[i + 2] == 1 {
                starts.append((i, i + 3)); i += 3
            } else if i + 4 <= b.count, b[i] == 0, b[i + 1] == 0, b[i + 2] == 0, b[i + 3] == 1 {
                starts.append((i, i + 4)); i += 4
            } else {
                i += 1
            }
        }
        var out: [Data] = []
        for (n, s) in starts.enumerated() {
            let end = n + 1 < starts.count ? starts[n + 1].code : b.count
            if end > s.payload { out.append(Data(b[s.payload..<end])) }
        }
        return out
    }

    /// The NAL unit's type (its first byte's low five bits): 5 a keyframe's picture, 1 another, 7 the SPS, 8 the PPS.
    static func type(_ nal: Data) -> UInt8 { (nal.first ?? 0) & 0x1F }

    /// An HEVC unit's type (six bits behind the first): 32 the VPS, 33 the SPS, 34 the PPS, under 32 a picture's, of which 16 to 23 a keyframe's.
    static func hevcType(_ nal: Data) -> UInt8 { ((nal.first ?? 0) >> 1) & 0x3F }

    /// The units as the length-prefixed (AVCC) form VideoToolbox takes: each preceded by its length in four bytes.
    static func avcc(_ nals: [Data]) -> Data {
        var out = Data()
        for n in nals {
            withUnsafeBytes(of: UInt32(n.count).bigEndian) { out.append(contentsOf: $0) }
            out.append(n)
        }
        return out
    }
}

/// The videos beyond H.264 Baseline that a phone names for a watched screen (`SCREEN_CODECS`), the best first.
public enum ScreenCodec: String, CaseIterable, Sendable {
    case hevc
    case high = "h264-high"

    /// What the system says this phone can decode, asked once: a decoder for a stream a Mac made is begun and let go again.
    public static let here: [ScreenCodec] = allCases.filter { codec in
        guard let format = StreamDecoder.format(codec.sample, hevc: codec == .hevc) else { return false }
        var made: VTDecompressionSession?
        guard VTDecompressionSessionCreate(allocator: kCFAllocatorDefault, formatDescription: format, decoderSpecification: nil, imageBufferAttributes: StreamDecoder.drawable as CFDictionary, outputCallback: nil, decompressionSessionOut: &made) == noErr, let made else { return false }
        VTDecompressionSessionInvalidate(made)
        return true
    }

    /// The parameter sets of such a stream, as MOSS Screen made them on a Mac with a display of 1024 x 768 (run 53308834308). A larger display's differ in
    /// size and level, and a phone that turns out not to take those goes back by `cantDecode`.
    private var sample: [Data] {
        switch self {
        case .hevc: ["40010c03ffff016000000300b0000003000003007800000cc090",
                     "420103016000000300b000000300000300780000a002008030162033b914862e7e13d0bea1bd50feaa08f55413eaaa0af555417eaaaa0cf55554a6a04040407f080410", "4401c072f05b24"].map(Self.bytes)
        case .high: ["27640020ac1314701001869a81010103c20109e0", "28ee3cb0"].map(Self.bytes)
        }
    }
    private static func bytes(_ hex: String) -> Data {
        let c = Array(hex)
        return Data(stride(from: 0, to: c.count, by: 2).compactMap { UInt8(String(c[$0...$0 + 1]), radix: 16) })
    }

    /// Which of them a config's video is; nil: H.264 Baseline, or no video.
    static func of(_ codec: TabVideoCodec, _ string: String) -> ScreenCodec? {
        codec == .hevc ? .hevc : codec == .h264 && string.lowercased().hasPrefix("avc1.64") ? .high : nil
    }
}

/// Decodes H.264 or HEVC frames one at a time. A frame that can't be decoded (no keyframe yet, a gap, a unit the decoder refuses)
/// is dropped, and every frame after it until the next keyframe.
final class StreamDecoder: @unchecked Sendable {
    private var session: VTDecompressionSession?
    private var format: CMVideoFormatDescription?
    /// The parameter sets the session was made from, and whether it has given a picture.
    private var sets: [Data] = []
    private var gave = false
    /// A keyframe with its own parameter sets gave no picture in a session made for it: this isn't a video this phone can show, whatever its system said.
    private(set) var cantDecode = false
    /// The next frame must be a keyframe: at the start, after any frame that was dropped, and once a new session was asked for.
    var needsKey: Bool { waitsForKey || anew.withLock { $0 } }
    private var waitsForKey = true
    /// `reset` comes from the main thread while a picture is decoded on another. The session is let go by the decoding side alone: two that let it go at
    /// once release it twice, which ends the app.
    private let anew = OSAllocatedUnfairLock(initialState: false)

    /// What the decoder is asked for. The display layer draws only pictures that lie in an IOSurface (AVSampleBufferDisplayLayer.h), so they are asked for by
    /// name: a decoder that isn't told may give plain memory, which is taken, counted and never seen.
    static var drawable: [CFString: Any] { [kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange, kCVPixelBufferIOSurfacePropertiesKey: [CFString: Any]()] }
    private let attributes: [CFString: Any]
    init(attributes: [CFString: Any] = StreamDecoder.drawable) { self.attributes = attributes }

    deinit { if let s = session { VTDecompressionSessionInvalidate(s) } }

    /// The picture of `annexB`, or nil when the frame was dropped.
    func decode(annexB: Data, key: Bool, timestampUs: Int64, hevc: Bool = false) async -> CVPixelBuffer? {
        var new: [Data] = []
        var pictures: [Data] = []
        var idr = false
        cantDecode = false
        if anew.withLock({ asked in defer { asked = false }; return asked }) { dropSession() }
        for n in AnnexB.nalUnits(annexB) {
            if hevc {
                switch AnnexB.hevcType(n) {
                case 32...34: new.append(n)
                case 16...23: idr = true; pictures.append(n)
                case ..<32: pictures.append(n)
                default: break
                }
                continue
            }
            switch AnnexB.type(n) {
            case 7, 8: new.append(n)
            case 5: idr = true; pictures.append(n)
            case 1...4: pictures.append(n)
            default: break
            }
        }
        let whole = new.count >= (hevc ? 3 : 2)
        if whole, session == nil || new != sets { rebuild(new, hevc: hevc) }
        if waitsForKey {
            // Waits for a keyframe the decoder has its parameter sets for.
            guard key || idr, session != nil else { cantDecode = key && whole; return nil }
        }
        guard let session, let format, !pictures.isEmpty, let sample = Self.sample(avcc: AnnexB.avcc(pictures), format: format, timestampUs: timestampUs) else {
            waitsForKey = true
            return nil
        }
        let (image, status) = await Self.decode(sample, in: session)
        if image == nil {
            cantDecode = key && whole && !gave && status != kVTInvalidSessionErr
            // The session failed (iOS invalidates one while the app is in the background, `kVTInvalidSessionErr`): it is
            // let go, so the next keyframe builds a new one even when its parameter sets are the same.
            dropSession()
        } else {
            waitsForKey = false
            gave = true
        }
        return image
    }

    /// Lets go of the decoding session; the next keyframe rebuilds it.
    private func dropSession() {
        if let s = session { VTDecompressionSessionInvalidate(s) }
        session = nil; format = nil
        waitsForKey = true
    }

    /// The app came back to the front: the session may have been invalidated while away. A new one is built at the next
    /// keyframe.
    func reset() { anew.withLock { $0 = true } }

    /// For tests: invalidates the session as the system does in the background.
    func invalidateSessionForTest() { if let s = session { VTDecompressionSessionInvalidate(s) } }

    private func rebuild(_ new: [Data], hevc: Bool) {
        if let s = session { VTDecompressionSessionInvalidate(s) }
        session = nil; format = nil; waitsForKey = true; gave = false
        sets = new
        guard let desc = Self.format(new, hevc: hevc) else { return }
        var created: VTDecompressionSession?
        let status = VTDecompressionSessionCreate(allocator: kCFAllocatorDefault, formatDescription: desc, decoderSpecification: nil, imageBufferAttributes: attributes as CFDictionary, outputCallback: nil, decompressionSessionOut: &created)
        guard status == noErr, let created else { return }
        session = created; format = desc
    }

    /// The format of a stream with these parameter sets, in their order; nil when the system doesn't take them.
    static func format(_ sets: [Data], hevc: Bool) -> CMVideoFormatDescription? {
        let sizes = sets.map(\.count)
        var desc: CMVideoFormatDescription?
        // One after another in one piece of memory that stands still meanwhile.
        let made: OSStatus = [UInt8](sets.reduce(Data(), +)).withUnsafeBufferPointer { all in
            guard let base = all.baseAddress else { return kCMFormatDescriptionError_InvalidParameter }
            var at = 0
            let pointers: [UnsafePointer<UInt8>] = sizes.map { n in defer { at += n }; return base + at }
            return hevc
                ? CMVideoFormatDescriptionCreateFromHEVCParameterSets(allocator: kCFAllocatorDefault, parameterSetCount: pointers.count, parameterSetPointers: pointers, parameterSetSizes: sizes, nalUnitHeaderLength: 4, extensions: nil, formatDescriptionOut: &desc)
                : CMVideoFormatDescriptionCreateFromH264ParameterSets(allocator: kCFAllocatorDefault, parameterSetCount: pointers.count, parameterSetPointers: pointers, parameterSetSizes: sizes, nalUnitHeaderLength: 4, formatDescriptionOut: &desc)
        }
        return made == noErr ? desc : nil
    }

    private static func sample(avcc: Data, format: CMVideoFormatDescription, timestampUs: Int64) -> CMSampleBuffer? {
        var block: CMBlockBuffer?
        guard CMBlockBufferCreateWithMemoryBlock(allocator: kCFAllocatorDefault, memoryBlock: nil, blockLength: avcc.count, blockAllocator: kCFAllocatorDefault, customBlockSource: nil, offsetToData: 0, dataLength: avcc.count, flags: 0, blockBufferOut: &block) == kCMBlockBufferNoErr, let block else { return nil }
        let copied = avcc.withUnsafeBytes { CMBlockBufferReplaceDataBytes(with: $0.baseAddress!, blockBuffer: block, offsetIntoDestination: 0, dataLength: avcc.count) }
        guard copied == kCMBlockBufferNoErr else { return nil }
        var timing = CMSampleTimingInfo(duration: .invalid, presentationTimeStamp: CMTime(value: timestampUs, timescale: 1_000_000), decodeTimeStamp: .invalid)
        var size = avcc.count
        var sample: CMSampleBuffer?
        guard CMSampleBufferCreateReady(allocator: kCFAllocatorDefault, dataBuffer: block, formatDescription: format, sampleCount: 1, sampleTimingEntryCount: 1, sampleTimingArray: &timing, sampleSizeEntryCount: 1, sampleSizeArray: &size, sampleBufferOut: &sample) == noErr else { return nil }
        return sample
    }

    /// One frame through the session. The result comes once, whichever way the session reports it.
    private static func decode(_ sample: CMSampleBuffer, in session: VTDecompressionSession) async -> Decoded {
        await withCheckedContinuation { (k: CheckedContinuation<Decoded, Never>) in
            let once = Once(k)
            let status = VTDecompressionSessionDecodeFrame(session, sampleBuffer: sample, flags: [._EnableAsynchronousDecompression], infoFlagsOut: nil) { status, _, image, _, _ in
                once.fire((status == noErr ? image : nil, status))
            }
            if status != noErr { once.fire((nil, status)) }
        }
    }

    private typealias Decoded = (image: CVPixelBuffer?, status: OSStatus)

    /// A continuation resumed at most once.
    private final class Once: @unchecked Sendable {
        private let lock = NSLock()
        private var k: CheckedContinuation<Decoded, Never>?
        init(_ k: CheckedContinuation<Decoded, Never>) { self.k = k }
        func fire(_ value: Decoded) {
            lock.lock(); let c = k; k = nil; lock.unlock()
            c?.resume(returning: value)
        }
    }
}

/// A picture the display layer shows the moment it is enqueued.
enum TabPictureSample {
    static func make(_ image: CVPixelBuffer, timestampUs: Int64) -> CMSampleBuffer? {
        var format: CMVideoFormatDescription?
        guard CMVideoFormatDescriptionCreateForImageBuffer(allocator: kCFAllocatorDefault, imageBuffer: image, formatDescriptionOut: &format) == noErr, let format else { return nil }
        var timing = CMSampleTimingInfo(duration: .invalid, presentationTimeStamp: CMTime(value: timestampUs, timescale: 1_000_000), decodeTimeStamp: .invalid)
        var sample: CMSampleBuffer?
        guard CMSampleBufferCreateReadyWithImageBuffer(allocator: kCFAllocatorDefault, imageBuffer: image, formatDescription: format, sampleTiming: &timing, sampleBufferOut: &sample) == noErr, let sample else { return nil }
        // Shown at once, not on a clock of its own: this is a live view.
        if let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: true), CFArrayGetCount(attachments) > 0 {
            let dict = unsafeBitCast(CFArrayGetValueAtIndex(attachments, 0), to: CFMutableDictionary.self)
            CFDictionarySetValue(dict, Unmanaged.passUnretained(kCMSampleAttachmentKey_DisplayImmediately).toOpaque(), Unmanaged.passUnretained(kCFBooleanTrue).toOpaque())
        }
        return sample
    }
}

private let videoLog = Logger(subsystem: Bundle.main.bundleIdentifier ?? "com.waifucave.moss.phone", category: "screen")

/// The view that shows decoded video: a layer that draws what is enqueued to it.
public final class TabVideoView: UIView {
    public override class var layerClass: AnyClass { AVSampleBufferDisplayLayer.self }
    var displayLayer: AVSampleBufferDisplayLayer { layer as! AVSampleBufferDisplayLayer }

    public override init(frame: CGRect) {
        super.init(frame: frame)
        displayLayer.videoGravity = .resizeAspect
        backgroundColor = .clear
        NotificationCenter.default.addObserver(self, selector: #selector(readyChanged), name: .AVSampleBufferDisplayLayerReadyForDisplayDidChange, object: displayLayer)
    }

    /// There is something to see: before this the layer is empty, whatever it was handed.
    var seen: Bool { displayLayer.isReadyForDisplay }
    private var waiting: (() -> Void)?
    private var waits = 0
    /// `done` as soon as there is something to see of what the layer was just handed; it says so itself, for what stands still sends one picture and no more. A
    /// layer that never says so keeps nobody waiting: after 3 s it is done all the same, and the phone's log says it once.
    func whenSeen(_ done: @escaping () -> Void) {
        waits += 1
        waiting = nil
        if seen { return done() }
        waiting = done
        Task { [weak self, waits] in
            try? await Task.sleep(for: .seconds(3))
            guard let self, self.waits == waits, let done = self.waiting else { return }
            videoLog.error("the video layer hasn't said that it has something to show, 3 s after the first picture: \(self.condition, privacy: .public)")
            self.waiting = nil
            done()
        }
    }
    @objc nonisolated private func readyChanged() {
        Task { @MainActor [weak self] in
            guard let self, self.seen, let done = self.waiting else { return }
            self.waiting = nil
            done()
        }
    }
    public required init?(coder: NSCoder) { fatalError("not from a nib") }

    /// Shows a picture now.
    func show(_ image: CVPixelBuffer, timestampUs: Int64) {
        inSurface = CVPixelBufferGetIOSurface(image) != nil
        guard let sample = TabPictureSample.make(image, timestampUs: timestampUs) else { return }
        if displayLayer.status == .failed { displayLayer.flush() }
        displayLayer.enqueue(sample)
    }
    /// The memory the newest picture lay in.
    private var inSurface = false
    /// For the phone's log, where nothing can be seen although pictures came: only the layer's state, nothing of the picture.
    var condition: String {
        let error = displayLayer.error.map { "\(($0 as NSError).domain) \(($0 as NSError).code)" } ?? "none"
        return "layer status \(displayLayer.status.rawValue), error \(error), pictures in \(inSurface ? "an IOSurface" : "plain memory"), size \(Int(bounds.width)) x \(Int(bounds.height)), \(window == nil ? "off the page" : "on the page")"
    }
    /// Drops what is showing (a new picture size, or a new watch).
    func clear() { displayLayer.flushAndRemoveImage() }
}
