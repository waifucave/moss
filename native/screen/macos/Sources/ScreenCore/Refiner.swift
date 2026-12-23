import Foundation

/// A screen that stands still gives no more pictures, and the last one may have been encoded for a narrow link while everything moved: a page of text
/// at 600 kbit/s is unreadable in its first picture, and the encoder may leave a picture out altogether. So the last picture is encoded again until it
/// is sharp, whenever nothing else is on its way: at a higher bitrate for that while, and within what the bitrate allows on average.
/// Time is passed in.
public struct Refiner {
    /// The screen has stood still this long.
    public static let stillMs = 200.0
    /// The bitrate the encoder gets meanwhile.
    public static let kbps = 4000
    /// The bytes that make a picture sharp, for each of its pixels; measured on a page of text (28 dB after 0.17, 32 after 0.25).
    static let bytesAPixel = 0.25
    /// Pictures in a row this small say nothing more is to be gained.
    static let nothingBytes = 400
    static let nothingRun = 20

    private var pictureMs = 0.0
    private var left = 0
    private var small = 0
    private var owed = false
    private var credit = 0.0
    private var creditMs = 0.0
    private let pixels: Int
    public private(set) var on = false

    public init(pixels: Int) { self.pixels = pixels }

    /// The screen changed. True when the encoder must have its own bitrate back.
    public mutating func onPicture(nowMs: Double) -> Bool {
        pictureMs = nowMs
        left = Int(Double(pixels) * Refiner.bytesAPixel)
        small = 0
        defer { on = false }
        return on
    }

    /// The encoder gave nothing for a picture: what the viewer has is older than the screen.
    public mutating func onLeftOut() { owed = true }

    /// An encoded picture went out, at a stream that may take `kbps` on average.
    public mutating func onSent(bytes: Int, kbps: Int, nowMs: Double) {
        fill(kbps, nowMs)
        credit -= Double(bytes)
        owed = false
        left -= bytes
        small = bytes < Refiner.nothingBytes ? small + 1 : 0
    }

    /// Whether the last picture is to be encoded again now. `idle`: nothing is in the encoder or on its way to the viewer.
    public mutating func due(idle: Bool, kbps: Int, nowMs: Double) -> Bool {
        fill(kbps, nowMs)
        guard idle, pictureMs > 0, nowMs - pictureMs >= Refiner.stillMs, owed || (left > 0 && small < Refiner.nothingRun && credit > 0) else { return false }
        on = true
        return true
    }

    /// The sharpening is over: the encoder gets its own bitrate back. True once.
    public mutating func finished() -> Bool {
        guard on, !owed, left <= 0 || small >= Refiner.nothingRun else { return false }
        on = false
        return true
    }

    private mutating func fill(_ kbps: Int, _ nowMs: Double) {
        let second = Double(kbps) * 1000 / 8
        credit = creditMs == 0 ? second : min(second * 2, credit + max(0, nowMs - creditMs) / 1000 * second)
        creditMs = nowMs
    }
}
