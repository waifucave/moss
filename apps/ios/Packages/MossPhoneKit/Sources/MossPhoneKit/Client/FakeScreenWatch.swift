import Foundation
import UIKit

// Debug only: a Release build carries no fake and no sample data (see Roots.swift `Fake`).
#if DEBUG
/// What the fake's computer shares: two displays, still pictures of the main one, and its pointer.
public enum FakeScreenSamples {
    public static let displays: [ComputerDisplay] = [
        ComputerDisplay(id: 1, x: 0, y: 0, width: 1440, height: 900, pixelWidth: 2880, pixelHeight: 1800, scale: 2, main: true),
        ComputerDisplay(id: 2, x: 1440, y: 0, width: 1920, height: 1080, pixelWidth: 1920, pixelHeight: 1080, scale: 1, main: false),
    ]

    /// A still picture of a desktop, at half the main display's size (a still's size).
    public static func still(shade: CGFloat) -> Data {
        let size = CGSize(width: 720, height: 450)
        let format = UIGraphicsImageRendererFormat(); format.scale = 1
        return UIGraphicsImageRenderer(size: size, format: format).jpegData(withCompressionQuality: 0.7) { ctx in
            UIColor(white: shade, alpha: 1).setFill()
            ctx.fill(CGRect(origin: .zero, size: size))
            UIColor(white: 0.97, alpha: 1).setFill()
            ctx.fill(CGRect(x: 120, y: 80, width: 420, height: 260))
        }
    }

    /// An arrow-like pointer picture, 12 by 18 (display points), its hotspot at the tip.
    public static var arrowPNG: Data {
        let size = CGSize(width: 12, height: 18)
        let format = UIGraphicsImageRendererFormat(); format.scale = 1
        return UIGraphicsImageRenderer(size: size, format: format).pngData { ctx in
            let path = UIBezierPath()
            path.move(to: .zero); path.addLine(to: CGPoint(x: 0, y: 16)); path.addLine(to: CGPoint(x: 11, y: 11)); path.close()
            UIColor.black.setFill(); path.fill()
            UIColor.white.setStroke(); path.lineWidth = 1; path.stroke()
            _ = ctx
        }
    }

    public static var pieces: [TabPiece] {
        [.config(codec: .jpeg, width: 720, height: 450, codecString: "jpeg"),
         .frame(key: true, timestamp: 1_000, data: still(shade: 0.35)),
         .frame(key: true, timestamp: 2_000, data: still(shade: 0.40))]
    }

    public static var cursorEvents: [ScreenCursorEvent] {
        [.shape(id: "arrow", png: arrowPNG, hotspot: .zero), .cursor(x: 720, y: 450, shapeId: "arrow")]
    }
}

/// A scripted screen watch: it brings its pieces and pointer events in order, then waits (the screen goes on being shown)
/// until stopped. It records what it was sent and acknowledged.
public final class FakeScreenWatch: ScreenWatching, @unchecked Sendable {
    private let lock = NSLock()
    private var iterator: AsyncStream<TabPiece>.Iterator
    private let continuation: AsyncStream<TabPiece>.Continuation
    private var cursorIterator: AsyncStream<ScreenCursorEvent>.Iterator
    private let cursorContinuation: AsyncStream<ScreenCursorEvent>.Continuation
    private var _acked: [Int64] = []
    private var _inputs: [ScreenInput] = []
    private var _stopped = false
    private var _keyframeRequests = 0
    public let relayed: Bool
    public let canControl: Bool

    public struct NotControllable: Error, Equatable { public init() {} }

    public init(pieces: [TabPiece], cursor: [ScreenCursorEvent] = [], relayed: Bool = false, canControl: Bool = true) {
        self.relayed = relayed; self.canControl = canControl
        let (stream, c) = AsyncStream<TabPiece>.makeStream()
        iterator = stream.makeAsyncIterator(); continuation = c
        for p in pieces { c.yield(p) }
        let (cs, cc) = AsyncStream<ScreenCursorEvent>.makeStream()
        cursorIterator = cs.makeAsyncIterator(); cursorContinuation = cc
        for e in cursor { cc.yield(e) }
    }

    /// What was acknowledged, and sent, in order.
    public var acked: [Int64] { lock.withLock { _acked } }
    public var inputs: [ScreenInput] { lock.withLock { _inputs } }
    public var stopped: Bool { lock.withLock { _stopped } }
    public var keyframeRequests: Int { lock.withLock { _keyframeRequests } }

    public func nextPiece() async -> TabPiece? { await iterator.next() }
    public func nextCursorEvent() async -> ScreenCursorEvent? { await cursorIterator.next() }
    public func ack(timestamp: Int64) { lock.withLock { _acked.append(timestamp) } }
    public func requestKeyframe() { lock.withLock { _keyframeRequests += 1 } }
    public func sendInput(_ input: ScreenInput) throws {
        try lock.withLock {
            guard canControl, !_stopped else { throw NotControllable() }
            _inputs.append(input)
        }
    }
    /// The computer moves its pointer or sends a shape.
    public func say(_ e: ScreenCursorEvent) { cursorContinuation.yield(e) }
    /// The computer ends the watch: the next piece is the end.
    public func end(_ reason: TabEndReason, message: String? = nil) { continuation.yield(.ended(reason: reason, message: message)) }
    public func stop() {
        lock.withLock { _stopped = true }
        continuation.finish()
        cursorContinuation.finish()
    }
}
#endif
