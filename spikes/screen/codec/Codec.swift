import CoreMedia
import CoreVideo
import Foundation
import VideoToolbox

// One encoder and its decoder, fed one picture at a time. The session is set up as `H264Encoder` in native/screen/macos does it; only the codec and
// the profile differ. A picture has to come out of the encoder, and out of the decoder, before the next goes in: what holds one back is counted.

func nowMs() -> Double { Double(DispatchTime.now().uptimeNanoseconds) / 1e6 }

struct Kind {
    let name: String
    let codec: CMVideoCodecType
    let profile: CFString
    var lowLatency = true
    var encoderID: String? = nil
    /// The helper sets DataRateLimits too: at most a second's bits in any second.
    var limit = true
}

let kinds: [String: Kind] = [
    "h264-base": Kind(name: "h264-base", codec: kCMVideoCodecType_H264, profile: kVTProfileLevel_H264_Baseline_AutoLevel),
    "h264-cbase": Kind(name: "h264-cbase", codec: kCMVideoCodecType_H264, profile: kVTProfileLevel_H264_ConstrainedBaseline_AutoLevel),
    "h264-main": Kind(name: "h264-main", codec: kCMVideoCodecType_H264, profile: kVTProfileLevel_H264_Main_AutoLevel),
    "h264-high": Kind(name: "h264-high", codec: kCMVideoCodecType_H264, profile: kVTProfileLevel_H264_High_AutoLevel),
    "h264-chigh": Kind(name: "h264-chigh", codec: kCMVideoCodecType_H264, profile: kVTProfileLevel_H264_ConstrainedHigh_AutoLevel),
    "h264-base-free": Kind(name: "h264-base-free", codec: kCMVideoCodecType_H264, profile: kVTProfileLevel_H264_Baseline_AutoLevel, limit: false),
    "h264-high-free": Kind(name: "h264-high-free", codec: kCMVideoCodecType_H264, profile: kVTProfileLevel_H264_High_AutoLevel, limit: false),
    "hevc": Kind(name: "hevc", codec: kCMVideoCodecType_HEVC, profile: kVTProfileLevel_HEVC_Main_AutoLevel),
]

struct Encoded {
    let sample: CMSampleBuffer
    let key: Bool
    let bytes: Int
    let ms: Double
}

enum Outcome { case picture(Encoded), dropped, held, failed(OSStatus) }

final class Encoder {
    let kind: Kind
    let fps: Int
    private(set) var session: VTCompressionSession
    private(set) var status: [String: OSStatus] = [:]
    private(set) var id = "unknown"
    private(set) var hardware = "unknown"

    init(_ kind: Kind, width: Int, height: Int, kbps: Int, fps: Int) throws {
        self.kind = kind
        self.fps = fps
        var spec: [CFString: Any] = [:]
        if kind.lowLatency { spec[kVTVideoEncoderSpecification_EnableLowLatencyRateControl] = true }
        if let id = kind.encoderID { spec[kVTVideoEncoderSpecification_EncoderID] = id }
        var s: VTCompressionSession?
        let st = VTCompressionSessionCreate(allocator: nil, width: Int32(width), height: Int32(height), codecType: kind.codec,
                                            encoderSpecification: spec as CFDictionary, imageBufferAttributes: nil, compressedDataAllocator: nil,
                                            outputCallback: nil, refcon: nil, compressionSessionOut: &s)
        guard st == noErr, let made = s else { throw NSError(domain: "VTCompressionSessionCreate", code: Int(st)) }
        session = made
        func set(_ name: String, _ key: CFString, _ value: CFTypeRef) { status[name] = VTSessionSetProperty(made, key: key, value: value) }
        set("real_time", kVTCompressionPropertyKey_RealTime, kCFBooleanTrue)
        set("no_reordering", kVTCompressionPropertyKey_AllowFrameReordering, kCFBooleanFalse)
        set("profile", kVTCompressionPropertyKey_ProfileLevel, kind.profile)
        set("frame_rate", kVTCompressionPropertyKey_ExpectedFrameRate, NSNumber(value: fps))
        setBitrate(kbps)
        set("endless_gop", kVTCompressionPropertyKey_MaxKeyFrameInterval, NSNumber(value: Int32.max))
        status["prepare"] = VTCompressionSessionPrepareToEncodeFrames(made)
        func read(_ key: CFString) -> String {
            var v: CFTypeRef?
            let q = withUnsafeMutablePointer(to: &v) { VTSessionCopyProperty(made, key: key, allocator: nil, valueOut: $0) }
            return q == noErr ? "\(v.map { "\($0)" } ?? "nil")" : "status \(q)"
        }
        id = read(kVTCompressionPropertyKey_EncoderID)
        hardware = read(kVTCompressionPropertyKey_UsingHardwareAcceleratedVideoEncoder)
    }

    func setBitrate(_ kbps: Int) {
        status["bitrate"] = VTSessionSetProperty(session, key: kVTCompressionPropertyKey_AverageBitRate, value: NSNumber(value: kbps * 1000))
        if kind.limit { status["data_rate_limit"] = VTSessionSetProperty(session, key: kVTCompressionPropertyKey_DataRateLimits, value: [NSNumber(value: kbps * 1000 / 8), NSNumber(value: 1)] as CFArray) }
    }

