import Foundation
import AppKit
import ScreenCaptureKit
import CoreMedia
import CoreVideo

public enum CaptureError: Error { case noDisplay }

/// The word MOSS's apps give about their windows (`LeftOut.word`), for one that waits for it. macOS hands it over on the main thread's run loop, so a
/// program that wants it has to run one.
final class WindowsWord: @unchecked Sendable {
    private let said = DispatchSemaphore(value: 0)
    private var token: NSObjectProtocol?

    init() {
        token = DistributedNotificationCenter.default().addObserver(forName: LeftOut.word, object: nil, queue: nil) { [said] _ in said.signal() }
    }
    deinit { if let t = token { DistributedNotificationCenter.default().removeObserver(t) } }

    /// Whether it came within that time; several that came together are one.
    func wait(seconds: Double) -> Bool {
        guard said.wait(timeout: .now() + seconds) == .success else { return false }
        while said.wait(timeout: .now()) == .success {}
        return true
    }
}

public struct CursorInfo {
    public var x: Double
    public var y: Double
    public var shape: String
}

/// The cursor is not in the captured frame; its position and shape are read on their own.
public enum CursorProbe {
    public static func current() -> CursorInfo {
        let loc = CGEvent(source: nil)?.location ?? .zero
        var shape = "unknown"
        if let c = NSCursor.currentSystem {
            let known: [(String, NSCursor)] = [("arrow", .arrow), ("iBeam", .iBeam), ("pointingHand", .pointingHand),
                                               ("crosshair", .crosshair), ("openHand", .openHand), ("closedHand", .closedHand),
                                               ("resizeLeftRight", .resizeLeftRight), ("resizeUpDown", .resizeUpDown)]
            shape = known.first(where: { $0.1 == c })?.0 ?? "other \(Int(c.image.size.width))x\(Int(c.image.size.height))"
        }
        return CursorInfo(x: Double(loc.x), y: Double(loc.y), shape: shape)
    }
}

