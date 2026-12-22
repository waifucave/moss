import Foundation
import CoreGraphics
import CoreVideo
import ImageIO
import VideoToolbox
import UniformTypeIdentifiers

/// A whole picture as JPEG, for a link too narrow for video (a relayed one, about 92 KB/s). Each picture stands alone:
/// the stream carries it as a frame of the browser stream's `jpeg` codec, which is always a keyframe.
public enum StillEncoder {
    /// The pixel buffer as JPEG bytes at `quality` (0 to 1), or nil when it can't be made.
    public static func jpeg(_ pb: CVPixelBuffer, quality: Double) -> [UInt8]? {
        var image: CGImage?
        guard VTCreateCGImageFromCVPixelBuffer(pb, options: nil, imageOut: &image) == noErr, let cg = image else { return nil }
        let data = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        let opts: [CFString: Any] = [kCGImageDestinationLossyCompressionQuality: max(0.05, min(1.0, quality))]
        CGImageDestinationAddImage(dest, cg, opts as CFDictionary)
        guard CGImageDestinationFinalize(dest) else { return nil }
        return [UInt8](data as Data)
    }
}

/// When a stills stream sends its next picture. A picture goes when the screen changed since the last one and at least one
/// interval has passed (`fps`, 0.2 to 2 a second), or when `refreshMs` has passed with nothing sent (so a view that went
/// stale is refreshed). Time is passed in (milliseconds).
public struct StillsPlan {
    public static let minFps = 0.2
    public static let maxFps = 2.0
    public static let defaultFps = 1.0
    public static let refreshMs = 5000.0

    public let intervalMs: Double
    private var lastSentMs: Double
    private var changed = false

    public init(fps: Double?, nowMs: Double) {
        let f = max(Self.minFps, min(Self.maxFps, fps ?? Self.defaultFps))
        intervalMs = 1000 / f
        lastSentMs = nowMs - 1e9 // the first picture goes at once
    }

    /// The screen changed (a picture arrived from the capture).
    public mutating func markChanged() { changed = true }
    /// Send the next picture even if the screen didn't change (a keyframe was asked for).
    public mutating func forceNext() { changed = true; lastSentMs = -1e12 }

    /// Whether a picture should go now.
    public func due(nowMs: Double) -> Bool {
        guard nowMs - lastSentMs >= intervalMs else { return false }
        guard changed || nowMs - lastSentMs >= Self.refreshMs else { return false }
        return true
    }

    /// The change this picture shows is taken: a change that arrives while it is made still counts for the next one.
    public mutating func consumeChange() { changed = false }

    /// A picture went. One that did not (the window was full, the encoder failed) is `markChanged()` again, and the plan stays due.
    public mutating func sent(nowMs: Double) { lastSentMs = nowMs }
}
