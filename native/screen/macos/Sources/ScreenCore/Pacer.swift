import Foundation

public struct PacerAction {
    /// Whether this frame goes out.
    public var send = true
    /// The encoder should make a keyframe next.
    public var requestKeyframe = false
    /// The bitrate the encoder should now run at, when it changes.
    public var newKbps: Int? = nil

    public init(send: Bool = true, requestKeyframe: Bool = false, newKbps: Int? = nil) {
        self.send = send
        self.requestKeyframe = requestKeyframe
        self.newKbps = newKbps
    }
}

/// The sender's side of the viewer's acknowledgements, as in the browser stream: at most `window` frames
/// are out and unacknowledged; with the window full, a frame is dropped and so are the deltas after it
/// until a keyframe; a window that stays full for longer than a measured round trip lowers the bitrate,
/// and a calm stretch raises it again, slowly, never past the ceiling. The window is enforced only once
/// the first ack has come, and acks that stop for `ackTimeoutMs` let the stream go on from a keyframe.
///
/// `gate` is asked before a picture is encoded: with as many out as the link takes, the picture is not encoded at all, the newest one is
/// encoded when an ack makes room, and nothing has to be thrown away or start again from a keyframe. How many may be out (`limit`, from 2 up to
/// the window) follows the acks: it grows while pictures are held back and the acks are as quick as they have been, and falls, with
/// the bitrate, when they come late (pictures queue on the way or at the viewer).
/// Time is passed in (milliseconds), so it can be tested.
public final class Pacer {
    /// The bitrate a stream starts at when its ceiling is higher: it grows from there as the acks allow.
    public static let startKbps = 6000
    public let window: Int
    public let minKbps: Int
    public private(set) var maxKbps: Int
    public private(set) var kbps: Int
    public private(set) var rttMs = 0.0
    public private(set) var dropped = 0
    public private(set) var lowered = 0
    public private(set) var raised = 0
    public var ackTimeoutMs = 5000.0
    public var calmMs = 3000.0
    public var keyRetryMs = 1000.0

    /// How many pictures may be out now.
    public private(set) var limit: Int
    /// An ack this much later than the quickest is a queue.
    public var queueMs = 50.0
    /// How long the quickest ack stands before a newer one replaces it.
    public var floorMs = 10_000.0

    /// `bulky`: a keyframe, or a picture sent while one was still out: its ack says nothing of a queue.
    private var unacked: [(ts: Int64, sentMs: Double, bulky: Bool)] = []
    private var held = false
    private var late = 0
    private var floor: (now: Double, next: Double, sinceMs: Double)? = nil
    private var used: (sinceMs: Double, bytes: Int, kbps: Double?)? = nil
    private var acksSeen = false
    private var needKey = false
    private var lastAckMs = 0.0
    private var lastLowerMs = -1e12
    private var lastTroubleMs: Double
    private var lastRaiseMs = 0.0
    private var lastKeyAskMs = -1e12

    public init(window: Int = 2, maxKbps: Int, minKbps: Int = 300, startKbps: Int? = nil, nowMs: Double = 0) {
        self.window = max(1, min(8, window))
        self.limit = min(2, self.window)
        self.maxKbps = maxKbps
        self.minKbps = min(minKbps, maxKbps)
        self.kbps = max(self.minKbps, min(startKbps ?? maxKbps, maxKbps))
        self.lastTroubleMs = nowMs
        self.lastAckMs = nowMs
    }

    /// A window full for longer than this has waited more than one round trip.
    public var slowMs: Double { max(rttMs * 2, 100) }
    public var outstanding: Int { unacked.count }
    /// Whether the viewer's window has room for another frame (always, until its first ack).
    public var hasRoom: Bool { !acksSeen || unacked.count < window }

