import AVFoundation
import CoreMedia
import CoreVideo
import os
import OSLog
import UIKit
import VideoToolbox

// What a watched tab's frames become on the phone: H.264 (Annex B, the SPS and PPS in band before each keyframe) goes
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

/// Decodes H.264 frames one at a time. A frame that can't be decoded (no keyframe yet, a gap, a unit the decoder refuses)
/// is dropped, and every frame after it until the next keyframe.
final class H264TabDecoder: @unchecked Sendable {
    private var session: VTDecompressionSession?
    private var format: CMVideoFormatDescription?
    private var sps: Data?
    private var pps: Data?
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
    init(attributes: [CFString: Any] = H264TabDecoder.drawable) { self.attributes = attributes }

    deinit { if let s = session { VTDecompressionSessionInvalidate(s) } }

    /// The picture of `annexB`, or nil when the frame was dropped.
    func decode(annexB: Data, key: Bool, timestampUs: Int64) async -> CVPixelBuffer? {
        var newSPS: Data?, newPPS: Data?
        var pictures: [Data] = []
        var idr = false
        if anew.withLock({ asked in defer { asked = false }; return asked }) { dropSession() }
        for n in AnnexB.nalUnits(annexB) {
            switch AnnexB.type(n) {
            case 7: newSPS = n
            case 8: newPPS = n
            case 5: idr = true; pictures.append(n)
            case 1...4: pictures.append(n)
            default: break
            }
        }
        if let s = newSPS, let p = newPPS, session == nil || s != sps || p != pps {
            rebuild(sps: s, pps: p)
        }
        if waitsForKey {
            // Waits for a keyframe the decoder has its parameter sets for.
            guard key || idr, session != nil else { return nil }
        }
        guard let session, let format, !pictures.isEmpty, let sample = Self.sample(avcc: AnnexB.avcc(pictures), format: format, timestampUs: timestampUs) else {
            waitsForKey = true
            return nil
        }
        let image = await Self.decode(sample, in: session)
        if image == nil {
            // The session failed (iOS invalidates one while the app is in the background, `kVTInvalidSessionErr`): it is
            // let go, so the next keyframe builds a new one even when its parameter sets are the same.
            dropSession()
        } else {
            waitsForKey = false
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

    private func rebuild(sps: Data, pps: Data) {
        if let s = session { VTDecompressionSessionInvalidate(s) }
        session = nil; format = nil; waitsForKey = true
        self.sps = sps; self.pps = pps
        var desc: CMVideoFormatDescription?
        let made: OSStatus = sps.withUnsafeBytes { (sb: UnsafeRawBufferPointer) -> OSStatus in
            pps.withUnsafeBytes { (pb: UnsafeRawBufferPointer) -> OSStatus in
                let pointers: [UnsafePointer<UInt8>] = [sb.baseAddress!.assumingMemoryBound(to: UInt8.self), pb.baseAddress!.assumingMemoryBound(to: UInt8.self)]
                let sizes: [Int] = [sps.count, pps.count]
                return CMVideoFormatDescriptionCreateFromH264ParameterSets(allocator: kCFAllocatorDefault, parameterSetCount: 2, parameterSetPointers: pointers, parameterSetSizes: sizes, nalUnitHeaderLength: 4, formatDescriptionOut: &desc)
            }
        }
        guard made == noErr, let desc else { return }
        var created: VTDecompressionSession?
        let status = VTDecompressionSessionCreate(allocator: kCFAllocatorDefault, formatDescription: desc, decoderSpecification: nil, imageBufferAttributes: attributes as CFDictionary, outputCallback: nil, decompressionSessionOut: &created)
        guard status == noErr, let created else { return }
        session = created; format = desc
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
    private static func decode(_ sample: CMSampleBuffer, in session: VTDecompressionSession) async -> CVPixelBuffer? {
        await withCheckedContinuation { (k: CheckedContinuation<CVPixelBuffer?, Never>) in
            let once = Once(k)
            let status = VTDecompressionSessionDecodeFrame(session, sampleBuffer: sample, flags: [._EnableAsynchronousDecompression], infoFlagsOut: nil) { status, _, image, _, _ in
                once.fire(status == noErr ? image : nil)
            }
            if status != noErr { once.fire(nil) }
        }
    }

    /// A continuation resumed at most once.
    private final class Once: @unchecked Sendable {
        private let lock = NSLock()
        private var k: CheckedContinuation<CVPixelBuffer?, Never>?
        init(_ k: CheckedContinuation<CVPixelBuffer?, Never>) { self.k = k }
        func fire(_ value: CVPixelBuffer?) {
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
