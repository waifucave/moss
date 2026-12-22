// Screen probe for a macOS runner. Reads what the image already allows and prints one
// `[screen] <runner> <row>=<value>` line per row. It never asks for any permission.
import Foundation
import CoreGraphics
import ApplicationServices
import ScreenCaptureKit
import VideoToolbox
import CoreMedia
import CoreVideo
import QuartzCore

let runner = ProcessInfo.processInfo.environment["SCREEN_RUNNER"] ?? "macos"
func out(_ row: String, _ value: String) {
    print("[screen] \(runner) \(row)=\(value)")
    fflush(stdout)
}

typealias Rows = [(String, String)]
final class Box: @unchecked Sendable { var v: Rows? }

/// Runs one row with its own time limit; a row that cannot run prints its reason.
func row(_ name: String, timeout: Double = 10, _ body: @escaping @Sendable () async -> Rows) {
    let sem = DispatchSemaphore(value: 0)
    let box = Box()
    Task.detached { box.v = await body(); sem.signal() }
    if sem.wait(timeout: .now() + timeout) == .timedOut {
        out(name, "can't run: timed out after \(Int(timeout)) s")
    } else {
        for (k, v) in box.v ?? [] { out(k, v) }
    }
}

func median(_ xs: [Double]) -> Double {
    let s = xs.sorted()
    return s.isEmpty ? 0 : s[s.count / 2]
}
func percentile(_ xs: [Double], _ p: Double) -> Double {
    let s = xs.sorted()
    return s.isEmpty ? 0 : s[min(s.count - 1, Int(Double(s.count) * p))]
}
func f1(_ x: Double) -> String { String(format: "%.1f", x) }

