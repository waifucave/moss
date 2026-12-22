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
    /// The sequence parameter set, on keyframes.
    public let sps: [UInt8]?

    /// "avc1.PPCCLL" from the SPS, as a receiver's decoder wants it.
    public var codecString: String? {
        guard let s = sps, s.count >= 4 else { return nil }
        return String(format: "avc1.%02X%02X%02X", s[1], s[2], s[3])
    }
}

public struct EncoderInfo {
    public let id: String
    public let name: String
    public let codec: String
    public let hardware: Bool
}

/// VideoToolbox H.264 in the low-latency session: real time, no frame reordering, a CBR-like
/// average bitrate, an endless GOP, and a keyframe whenever one is asked for. Output is Annex B
/// with SPS and PPS in band before each keyframe.
public final class H264Encoder: @unchecked Sendable {
    public var onFrame: ((EncodedFrame) -> Void)?
    /// A submitted picture that came out as no frame (the encoder failed on it): its index, so what was kept for it can go.
    public var onDropped: ((Int64) -> Void)?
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

    public init(width: Int, height: Int, bitrate: Int, fps: Int = 60, encoderID wanted: String? = nil, lowLatency: Bool = true) throws {
        self.fps = fps
        var spec: [CFString: Any] = [:]
        if lowLatency { spec[kVTVideoEncoderSpecification_EnableLowLatencyRateControl] = true }
        if let id = wanted { spec[kVTVideoEncoderSpecification_EncoderID] = id }
        var s: VTCompressionSession?
        let st = VTCompressionSessionCreate(allocator: nil, width: Int32(width), height: Int32(height),
                                            codecType: kCMVideoCodecType_H264, encoderSpecification: spec as CFDictionary,
                                            imageBufferAttributes: nil, compressedDataAllocator: nil,
                                            outputCallback: nil, refcon: nil, compressionSessionOut: &s)
        guard st == noErr, let sess = s else { throw CodecError.status("create", st) }
        session = sess
        func set(_ name: String, _ key: CFString, _ value: CFTypeRef) {
            propertyStatus[name] = VTSessionSetProperty(sess, key: key, value: value)
        }
        set("real_time", kVTCompressionPropertyKey_RealTime, kCFBooleanTrue)
        set("no_reordering", kVTCompressionPropertyKey_AllowFrameReordering, kCFBooleanFalse)
        set("profile", kVTCompressionPropertyKey_ProfileLevel, kVTProfileLevel_H264_Baseline_AutoLevel)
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
    }

    /// Changes the average bitrate (and the matching data-rate limit) of the running session.
    @discardableResult
    public func setBitrate(kbps: Int) -> OSStatus {
        guard let s = session else { return -1 }
        let bps = kbps * 1000
        let a = VTSessionSetProperty(s, key: kVTCompressionPropertyKey_AverageBitRate, value: NSNumber(value: bps))
        _ = VTSessionSetProperty(s, key: kVTCompressionPropertyKey_DataRateLimits, value: [NSNumber(value: bps / 8), NSNumber(value: 1)] as CFArray)
        return a
    }

    /// The H.264 encoders VideoToolbox lists on this machine.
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
              let bb = CMSampleBufferGetDataBuffer(sb) else { onDropped?(index); return }
        let atts = CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[CFString: Any]]
        let notSync = (atts?.first?[kCMSampleAttachmentKey_NotSync] as? Bool) ?? false
        let key = !notSync

        var avcc = [UInt8](repeating: 0, count: CMBlockBufferGetDataLength(bb))
        if CMBlockBufferCopyDataBytes(bb, atOffset: 0, dataLength: avcc.count, destination: &avcc) != noErr { onDropped?(index); return }
        var nalLen: Int32 = 4
        var spsPtr: UnsafePointer<UInt8>?, spsSize = 0
        var ppsPtr: UnsafePointer<UInt8>?, ppsSize = 0
        var count = 0
        _ = CMVideoFormatDescriptionGetH264ParameterSetAtIndex(fd, parameterSetIndex: 0, parameterSetPointerOut: &spsPtr,
                                                               parameterSetSizeOut: &spsSize, parameterSetCountOut: &count, nalUnitHeaderLengthOut: &nalLen)
        _ = CMVideoFormatDescriptionGetH264ParameterSetAtIndex(fd, parameterSetIndex: 1, parameterSetPointerOut: &ppsPtr,
                                                               parameterSetSizeOut: &ppsSize, parameterSetCountOut: nil, nalUnitHeaderLengthOut: nil)
        guard let nals = AnnexB.fromAVCC(avcc, lengthSize: Int(nalLen)) else { onDropped?(index); return }
        var sps: [UInt8]? = nil, pps: [UInt8]? = nil
        if let p = spsPtr { sps = Array(UnsafeBufferPointer(start: p, count: spsSize)) }
        if let p = ppsPtr { pps = Array(UnsafeBufferPointer(start: p, count: ppsSize)) }
        let bytes = AnnexB.frame(nals: nals, keyframe: key, sps: sps, pps: pps)
        onFrame?(EncodedFrame(bytes: bytes, keyframe: key, index: index, submittedNs: sub, doneNs: done, sps: key ? sps : nil))
    }

    public func finish() {
        guard let s = session else { return }
        VTCompressionSessionCompleteFrames(s, untilPresentationTimeStamp: .invalid)
        VTCompressionSessionInvalidate(s)
        session = nil
    }
}