    /// Whether a picture may be encoded now (`send`), with `inEncoder` still on their way out of the encoder. A picture held back is offered
    /// again after the next ack.
    public func gate(inEncoder: Int = 0, nowMs: Double) -> PacerAction {
        var a = PacerAction()
        if !unacked.isEmpty, nowMs - lastAckMs > ackTimeoutMs {
            unacked.removeAll()
            needKey = true
            lastAckMs = nowMs
            lastTroubleMs = nowMs
            lastKeyAskMs = nowMs
            a.requestKeyframe = true
            return a
        }
        // Before the first ack the whole window may go out: the viewer is still opening.
        guard unacked.count + inEncoder >= (acksSeen ? limit : window) else { return a }
        held = true
        a.send = false
        if acksSeen, let o = unacked.first, !o.bulky, o.sentMs > lastLowerMs, nowMs - o.sentMs > slowMs { lower(&a, by: 0.7, nowMs) }
        return a
    }

    private func lower(_ a: inout PacerAction, by factor: Double, _ nowMs: Double) {
        limit = max(min(2, window), limit - 1)
        lastLowerMs = nowMs
        lastTroubleMs = nowMs
        // Pictures that take little of the bitrate are not late because of it: a smaller one would only make them worse.
        guard inUse else { return }
        kbps = max(minKbps, Int(Double(kbps) * factor))
        lowered += 1
        a.newKbps = kbps
    }

    /// The bytes of a picture about to go out: a bitrate that is not being used is not raised.
    public func onBytes(_ bytes: Int, nowMs: Double) {
        guard let u = used else { used = (nowMs, bytes, nil); return }
        let took = nowMs - u.sinceMs
        if took >= 1000 { used = (nowMs, bytes, Double(u.bytes) * 8 / took) } else { used = (u.sinceMs, u.bytes + bytes, u.kbps) }
    }

    /// Whether the pictures take a good part of the bitrate (always, when their bytes are not told).
    private var inUse: Bool { used == nil || (used?.kbps ?? 0) * 2 >= Double(kbps) }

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
                kbps = max(minKbps, Int(Double(kbps) * 0.7))
                lastLowerMs = nowMs
                lowered += 1
                a.newKbps = kbps
            }
            askKey(&a, nowMs)
            a.send = false
        } else if needKey && !key {
            dropped += 1
            askKey(&a, nowMs)
            a.send = false
        } else {
            if key { needKey = false }
            unacked.append((timestampUs, nowMs, key || unacked.contains { $0.bulky }))
            if !needKey, kbps < maxKbps, inUse, nowMs - lastTroubleMs > calmMs, nowMs - lastRaiseMs > 1000 {
                kbps = min(maxKbps, kbps + max(50, kbps * 15 / 100))
                lastRaiseMs = nowMs
                raised += 1
                a.newKbps = kbps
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
            follow(&a, sample: sample, of: unacked[i], nowMs)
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

    /// The limit after an ack that took `sample`.
    private func follow(_ a: inout PacerAction, sample: Double, of f: (ts: Int64, sentMs: Double, bulky: Bool), _ nowMs: Double) {
        defer { held = false }
        if f.bulky { return }
        var fl = floor ?? (sample, sample, nowMs)
        if nowMs - fl.sinceMs > floorMs { fl = (fl.next, sample, nowMs) }
        fl.now = min(fl.now, sample)
        fl.next = min(fl.next, sample)
        floor = fl
        let slow = sample - fl.now > max(queueMs, fl.now / 2)
        late = slow ? late + 1 : 0
        if slow {
            // A picture alone on the way with none waiting behind it is late by itself: there is no queue of ours to shorten.
            // One late ack is a hiccup; two in a row are a queue.
            if late > 1, f.sentMs > lastLowerMs, held || unacked.count > 1 { lower(&a, by: 0.85, nowMs) }
        } else if held {
            // As many as the way there and back holds at 60 a second, and one or two for the ends: more would only wait in a row.
            limit = min(window, limit + 1, 2 + Int(fl.now / 16.7))
        }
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
