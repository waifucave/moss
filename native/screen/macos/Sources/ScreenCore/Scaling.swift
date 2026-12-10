import Foundation

/// The size of the picture the helper captures and encodes when the engine asks for less than the display's own pixels
/// (a narrow link: `scale`, a factor from 0.25 to 1, and/or `maxWidth`, in pixels). The aspect ratio is kept, both sides
/// are even and at least 64, and a picture is never made larger than the display's.
public enum OutputSize {
    public static func fit(pixelWidth: Int, pixelHeight: Int, scale: Double?, maxWidth: Int?) -> (width: Int, height: Int) {
        var factor = min(1.0, max(0.25, scale ?? 1.0))
        if let m = maxWidth, m > 0, pixelWidth > 0 { factor = min(factor, Double(m) / Double(pixelWidth)) }
        factor = max(factor, 0.0)
        var w = Int((Double(pixelWidth) * factor).rounded(.down)) & ~1
        var h = Int((Double(pixelHeight) * factor).rounded(.down)) & ~1
        // Not below 64 on a side (an encoder's floor), and never above the display's own even size.
        let maxW = pixelWidth & ~1, maxH = pixelHeight & ~1
        if w < 64 || h < 64 {
            let up = 64.0 / Double(max(1, min(pixelWidth, pixelHeight)))
            w = Int((Double(pixelWidth) * up).rounded(.up)) & ~1
            h = Int((Double(pixelHeight) * up).rounded(.up)) & ~1
        }
        return (min(w, maxW), min(h, maxH))
    }
}

/// Holds the stream to a frame rate by skipping captured pictures before they are encoded (a skipped picture is never
/// encoded, so no keyframe is needed after it). Time is passed in (nanoseconds).
public struct FrameGate {
    public private(set) var fps: Int
    private var lastNs: UInt64 = 0
    private var started = false

    public init(fps: Int) { self.fps = max(1, fps) }

    public mutating func setFps(_ v: Int) { fps = max(1, v) }

    /// Whether the picture that arrived at `nowNs` is taken. The first is; one is taken when at least 90% of the interval has passed.
    public mutating func take(nowNs: UInt64) -> Bool {
        let interval = UInt64(1_000_000_000 / Double(fps) * 0.9)
        if started, nowNs &- lastNs < interval { return false }
        started = true
        lastNs = nowNs
        return true
    }
}