/// An SCStream of the main display: 420v, a 1/60 s minimum interval, no cursor in the frame,
/// and frames with no dirty rectangles skipped (and counted).
public final class ScreenCapture: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    public typealias Handler = (CVPixelBuffer, UInt64) -> Void
    private var stream: SCStream?
    private var handler: Handler?
    private let lock = NSLock()
    private var _delivered = 0
    private var _skipped = 0
    private var _first = true
    private var _lastDirty = ""
    private var _statuses: [Int: Int] = [:]
    private var _noInfo = 0
    private var _refilters = 0

    public var delivered: Int { lock.lock(); defer { lock.unlock() }; return _delivered }
    /// What the last frame said it changed: the number of rectangles and their union, in pixels.
    public var lastDirty: String { lock.lock(); defer { lock.unlock() }; return _lastDirty }
    /// Frame statuses seen so far (SCFrameStatus raw values: 0 complete, 1 idle, 2 blank, 3 suspended, 4 started, 5 stopped),
    /// and how many sample buffers carried no readable frame info at all.
    public var statusCounts: String {
        lock.lock(); defer { lock.unlock() }
        return _statuses.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value)" }.joined(separator: ",") + " noInfo=\(_noInfo)"
    }
    /// How often the filter was made again while the stream ran.
    public var refilters: Int { lock.lock(); defer { lock.unlock() }; return _refilters }
    public var skippedEmpty: Int { lock.lock(); defer { lock.unlock() }; return _skipped }

    /// Called, once per failure, when the system ends the stream on its own (a display unplugged, a sleep, an error in ScreenCaptureKit).
    /// Not called for a `stop()`.
    public var onFailure: ((Error) -> Void)?

    public override init() { super.init() }

    /// What the delegate does with a stream that ended by itself.
    public func failed(_ error: Error) {
        lock.lock()
        let f = onFailure
        lock.unlock()
        f?(error)
    }

    /// Starts the stream; returns the picture size in pixels. `size` asks for a smaller picture than the display's own
    /// (ScreenCaptureKit scales it), both sides even.
    public func start(displayID: CGDirectDisplayID? = nil, fps: Int = 60, queueDepth: Int = 4, size: (width: Int, height: Int)? = nil, handler: @escaping Handler) async throws -> (width: Int, height: Int) {
        // Heard from before the first look on, so no word falls between the two.
        let word = WindowsWord()
        let content = try await ScreenCapture.windows()
        guard let d = content.displays.first(where: { $0.displayID == (displayID ?? CGMainDisplayID()) }) ?? (displayID == nil ? content.displays.first : nil) else {
            throw CaptureError.noDisplay
        }
        let w = (size?.width ?? CGDisplayPixelsWide(d.displayID)) & ~1
        let h = (size?.height ?? CGDisplayPixelsHigh(d.displayID)) & ~1
        let cfg = SCStreamConfiguration()
        cfg.width = w
        cfg.height = h
        cfg.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
        cfg.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(fps))
        cfg.queueDepth = max(3, min(5, queueDepth))
        cfg.showsCursor = false
        self.handler = handler
        // MOSS's own windows that asked to be left out, as they are now; `follow` keeps to them while the stream runs.
        let out = LeftOut.now(), excluded = content.windows.filter { out.contains($0.windowID) }
        let s = SCStream(filter: SCContentFilter(display: d, excludingWindows: excluded), configuration: cfg, delegate: self)
        try s.addStreamOutput(self, type: .screen, sampleHandlerQueue: DispatchQueue(label: "screen.capture", autoreleaseFrequency: .workItem))
        try await s.startCapture()
        // Nobody waited for it: it isn't left running.
        if takeOrLeave(s) { try? await s.stopCapture(); throw CancellationError() }
        follow(s, display: d.displayID, word: word, leaving: FilterInForce(wanted: out, found: Set(excluded.map(\.windowID))))
        return (w, h)
    }

    /// Those not on the screen count too: one that is made and not shown yet is known before it is seen.
    private static func windows() async throws -> SCShareableContent {
        try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
    }

    /// Such a window that comes, goes or changes its mind while the stream runs: looked for when MOSS's apps say so, and once a second whatever they say.
    /// The list alone decides, so a word for nothing, or a window that only moved, changes nothing.
    private func follow(_ s: SCStream, display: CGDirectDisplayID, word: WindowsWord, leaving first: FilterInForce) {
        let t = Thread { [weak self] in
            var times = LookTimes(), filter = first
            while true {
                let said = word.wait(seconds: times.wait)
                guard let self, self.runs(s) else { return }
                times.looked(onWord: said)
                autoreleasepool {
                    let out = LeftOut.now()
                    if filter.stands(for: out), !(filter.young && times.atRest) { return }
                    guard let found = try? Blocking.run(seconds: 3, { () -> Set<CGWindowID>? in
                        let content = try await ScreenCapture.windows()
                        guard let d = content.displays.first(where: { $0.displayID == display }) else { return nil }
                        let excluded = content.windows.filter { out.contains($0.windowID) }
                        try await s.updateContentFilter(SCContentFilter(display: d, excludingWindows: excluded))
                        return Set(excluded.map(\.windowID))
                    }) else { return }
                    filter.made(wanted: out, found: found)
                    if filter.young, times.atRest { times.onceMore() }
                    self.lock.lock(); self._refilters += 1; self.lock.unlock()
                }
            }
        }
        t.name = "screen.leftout"
        t.start()
    }
    private func runs(_ s: SCStream) -> Bool {
        lock.lock(); defer { lock.unlock() }
        return stream === s && !left
    }

    private func takeOrLeave(_ s: SCStream) -> Bool {
        lock.lock(); defer { lock.unlock() }
        if !left { stream = s }
        return left
    }

    /// Its start or stop took too long and is no longer waited for: nothing of it is used any more, and a stream that still starts is stopped.
    public func leave() {
        lock.lock(); left = true; let s = stream; stream = nil; handler = nil; lock.unlock()
        if let s = s { Task.detached { try? await s.stopCapture() } }
    }
    private var left = false

    public func stop() async {
        if let s = stream { try? await s.stopCapture() }
        stream = nil
        handler = nil
    }

    public func stream(_ stream: SCStream, didOutputSampleBuffer sb: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, sb.isValid else { return }
        let arrived = Clock.nowNs()
        var dirty: Int? = nil
        if let arr = CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
           let info = arr.first {
            if let st = info[.status] as? Int {
                lock.lock(); _statuses[st, default: 0] += 1; lock.unlock()
                if st != SCFrameStatus.complete.rawValue { return }
            }
            if let rects = info[.dirtyRects] as? [Any] {
                dirty = rects.count
                var union = CGRect.null
                for r in rects {
                    if let d = r as? NSDictionary, let rect = CGRect(dictionaryRepresentation: d as CFDictionary) { union = union.union(rect) }
                    else if let v = r as? NSValue { union = union.union(v.rectValue) }
                }
                let desc = union.isNull ? "n=\(rects.count)" : "n=\(rects.count) union=\(Int(union.minX)),\(Int(union.minY)) \(Int(union.width))x\(Int(union.height))"
                lock.lock(); _lastDirty = desc; lock.unlock()
            }
        }
        if CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]] == nil {
            lock.lock(); _noInfo += 1; lock.unlock()
        }
        guard let pb = CMSampleBufferGetImageBuffer(sb) else { return }
        lock.lock()
        let first = _first
        _first = false
        if dirty == 0 && !first {
            _skipped += 1
            lock.unlock()
            return
        }
        _delivered += 1
        lock.unlock()
        handler?(pb, arrived)
    }

    public func stream(_ stream: SCStream, didStopWithError error: Error) { failed(error) }
}
