import Foundation

public struct PacerAction {
    /// Whether this frame goes out.
    public var send = true
    /// The encoder should make a keyframe next.
    public var requestKeyframe = false
    /// The bitrate the encoder should now run at, when it changes.
    public var newKbps: Int? = nil
    /// The frame rate the helper should now hold the stream to, when it changes (frames over it are skipped before encoding).
    public var newFps: Int? = nil
}

/// The sender's side of the viewer's acknowledgements, as in the browser stream: at most `window` frames
/// are out and unacknowledged; with the window full, a frame is dropped and so are the deltas after it
/// until a keyframe; a window that stays full for longer than a measured round trip lowers the bitrate,
/// and a calm stretch raises it again, slowly, never past the ceiling. With a frame-rate floor (`minFps`, below `fps`),
/// trouble lowers the frame rate first and only at the floor the bitrate, and a calm stretch restores the bitrate first and
/// then the frame rate: a narrow link keeps the picture sharp and moves it less often. The window is enforced only once
/// the first ack has come, and acks that stop for `ackTimeoutMs` let the stream go on from a keyframe.
/// Time is passed in (milliseconds), so it can be tested.
public final class Pacer {
    public let window: Int
    public let minKbps: Int
    public private(set) var maxKbps: Int
    public private(set) var kbps: Int
    public private(set) var rttMs = 0.0
    public private(set) var dropped = 0
    public private(set) var lowered = 0
    public private(set) var raised = 0
    /// The frame rate the stream is held to now, its ceiling and its floor (equal to the ceiling: the rate is never lowered).
    public private(set) var fps: Int
    public let maxFps: Int
    public let minFps: Int
    public private(set) var loweredFps = 0
    public private(set) var raisedFps = 0
    public var ackTimeoutMs = 5000.0
    public var calmMs = 3000.0
    public var keyRetryMs = 1000.0

    private var unacked: [(ts: Int64, sentMs: Double)] = []
    private var acksSeen = false
    private var needKey = false
    private var lastAckMs = 0.0
    private var lastLowerMs = -1e12
    private var lastTroubleMs: Double
    private var lastRaiseMs = 0.0
    private var lastKeyAskMs = -1e12

    public init(window: Int = 2, maxKbps: Int, minKbps: Int = 300, startKbps: Int? = nil, fps: Int = 60, minFps: Int? = nil, nowMs: Double = 0) {
        self.maxFps = max(1, fps)
        self.fps = max(1, fps)
        self.minFps = max(1, min(minFps ?? max(1, fps), max(1, fps)))
        self.window = max(1, min(8, window))
        self.maxKbps = maxKbps
        self.minKbps = min(minKbps, maxKbps)
        self.kbps = max(self.minKbps, min(startKbps ?? maxKbps, maxKbps))
        self.lastTroubleMs = nowMs
        self.lastAckMs = nowMs
    }

    /// A window full for longer than this has waited more than one round trip.
    public var slowMs: Double { max(rttMs * 2, 100) }
    public var outstanding: Int { unacked.count }

    public func onFrame(timestampUs: Int64, key: Bool, nowMs: Double) -> PacerAction {
        var a = PacerAction()
        if acksSeen, !unacked.isEmpty, nowMs - lastAckMs > ackTimeoutMs {
            unacked.removeAll()
            needKey = true
            lastAckMs = nowMs
            lastTroubleMs = nowMs
            askKey(&a, nowMs)
        }
        if acksSeen && unacked.count >= window {
            dropped += 1
            needKey = true
            lastTroubleMs = nowMs
            if let o = unacked.first, o.sentMs > lastLowerMs, nowMs - o.sentMs > slowMs {
                lastLowerMs = nowMs
                if fps > minFps {
                    // Frame rate before quality: fewer pictures, each as sharp as before.
                    fps = max(minFps, Int(Double(fps) * 0.7))
                    loweredFps += 1
                    a.newFps = fps
                } else {
                    kbps = max(minKbps, Int(Double(kbps) * 0.7))
                    lowered += 1
                    a.newKbps = kbps
                }
            }
            askKey(&a, nowMs)
            a.send = false
        } else if needKey && !key {
            dropped += 1
            askKey(&a, nowMs)
            a.send = false
        } else {
            if key { needKey = false }
            unacked.append((timestampUs, nowMs))
            if !needKey, kbps < maxKbps, nowMs - lastTroubleMs > calmMs, nowMs - lastRaiseMs > 1000 {
                kbps = min(maxKbps, kbps + max(50, kbps * 15 / 100))
                lastRaiseMs = nowMs
                raised += 1
                a.newKbps = kbps
            } else if !needKey, kbps >= maxKbps, fps < maxFps, nowMs - lastTroubleMs > calmMs, nowMs - lastRaiseMs > 1000 {
                fps = min(maxFps, fps + max(1, fps * 15 / 100))
                lastRaiseMs = nowMs
                raisedFps += 1
                a.newFps = fps
            }
        }
        return a
    }

    public func onAck(timestampUs: Int64, needKeyframe: Bool, nowMs: Double) -> PacerAction {
        var a = PacerAction()
        a.send = false
        acksSeen = true
        lastAckMs = nowMs
        if let i = unacked.firstIndex(where: { $0.ts == timestampUs }) {
            let sample = nowMs - unacked[i].sentMs
            rttMs = rttMs == 0 ? sample : rttMs * 0.8 + sample * 0.2
            unacked.removeFirst(i + 1)
        }
        if needKeyframe {
            needKey = true
            a.requestKeyframe = true
            lastKeyAskMs = nowMs
        } else if needKey && unacked.isEmpty {
            a.requestKeyframe = true
            lastKeyAskMs = nowMs
        }
        return a
    }

    /// A new ceiling from the engine.
    public func setMax(kbps newMax: Int) -> PacerAction {
        var a = PacerAction()
        a.send = false
        maxKbps = max(minKbps, newMax)
        if kbps > maxKbps { kbps = maxKbps; a.newKbps = kbps }
        return a
    }

    private func askKey(_ a: inout PacerAction, _ nowMs: Double) {
        if nowMs - lastKeyAskMs >= keyRetryMs {
            a.requestKeyframe = true
            lastKeyAskMs = nowMs
        }
    }
}
