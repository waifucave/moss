import Foundation
import VideoToolbox
import CoreMedia
import CoreVideo

public enum CodecError: Error { case status(String, OSStatus) }

public struct EncodedFrame {
    public let bytes: [UInt8]
    public let keyframe: Bool
    public let index: Int64
    public let submittedNs: UInt64
    public let doneNs: UInt64
    /// On keyframes: what a receiver's decoder is told (`VideoCodec.codecString`).
    public let codecString: String?
}

public struct EncoderInfo {
    public let id: String
    public let name: String
    public let codec: String
    public let hardware: Bool
}

/// VideoToolbox H.264 or HEVC in the low-latency session: real time, no frame reordering, a CBR-like
/// average bitrate, an endless GOP, and a keyframe whenever one is asked for (the encoder may leave one out, as any
/// picture, for want of bits). Output is Annex B with the parameter sets in band before each keyframe.
///
/// HEVC is made in hardware or not at all. The low-latency session's own encoder (`…hevc.rtvc`) doesn't say what it runs on, so macOS is asked for it three
/// ways: a hardware HEVC encoder is listed, the session is made with hardware required, and its encoder is none of the software ones. Apple has HEVC in this
/// session on its own chips only: an Intel Mac stays with H.264.
public final class VideoEncoder: @unchecked Sendable {
    public var onFrame: ((EncodedFrame) -> Void)?
    /// A submitted picture that came out as no frame: its index, so what was kept for it can go, and the encoder's error; 0: it left the picture out, to
    /// stay within the bitrate.
    public var onDropped: ((Int64, OSStatus) -> Void)?
    public let codec: VideoCodec
    public private(set) var propertyStatus: [String: OSStatus] = [:]
    public private(set) var hardware = "unknown"
    public private(set) var encoderID = "unknown"
    private var session: VTCompressionSession?
    private let lock = NSLock()
    private var submitted: [Int64: UInt64] = [:]
    private var inflight = 0
    private let maxInflight = 6
    private let fps: Int
    private var lastPts = Int64.min / 2

    public init(codec: VideoCodec = .h264, width: Int, height: Int, bitrate: Int, fps: Int = 60, encoderID wanted: String? = nil, lowLatency: Bool = true) throws {
        self.fps = fps
        self.codec = codec
        var spec: [CFString: Any] = [:]
        if codec == .hevc {
            guard VideoEncoder.hevcHardware else { throw CodecError.status("no HEVC encoder in hardware", kVTCouldNotFindVideoEncoderErr) }
            spec[kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder] = true
        }
        if lowLatency { spec[kVTVideoEncoderSpecification_EnableLowLatencyRateControl] = true }
        if let id = wanted { spec[kVTVideoEncoderSpecification_EncoderID] = id }
        var s: VTCompressionSession?
        let st = VTCompressionSessionCreate(allocator: nil, width: Int32(width), height: Int32(height),
                                            codecType: codec == .hevc ? kCMVideoCodecType_HEVC : kCMVideoCodecType_H264, encoderSpecification: spec as CFDictionary,
                                            imageBufferAttributes: nil, compressedDataAllocator: nil,
                                            outputCallback: nil, refcon: nil, compressionSessionOut: &s)
        guard st == noErr, let sess = s else { throw CodecError.status("create", st) }
        session = sess
        func set(_ name: String, _ key: CFString, _ value: CFTypeRef) {
            propertyStatus[name] = VTSessionSetProperty(sess, key: key, value: value)
        }
        set("real_time", kVTCompressionPropertyKey_RealTime, kCFBooleanTrue)
        set("no_reordering", kVTCompressionPropertyKey_AllowFrameReordering, kCFBooleanFalse)
        set("profile", kVTCompressionPropertyKey_ProfileLevel, codec == .hevc ? kVTProfileLevel_HEVC_Main_AutoLevel : codec == .high ? kVTProfileLevel_H264_High_AutoLevel : kVTProfileLevel_H264_Baseline_AutoLevel)
        set("bitrate", kVTCompressionPropertyKey_AverageBitRate, NSNumber(value: bitrate))
        set("frame_rate", kVTCompressionPropertyKey_ExpectedFrameRate, NSNumber(value: fps))
        set("data_rate_limit", kVTCompressionPropertyKey_DataRateLimits, [NSNumber(value: bitrate / 8), NSNumber(value: 1)] as CFArray)
        set("endless_gop", kVTCompressionPropertyKey_MaxKeyFrameInterval, NSNumber(value: Int32.max))
        let pst = VTCompressionSessionPrepareToEncodeFrames(sess)
        propertyStatus["prepare"] = pst
        var hw: CFTypeRef?
        let qst = withUnsafeMutablePointer(to: &hw) {
            VTSessionCopyProperty(sess, key: kVTCompressionPropertyKey_UsingHardwareAcceleratedVideoEncoder, allocator: nil, valueOut: $0)
        }
        hardware = qst == noErr ? "\((hw as? NSNumber)?.boolValue ?? false)" : "unknown (status \(qst))"
        var eid: CFTypeRef?
        let est = withUnsafeMutablePointer(to: &eid) {
            VTSessionCopyProperty(sess, key: kVTCompressionPropertyKey_EncoderID, allocator: nil, valueOut: $0)
        }
        encoderID = est == noErr ? ((eid as? String) ?? "unknown") : "unknown (status \(est))"
        // A better video that can't be what was asked for is none: the next one is taken.
        let software = codec == .hevc && (hardware == "false" || encoderID.hasSuffix(".sw") || encoderID.hasSuffix(".vcp"))
        if codec != .h264, pst != noErr || propertyStatus["profile"] != noErr || software {
            VTCompressionSessionInvalidate(sess)
            session = nil
            throw CodecError.status(software ? "\(encoderID) is a software encoder" : "prepare", pst)
        }
    }

