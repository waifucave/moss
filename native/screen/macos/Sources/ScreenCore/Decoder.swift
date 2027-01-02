import Foundation
import VideoToolbox
import CoreMedia
import CoreVideo

/// VTDecompressionSession built from the in-band parameter sets of the Annex B stream, H.264 or HEVC (which one the sets say themselves: an HEVC keyframe
/// begins with a VPS, 0x40, and no H.264 unit does). Output is BGRA.
public final class VideoDecoder: @unchecked Sendable {
    public typealias Handler = (CVPixelBuffer, Int64, UInt64) -> Void
    private let handler: Handler
    private var session: VTDecompressionSession?
    private var format: CMVideoFormatDescription?
    private var sets: [[UInt8]] = []
    private var codec = VideoCodec.h264
    private let lock = NSLock()
    public private(set) var errors = 0

    public init(handler: @escaping Handler) { self.handler = handler }

    /// Decodes one Annex B frame. False when it could not be decoded (no parameter sets yet, or an error).
    @discardableResult
    public func feed(_ annexB: [UInt8], index: Int64) -> Bool {
        lock.lock(); defer { lock.unlock() }
        let nals = AnnexB.split(annexB)
        if let first = nals.first, first[0] == 0x40 || AnnexB.nalType(first) == 7 { codec = first[0] == 0x40 ? .hevc : .h264 }
        let came = nals.filter(codec.isParameterSet)
        if !came.isEmpty, came != sets { sets = came; rebuild() }
        let slices = nals.filter { codec == .hevc ? VideoCodec.hevcType($0) < 32 : [1, 5].contains(AnnexB.nalType($0)) }
        if slices.isEmpty { return true }
        guard let s = session, let fd = format else { errors += 1; return false }
        let avcc = AnnexB.toAVCC(slices)
        var bb: CMBlockBuffer?
        guard CMBlockBufferCreateWithMemoryBlock(allocator: nil, memoryBlock: nil, blockLength: avcc.count, blockAllocator: nil,
                                                 customBlockSource: nil, offsetToData: 0, dataLength: avcc.count, flags: 0,
                                                 blockBufferOut: &bb) == noErr, let block = bb else { errors += 1; return false }
        let copied = avcc.withUnsafeBytes {
            CMBlockBufferReplaceDataBytes(with: $0.baseAddress!, blockBuffer: block, offsetIntoDestination: 0, dataLength: avcc.count)
        }
        guard copied == noErr else { errors += 1; return false }
        var timing = CMSampleTimingInfo(duration: .invalid, presentationTimeStamp: CMTime(value: index, timescale: 60), decodeTimeStamp: .invalid)
        var size = avcc.count
        var sb: CMSampleBuffer?
        guard CMSampleBufferCreateReady(allocator: nil, dataBuffer: block, formatDescription: fd, sampleCount: 1,
                                        sampleTimingEntryCount: 1, sampleTimingArray: &timing, sampleSizeEntryCount: 1,
                                        sampleSizeArray: &size, sampleBufferOut: &sb) == noErr, let sample = sb else { errors += 1; return false }
        let h = handler
        let st = VTDecompressionSessionDecodeFrame(s, sampleBuffer: sample, flags: [._EnableAsynchronousDecompression],
                                                   infoFlagsOut: nil) { status, _, image, pts, _ in
            if status == noErr, let image = image { h(image, pts.value, Clock.nowNs()) }
        }
        if st != noErr { errors += 1; return false }
        return true
    }

    private func rebuild() {
        if let s = session { VTDecompressionSessionInvalidate(s); session = nil }
        var fd: CMVideoFormatDescription?
        // The sets one after another in one piece of memory that stands still meanwhile.
        let sizes = sets.map(\.count)
        let st: OSStatus = sets.flatMap { $0 }.withUnsafeBufferPointer { all in
            var at = 0
            let ptrs: [UnsafePointer<UInt8>] = sizes.map { n in defer { at += n }; return all.baseAddress! + at }
            return codec == .hevc
                ? CMVideoFormatDescriptionCreateFromHEVCParameterSets(allocator: nil, parameterSetCount: ptrs.count, parameterSetPointers: ptrs, parameterSetSizes: sizes,
                                                                      nalUnitHeaderLength: 4, extensions: nil, formatDescriptionOut: &fd)
                : CMVideoFormatDescriptionCreateFromH264ParameterSets(allocator: nil, parameterSetCount: ptrs.count, parameterSetPointers: ptrs, parameterSetSizes: sizes,
                                                                      nalUnitHeaderLength: 4, formatDescriptionOut: &fd)
        }
        guard st == noErr, let desc = fd else { errors += 1; return }
        let attrs: [CFString: Any] = [kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_32BGRA]
        var s: VTDecompressionSession?
        let cst = VTDecompressionSessionCreate(allocator: nil, formatDescription: desc, decoderSpecification: nil,
                                               imageBufferAttributes: attrs as CFDictionary, outputCallback: nil,
                                               decompressionSessionOut: &s)
        guard cst == noErr, let sess = s else { errors += 1; return }
        VTSessionSetProperty(sess, key: kVTDecompressionPropertyKey_RealTime, value: kCFBooleanTrue)
        format = desc
        session = sess
    }

    public func finish() {
        lock.lock(); defer { lock.unlock() }
        if let s = session {
            VTDecompressionSessionWaitForAsynchronousFrames(s)
            VTDecompressionSessionInvalidate(s)
        }
        session = nil
    }
}