func nonBlack(_ img: CGImage) -> Bool {
    let w = img.width, h = img.height
    var data = [UInt8](repeating: 0, count: w * h * 4)
    let drawn = data.withUnsafeMutableBytes { p -> Bool in
        guard let ctx = CGContext(data: p.baseAddress, width: w, height: h, bitsPerComponent: 8,
                                  bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
        ctx.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
        return true
    }
    if !drawn { return false }
    var i = 0
    while i < data.count {
        if data[i] != 0 || data[i + 1] != 0 || data[i + 2] != 0 { return true }
        i += 4
    }
    return false
}

func mainDisplay() async throws -> SCDisplay? {
    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
    return content.displays.first(where: { $0.displayID == CGMainDisplayID() }) ?? content.displays.first
}

final class Sink: NSObject, SCStreamOutput, @unchecked Sendable {
    let lock = NSLock()
    var times: [Double] = []
    func stream(_ stream: SCStream, didOutputSampleBuffer sb: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, sb.isValid else { return }
        if let arr = CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
           let st = arr.first?[.status] as? Int, st != SCFrameStatus.complete.rawValue { return }
        lock.lock(); times.append(CACurrentMediaTime()); lock.unlock()
    }
}

func makeSession(width: Int, height: Int, requireHardware: Bool) -> (OSStatus, VTCompressionSession?) {
    var spec: [CFString: Any] = [kVTVideoEncoderSpecification_EnableLowLatencyRateControl: true]
    if requireHardware { spec[kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder] = true }
    var s: VTCompressionSession?
    let st = VTCompressionSessionCreate(allocator: nil, width: Int32(width), height: Int32(height),
                                        codecType: kCMVideoCodecType_H264,
                                        encoderSpecification: spec as CFDictionary,
                                        imageBufferAttributes: nil, compressedDataAllocator: nil,
                                        outputCallback: nil, refcon: nil, compressionSessionOut: &s)
    return (st, s)
}

func runAll() {
    // Display
    row("display") {
        var n: UInt32 = 0
        CGGetActiveDisplayList(0, nil, &n)
        let id = CGMainDisplayID()
        let sess = CGSessionCopyCurrentDictionary() as? [String: Any]
        var r: Rows = [
            ("display_count", "\(n)"),
            ("display_main_size", "\(CGDisplayPixelsWide(id))x\(CGDisplayPixelsHigh(id))"),
            ("gui_session", "\(sess != nil)"),
        ]
        if let s = sess {
            r.append(("session_on_console", "\((s["kCGSSessionOnConsoleKey"] as? Bool) ?? false)"))
            r.append(("session_login_done", "\((s["kCGSessionLoginDoneKey"] as? Bool) ?? false)"))
        }
        return r
    }

    // Capture access, preflight only (no request call exists in this file)
    row("preflight") { [("screen_capture_access", "\(CGPreflightScreenCaptureAccess())")] }

    // One frame
    row("frame") {
        do {
            guard let d = try await mainDisplay() else {
                return [("capture", "false"), ("capture_reason", "no display in shareable content")]
            }
            let cfg = SCStreamConfiguration()
            cfg.width = d.width; cfg.height = d.height
            let img = try await SCScreenshotManager.captureImage(
                contentFilter: SCContentFilter(display: d, excludingWindows: []), configuration: cfg)
            return [("capture", "true"), ("capture_width", "\(img.width)"),
                    ("capture_height", "\(img.height)"), ("capture_nonblack", "\(nonBlack(img))")]
        } catch {
            return [("capture", "false"), ("capture_reason", "\(error.localizedDescription)")]
        }
    }

    // Stream, 3 s at a 1/60 s minimum interval
    row("stream") {
        do {
            guard let d = try await mainDisplay() else { return [("stream", "false (no display)")] }
            let cfg = SCStreamConfiguration()
            cfg.width = d.width; cfg.height = d.height
            cfg.minimumFrameInterval = CMTime(value: 1, timescale: 60)
            let sink = Sink()
            let stream = SCStream(filter: SCContentFilter(display: d, excludingWindows: []),
                                  configuration: cfg, delegate: nil)
            try stream.addStreamOutput(sink, type: .screen, sampleHandlerQueue: DispatchQueue(label: "screen.sink"))
            try await stream.startCapture()
            try await Task.sleep(nanoseconds: 3_000_000_000)
            try await stream.stopCapture()
            sink.lock.lock(); let t = sink.times; sink.lock.unlock()
            var gaps: [Double] = []
            if t.count > 1 { for i in 1..<t.count { gaps.append((t[i] - t[i - 1]) * 1000) } }
            return [("stream_frames", "\(t.count)"),
                    ("stream_median_ms", gaps.isEmpty ? "n/a (fewer than 2 frames; an idle screen delivers only changes)" : f1(median(gaps)))]
        } catch {
            return [("stream_frames", "can't run: \(error.localizedDescription)")]
        }
    }

    // Input
    row("input") {
        let trusted = AXIsProcessTrusted()
        let target = CGPoint(x: 321, y: 234)
        if let ev = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: target, mouseButton: .left) {
            ev.post(tap: .cghidEventTap)
        }
        try? await Task.sleep(nanoseconds: 300_000_000)
        guard let loc = CGEvent(source: nil)?.location else {
            return [("ax_trusted", "\(trusted)"), ("input", "false (can't read the pointer back)")]
        }
        let ok = abs(loc.x - target.x) < 1 && abs(loc.y - target.y) < 1
        return [("ax_trusted", "\(trusted)"), ("input_location", "\(Int(loc.x)),\(Int(loc.y))"), ("input", "\(ok)")]
    }

    // VideoToolbox H.264 1920x1080, low-latency rate control, real time
    row("encode") {
        let w = 1920, h = 1080, frames = 120, inflight = 6
        let (st, maybe) = makeSession(width: w, height: h, requireHardware: false)
        guard st == noErr, let s = maybe else { return [("encode", "can't run: create status \(st)")] }
        defer { VTCompressionSessionInvalidate(s) }
        out("encode_stage", "created")
        VTSessionSetProperty(s, key: kVTCompressionPropertyKey_RealTime, value: kCFBooleanTrue)
        VTSessionSetProperty(s, key: kVTCompressionPropertyKey_AverageBitRate, value: NSNumber(value: 8_000_000))
        VTSessionSetProperty(s, key: kVTCompressionPropertyKey_ExpectedFrameRate, value: NSNumber(value: 60))
        VTSessionSetProperty(s, key: kVTCompressionPropertyKey_AllowFrameReordering, value: kCFBooleanFalse)
        VTCompressionSessionPrepareToEncodeFrames(s)
        out("encode_stage", "prepared")

        var hwv: CFTypeRef?
        let hst = withUnsafeMutablePointer(to: &hwv) {
            VTSessionCopyProperty(s, key: kVTCompressionPropertyKey_UsingHardwareAcceleratedVideoEncoder,
                                  allocator: nil, valueOut: $0)
        }
        let hw = hst == noErr ? "\((hwv as? NSNumber)?.boolValue ?? false)" : "unknown (status \(hst))"

        let attrs: [CFString: Any] = [kCVPixelBufferIOSurfacePropertiesKey: [String: Any]()]
        var ring: [CVPixelBuffer] = []
        for _ in 0..<inflight {
            var pb: CVPixelBuffer?
            CVPixelBufferCreate(nil, w, h, kCVPixelFormatType_32BGRA, attrs as CFDictionary, &pb)
            guard let b = pb else { return [("encode", "can't run: pixel buffer")] }
            ring.append(b)
        }
        out("encode_stage", "buffers")
        let slots = DispatchSemaphore(value: inflight)
        let lock = NSLock()
        var submit = [Double](repeating: 0, count: frames)
        var done = [Double](repeating: 0, count: frames)
        var failed: OSStatus = noErr
        for i in 0..<frames {
            slots.wait()
            let pb = ring[i % inflight]
            CVPixelBufferLockBaseAddress(pb, [])
            if let base = CVPixelBufferGetBaseAddress(pb) {
                let stride = CVPixelBufferGetBytesPerRow(pb)
                for y in 0..<h {
                    let p = (base + y * stride).assumingMemoryBound(to: UInt32.self)
                    let seed = UInt32(truncatingIfNeeded: i &* 40503 &+ y &* 2654435761)
                    for x in 0..<w { p[x] = seed &+ UInt32(x) &* 0x01010101 }
                }
            }
            CVPixelBufferUnlockBaseAddress(pb, [])
            if i == 0 { out("encode_stage", "first frame filled") }
            submit[i] = CACurrentMediaTime()
            let idx = i
            let e = VTCompressionSessionEncodeFrame(s, imageBuffer: pb,
                presentationTimeStamp: CMTime(value: Int64(i), timescale: 60),
                duration: CMTime(value: 1, timescale: 60), frameProperties: nil, infoFlagsOut: nil) { status, _, _ in
                lock.lock()
                done[idx] = CACurrentMediaTime()
                if status != noErr { failed = status }
                lock.unlock()
                slots.signal()
            }
            if e != noErr { return [("encode", "can't run: encode status \(e)")] }
        }
        out("encode_stage", "submitted")
        VTCompressionSessionCompleteFrames(s, untilPresentationTimeStamp: .invalid)
        for _ in 0..<inflight { slots.wait() }
        for _ in 0..<inflight { slots.signal() }   // a semaphore freed below its start value traps
        lock.lock(); let d = done; let f = failed; lock.unlock()
        if f != noErr { return [("encode", "can't run: frame status \(f)")] }
        var ms: [Double] = []
        for i in 0..<frames where d[i] > 0 { ms.append((d[i] - submit[i]) * 1000) }

        // Two more sessions: hardware demanded (does it prepare, what does it report), and the
        // same without low-latency rate control (does the hardware flag read there).
        var extra: Rows = []
        for (label, req, ll) in [("require_hw", true, true), ("plain", false, false)] {
            var spec: [CFString: Any] = [:]
            if ll { spec[kVTVideoEncoderSpecification_EnableLowLatencyRateControl] = true }
            if req { spec[kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder] = true }
            var t: VTCompressionSession?
            let cst = VTCompressionSessionCreate(allocator: nil, width: Int32(w), height: Int32(h),
                codecType: kCMVideoCodecType_H264, encoderSpecification: spec as CFDictionary,
                imageBufferAttributes: nil, compressedDataAllocator: nil, outputCallback: nil,
                refcon: nil, compressionSessionOut: &t)
            guard cst == noErr, let t = t else { extra.append(("encode_\(label)", "create status \(cst)")); continue }
            VTSessionSetProperty(t, key: kVTCompressionPropertyKey_RealTime, value: kCFBooleanTrue)
            let pst = VTCompressionSessionPrepareToEncodeFrames(t)
            var v: CFTypeRef?
            let qst = withUnsafeMutablePointer(to: &v) {
                VTSessionCopyProperty(t, key: kVTCompressionPropertyKey_UsingHardwareAcceleratedVideoEncoder, allocator: nil, valueOut: $0)
            }
            extra.append(("encode_\(label)", "prepare status \(pst), hw flag \(qst == noErr ? "\((v as? NSNumber)?.boolValue ?? false)" : "unknown (status \(qst))")"))
            VTCompressionSessionInvalidate(t)
        }
        return [("encode_hw", hw), ("encode_frames", "\(ms.count)"),
                ("encode_p50_ms", f1(percentile(ms, 0.5))), ("encode_p95_ms", f1(percentile(ms, 0.95))),
                ] + extra
    }
}

Thread.detachNewThread { runAll(); exit(0) }
dispatchMain()
