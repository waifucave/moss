import Foundation
import VideoToolbox
import CoreMedia
import CoreVideo

/// VTDecompressionSession built from the in-band SPS and PPS of the Annex B stream. Output is BGRA.
public final class H264Decoder: @unchecked Sendable {
    public typealias Handler = (CVPixelBuffer, Int64, UInt64) -> Void
    private let handler: Handler
    private var session: VTDecompressionSession?
    private var format: CMVideoFormatDescription?
    private var sps: [UInt8] = []
    private var pps: [UInt8] = []
    private let lock = NSLock()
    public private(set) var errors = 0

    public init(handler: @escaping Handler) { self.handler = handler }

    /// Decodes one Annex B frame. False when it could not be decoded (no parameter sets yet, or an error).
    @discardableResult
    public func feed(_ annexB: [UInt8], index: Int64) -> Bool {
        lock.lock(); defer { lock.unlock() }
        let nals = AnnexB.split(annexB)
        for n in nals {
            let t = AnnexB.nalType(n)
            if t == 7 && n != sps { sps = n; rebuild() }
            if t == 8 && n != pps { pps = n; rebuild() }
        }
        let slices = nals.filter { let t = AnnexB.nalType($0); return t == 1 || t == 5 }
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
        guard !sps.isEmpty, !pps.isEmpty else { return }
        if let s = session { VTDecompressionSessionInvalidate(s); session = nil }
        var fd: CMVideoFormatDescription?
        let st: OSStatus = sps.withUnsafeBufferPointer { sp in
            pps.withUnsafeBufferPointer { pp in
                var ptrs: [UnsafePointer<UInt8>] = [sp.baseAddress!, pp.baseAddress!]
                var sizes: [Int] = [sps.count, pps.count]
                return CMVideoFormatDescriptionCreateFromH264ParameterSets(allocator: nil, parameterSetCount: 2,
                    parameterSetPointers: &ptrs, parameterSetSizes: &sizes, nalUnitHeaderLength: 4, formatDescriptionOut: &fd)
            }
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