    func encode(_ pb: CVPixelBuffer, atUs us: Int64, key: Bool) -> Outcome {
        let sem = DispatchSemaphore(value: 0)
        final class Box: @unchecked Sendable { var status: OSStatus = 0; var flags = VTEncodeInfoFlags(); var sample: CMSampleBuffer?; var at = 0.0 }
        let box = Box()
        let began = nowMs()
        let props: CFDictionary? = key ? ([kVTEncodeFrameOptionKey_ForceKeyFrame: true] as CFDictionary) : nil
        let st = VTCompressionSessionEncodeFrame(session, imageBuffer: pb, presentationTimeStamp: CMTime(value: us, timescale: 1_000_000),
                                                 duration: CMTime(value: 1, timescale: CMTimeScale(fps)), frameProperties: props, infoFlagsOut: nil) { s, flags, sb in
            box.at = nowMs(); box.status = s; box.flags = flags; box.sample = sb
            sem.signal()
        }
        if st != noErr { return .failed(st) }
        // No picture is pushed out (CompleteFrames): one that waits for the next is a delay, and is said.
        if sem.wait(timeout: .now() + 2) == .timedOut { return .held }
        if box.status != noErr { return .failed(box.status) }
        guard let sb = box.sample, let fd = CMSampleBufferGetFormatDescription(sb) else { return .dropped }
        let atts = CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[CFString: Any]]
        let isKey = !((atts?.first?[kCMSampleAttachmentKey_NotSync] as? Bool) ?? false)
        var bytes = CMSampleBufferGetTotalSampleSize(sb)
        // The parameter sets go in band before a keyframe, each with a start code of four bytes.
        if isKey { bytes += parameterSets(fd).reduce(0) { $0 + $1.count + 4 } }
        return .picture(Encoded(sample: sb, key: isKey, bytes: bytes, ms: box.at - began))
    }

    func finish() {
        VTCompressionSessionCompleteFrames(session, untilPresentationTimeStamp: .invalid)
        VTCompressionSessionInvalidate(session)
    }
}

func parameterSets(_ fd: CMFormatDescription) -> [[UInt8]] {
    let hevc = CMFormatDescriptionGetMediaSubType(fd) == kCMVideoCodecType_HEVC
    var out: [[UInt8]] = [], count = 0, i = 0
    repeat {
        var p: UnsafePointer<UInt8>?, size = 0
        let st = hevc
            ? CMVideoFormatDescriptionGetHEVCParameterSetAtIndex(fd, parameterSetIndex: i, parameterSetPointerOut: &p, parameterSetSizeOut: &size, parameterSetCountOut: &count, nalUnitHeaderLengthOut: nil)
            : CMVideoFormatDescriptionGetH264ParameterSetAtIndex(fd, parameterSetIndex: i, parameterSetPointerOut: &p, parameterSetSizeOut: &size, parameterSetCountOut: &count, nalUnitHeaderLengthOut: nil)
        guard st == noErr, let p else { break }
        out.append(Array(UnsafeBufferPointer(start: p, count: size)))
        i += 1
    } while i < count
    return out
}

final class Decoder {
    private var session: VTDecompressionSession?
    private var format: CMFormatDescription?
    private(set) var hardware = "unknown"
    private(set) var held = 0
    private(set) var errors = 0

    /// The picture, and the time it took; nil when none came out before the next one is due.
    func decode(_ sample: CMSampleBuffer) -> (CVPixelBuffer, Double)? {
        guard let fd = CMSampleBufferGetFormatDescription(sample) else { errors += 1; return nil }
        if session == nil || format.map({ !CMFormatDescriptionEqual($0, otherFormatDescription: fd) }) == true {
            if let s = session, VTDecompressionSessionCanAcceptFormatDescription(s, formatDescription: fd) { format = fd } else {
                if let s = session { VTDecompressionSessionInvalidate(s) }
                session = nil
                let attrs: [CFString: Any] = [kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange, kCVPixelBufferIOSurfacePropertiesKey: [CFString: Any]()]
                var s: VTDecompressionSession?
                let st = VTDecompressionSessionCreate(allocator: nil, formatDescription: fd, decoderSpecification: nil, imageBufferAttributes: attrs as CFDictionary, outputCallback: nil, decompressionSessionOut: &s)
                guard st == noErr, let made = s else { errors += 1; hardware = "can't create: \(st)"; return nil }
                session = made
                format = fd
                var v: CFTypeRef?
                let q = withUnsafeMutablePointer(to: &v) { VTSessionCopyProperty(made, key: kVTDecompressionPropertyKey_UsingHardwareAcceleratedVideoDecoder, allocator: nil, valueOut: $0) }
                hardware = q == noErr ? "\(v.map { "\($0)" } ?? "nil")" : "status \(q)"
            }
        }
        guard let s = session else { return nil }
        final class Box: @unchecked Sendable { var image: CVPixelBuffer?; var at = 0.0 }
        let box = Box(), sem = DispatchSemaphore(value: 0)
        let began = nowMs()
        let st = VTDecompressionSessionDecodeFrame(s, sampleBuffer: sample, flags: [._EnableAsynchronousDecompression], infoFlagsOut: nil) { status, _, image, _, _ in
            box.at = nowMs(); box.image = status == noErr ? image : nil
            sem.signal()
        }
        if st != noErr { errors += 1; return nil }
        if sem.wait(timeout: .now() + 2) == .timedOut { held += 1; return nil }
        guard let image = box.image else { errors += 1; return nil }
        return (image, box.at - began)
    }

    func finish() { if let s = session { VTDecompressionSessionInvalidate(s) }; session = nil }
}