    /// Whether this Mac makes HEVC in hardware in the low-latency session, as far as its chip and its list of encoders say.
    static let hevcHardware: Bool = {
        #if arch(arm64)
        return list().contains { $0.codec == "hvc1" && $0.hardware }
        #else
        return false
        #endif
    }()

    /// Changes the average bitrate (and the matching data-rate limit) of the running session.
    @discardableResult
    public func setBitrate(kbps: Int) -> OSStatus {
        guard let s = session else { return -1 }
        let bps = kbps * 1000
        let a = VTSessionSetProperty(s, key: kVTCompressionPropertyKey_AverageBitRate, value: NSNumber(value: bps))
        _ = VTSessionSetProperty(s, key: kVTCompressionPropertyKey_DataRateLimits, value: [NSNumber(value: bps / 8), NSNumber(value: 1)] as CFArray)
        return a
    }

    /// The encoders VideoToolbox lists on this machine.
    public static func list() -> [EncoderInfo] {
        var cf: CFArray?
        guard VTCopyVideoEncoderList(nil, &cf) == noErr, let arr = cf as? [[String: Any]] else { return [] }
        var out: [EncoderInfo] = []
        for d in arr {
            let ct = (d["CodecType"] as? NSNumber)?.uint32Value ?? 0
            let bytes = [UInt8(ct >> 24), UInt8((ct >> 16) & 0xff), UInt8((ct >> 8) & 0xff), UInt8(ct & 0xff)]
            let fourcc = String(bytes: bytes, encoding: .ascii) ?? "?"
            out.append(EncoderInfo(id: (d["EncoderID"] as? String) ?? "", name: (d["DisplayName"] as? String) ?? (d["EncoderName"] as? String) ?? "",
                                   codec: fourcc, hardware: (d["IsHardwareAccelerated"] as? NSNumber)?.boolValue ?? false))
        }
        return out
    }

