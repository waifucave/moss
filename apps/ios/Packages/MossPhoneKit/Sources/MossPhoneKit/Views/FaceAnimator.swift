import SwiftUI
import QuartzCore

/// One JavaScriptCore context owned exclusively by this actor. A view can have
/// at most one frame in flight, and the renderer receives only immutable paths.
actor FaceAnimator {
    static let shared = FaceAnimator()
    private lazy var engine = FaceEngine()
    private var clocks: [String: TickBox] = [:]
    private var moods: [String: String] = [:]

    struct Frame: Sendable {
        let body: Path
        let eyes: [Path]
        let fill: Color
        let glow: FaceGlow?
        let transform: CGAffineTransform
    }

    func drop(_ key: String) {
        engine.drop(key: key)
        clocks[key] = nil
        moods[key] = nil
    }

    func frame(key: String, look: String, name: String, face: BotFaceSpec?, mood: String,
               size: CGFloat, dark: Bool, dt: Double) -> Frame? {
        guard !Task.isCancelled else { return nil }
        let clock = clocks[key] ?? TickBox()
        if clock.needsMake(for: look) {
            engine.make(key: key, name: name, face: face, mood: mood)
            clock.made(for: look)
            clocks[key] = clock
        } else if moods[key] != mood {
            engine.setMood(key: key, mood: mood)
        }
        moods[key] = mood
        guard let pose = engine.pose(key: key, dt: dt, px: Double(size), dark: dark) else { return nil }
        if clock.fit == nil {
            let xs = pose.outline.compactMap { $0.count == 2 ? $0[0] : nil }, ys = pose.outline.compactMap { $0.count == 2 ? $0[1] : nil }
            if let x0 = xs.min(), let x1 = xs.max(), let y0 = ys.min(), let y1 = ys.max() {
                let ext = max((x1 - x0) * pose.sx, (y1 - y0) * pose.sy)
                clock.fit = ext > 1 ? (1000 / Double(BotFaceView.canvasScale)) / ext : 1
                clock.ax = pose.x + ((x0 + x1) / 2 - 500) * pose.sx
                clock.ay = pose.y + ((y0 + y1) / 2 - pose.foot) * pose.sy
            } else { clock.fit = 1 }
        }
        let fit = clock.fit ?? 1
        let transform = CGAffineTransform(translationX: 500, y: 500)
            .scaledBy(x: fit, y: fit)
            .translatedBy(x: pose.x - clock.ax, y: pose.y - clock.ay)
            .rotated(by: pose.roll)
            .scaledBy(x: pose.sx, y: pose.sy)
            .translatedBy(x: -500, y: -pose.foot)
        let outline = clock.outline ?? path(pose.outline)
        clock.outline = outline
        return Frame(body: outline, eyes: pose.eyes.map { path(flat: $0) },
                     fill: BotFaceView.parse(pose.fill), glow: FaceGlow(material: face?.material, fill: pose.fill), transform: transform)
    }

    private func path(_ pts: [[Double]]) -> Path {
        var p = Path()
        for (i, q) in pts.enumerated() where q.count == 2 {
            let pt = CGPoint(x: q[0], y: q[1]); i == 0 ? p.move(to: pt) : p.addLine(to: pt)
        }
        p.closeSubpath(); return p
    }
    private func path(flat: [Double]) -> Path {
        var p = Path()
        var i = 0
        while i + 1 < flat.count {
            let pt = CGPoint(x: flat[i], y: flat[i + 1]); i == 0 ? p.move(to: pt) : p.addLine(to: pt); i += 2
        }
        p.closeSubpath(); return p
    }

}

/// Only active faces subscribe. Slow frames replace a pending tick instead of
/// queuing an ever-growing animation backlog on the phone.
@MainActor
final class FaceDisplayClock: NSObject {
    static let shared = FaceDisplayClock()
    private var link: CADisplayLink?
    private var listeners: [UUID: AsyncStream<Double>.Continuation] = [:]

    func ticks(_ id: UUID) -> AsyncStream<Double> {
        let (stream, continuation) = AsyncStream<Double>.makeStream(bufferingPolicy: .bufferingNewest(1))
        listeners[id] = continuation
        if link == nil {
            let display = CADisplayLink(target: self, selector: #selector(tick(_:)))
            display.preferredFrameRateRange = CAFrameRateRange(minimum: 30, maximum: 60, preferred: 60)
            display.add(to: .main, forMode: .common)
            link = display
        }
        return stream
    }

    func stop(_ id: UUID) {
        listeners.removeValue(forKey: id)?.finish()
        if listeners.isEmpty {
            link?.invalidate()
            link = nil
        }
    }

    @objc private func tick(_ display: CADisplayLink) {
        for listener in listeners.values { listener.yield(display.targetTimestamp) }
    }
}

#if DEBUG
/// Only the explicit simulator measurement scene publishes aggregate counters.
@MainActor @Observable
final class FaceProbe {
    static let shared = FaceProbe()
    let enabled = ProcessInfo.processInfo.arguments.contains("-measureFaces")
    private(set) var report = "Starting"
    @ObservationIgnored private var start = CACurrentMediaTime()
    @ObservationIgnored private var counts: [String: Int] = [:]
    @ObservationIgnored private var samples = 0
    @ObservationIgnored private var late = 0
    @ObservationIgnored private var longest = 0.0

    func record(id: String, dt: Double, active: Bool) {
        guard enabled, active, dt > 0 else { return }
        counts[id, default: 0] += 1
        if dt < 0.45 {
            samples += 1
            if dt > 0.0335 { late += 1 }
            longest = max(longest, dt)
        }
        let now = CACurrentMediaTime()
        guard now - start >= 2 else { return }
        let rates = counts.values.map { Int((Double($0) / (now - start)).rounded()) }.sorted()
        report = "faces=\(counts.count) fps=\(rates) slow=\(late)/\(samples) maxMs=\(Int(longest * 1000))"
        start = now; counts = [:]; samples = 0; late = 0; longest = 0
    }
}

struct FaceProbeLabel: View {
    var body: some View {
        Text(FaceProbe.shared.report).font(.caption2)
            .accessibilityIdentifier("face-measurements")
            .allowsHitTesting(false)
    }
}
#endif