    /// Submits one picture. `timestampUs` is when it was taken: the rate control spends its bits by it, so a picture after a pause gets what the
    /// pause saved (without one, pictures count as `fps` apart). False when the encoder is already holding too many frames.
    public func encode(_ pb: CVPixelBuffer, index: Int64, timestampUs: Int64? = nil, forceKey: Bool) -> Bool {
        guard let s = session else { return false }
        lock.lock()
        if inflight >= maxInflight { lock.unlock(); return false }
        inflight += 1
        submitted[index] = Clock.nowNs()
        var pts = CMTime(value: index, timescale: CMTimeScale(fps))
        if let ts = timestampUs {
            // Always later than the one before.
            lastPts = max(ts, lastPts + 1)
            pts = CMTime(value: lastPts, timescale: 1_000_000)
        }
        lock.unlock()
        let props: CFDictionary? = forceKey ? ([kVTEncodeFrameOptionKey_ForceKeyFrame: true] as CFDictionary) : nil
        let st = VTCompressionSessionEncodeFrame(s, imageBuffer: pb,
            presentationTimeStamp: pts,
            duration: CMTime(value: 1, timescale: CMTimeScale(fps)),
            frameProperties: props, infoFlagsOut: nil) { [weak self] status, _, sb in
            self?.finished(index: index, status: status, sb: sb)
        }
        if st != noErr {
            lock.lock(); inflight -= 1; submitted[index] = nil; lock.unlock()
            return false
        }
        return true
    }

    private func finished(index: Int64, status: OSStatus, sb: CMSampleBuffer?) {
        let done = Clock.nowNs()
        lock.lock()
        inflight -= 1
        let sub = submitted.removeValue(forKey: index) ?? done
        lock.unlock()
        guard status == noErr, let sb = sb, let fd = CMSampleBufferGetFormatDescription(sb),
              let bb = CMSampleBufferGetDataBuffer(sb) else { onDropped?(index, status); return }
        let atts = CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[CFString: Any]]
        let notSync = (atts?.first?[kCMSampleAttachmentKey_NotSync] as? Bool) ?? false
        let key = !notSync

        var avcc = [UInt8](repeating: 0, count: CMBlockBufferGetDataLength(bb))
        let copied = CMBlockBufferCopyDataBytes(bb, atOffset: 0, dataLength: avcc.count, destination: &avcc)
        if copied != noErr { onDropped?(index, copied); return }
        let (sets, nalLen) = VideoEncoder.parameterSets(fd, hevc: codec == .hevc)
        guard let nals = AnnexB.fromAVCC(avcc, lengthSize: nalLen) else { onDropped?(index, kCMSampleBufferError_InvalidMediaFormat); return }
        let bytes = AnnexB.frame(nals: nals, keyframe: key, sets: sets, codec: codec)
        onFrame?(EncodedFrame(bytes: bytes, keyframe: key, index: index, submittedNs: sub, doneNs: done, codecString: key ? codec.codecString(sets) : nil))
    }

    /// The parameter sets of a format, in their order, and the length of its NAL units' own length.
    static func parameterSets(_ fd: CMFormatDescription, hevc: Bool) -> (sets: [[UInt8]], lengthSize: Int) {
        var sets: [[UInt8]] = [], count = 0, length: Int32 = 4
        func at(_ i: Int) -> [UInt8]? {
            var p: UnsafePointer<UInt8>?, size = 0
            let st = hevc
                ? CMVideoFormatDescriptionGetHEVCParameterSetAtIndex(fd, parameterSetIndex: i, parameterSetPointerOut: &p, parameterSetSizeOut: &size, parameterSetCountOut: &count, nalUnitHeaderLengthOut: &length)
                : CMVideoFormatDescriptionGetH264ParameterSetAtIndex(fd, parameterSetIndex: i, parameterSetPointerOut: &p, parameterSetSizeOut: &size, parameterSetCountOut: &count, nalUnitHeaderLengthOut: &length)
            guard st == noErr, let p = p else { return nil }
            return Array(UnsafeBufferPointer(start: p, count: size))
        }
        var i = 0
        repeat { if let s = at(i) { sets.append(s) }; i += 1 } while i < count
        return (sets, Int(length))
    }

    public func finish() {
        guard let s = session else { return }
        VTCompressionSessionCompleteFrames(s, untilPresentationTimeStamp: .invalid)
        VTCompressionSessionInvalidate(s)
        session = nil
    }
}
