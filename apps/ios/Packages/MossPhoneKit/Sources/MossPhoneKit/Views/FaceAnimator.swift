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
        let eye: Color
        let glow: FaceGlow?
        let transform: CGAffineTransform
    }

    /// Warm a portrait without keeping an animation, clock or JS object alive.
    func portrait(name: String, face: BotFaceSpec?, look: String, mood: String, dark: Bool, size: CGFloat = 40) -> Frame? {
        let key = UUID().uuidString
        defer { drop(key) }
        return frame(key: key, look: look, name: name, face: face, mood: mood, size: size, dark: dark, dt: 0)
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
        if clock.lastFill != pose.fill {
            clock.lastFill = pose.fill
            clock.paint = FaceGlow(material: face?.material, fill: pose.fill)
        }
        return Frame(body: outline, eyes: pose.eyes.map { path(flat: $0) },
                     fill: BotFaceView.parse(pose.fill), eye: BotFaceView.parse(pose.eye), glow: clock.paint, transform: transform)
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

/// Keep the phase of a face across refresh-rate changes. A missed deadline produces
/// one fresh pose, never a burst of stale poses on the next display callback.
struct FaceCadence {
    let interval: Double
    private var next: Double?
    init(interval: Double) { self.interval = interval }

    mutating func due(_ timestamp: Double) -> Bool {
        let deadline = next ?? timestamp
        let elapsed = timestamp + 0.0005 - deadline
        guard elapsed >= 0 else { return false }
        next = deadline + (floor(elapsed / interval) + 1) * interval
        return true
    }
}

@MainActor
final class FaceDisplayClock: NSObject {
    static let shared = FaceDisplayClock()
    private final class Listener {
        var cadence: FaceCadence
        let stream: AsyncStream<Double>.Continuation
        init(interval: Double, stream: AsyncStream<Double>.Continuation) {
            cadence = FaceCadence(interval: interval)
            self.stream = stream
        }
    }
    private var link: CADisplayLink?
    private var listeners: [UUID: Listener] = [:]

    func ticks(_ id: UUID, interval: Double) -> AsyncStream<Double> {
        let (stream, continuation) = AsyncStream<Double>.makeStream(bufferingPolicy: .bufferingNewest(1))
        listeners[id] = Listener(interval: interval, stream: continuation)
        if link == nil {
            let display = CADisplayLink(target: self, selector: #selector(tick(_:)))
            display.add(to: .main, forMode: .common)
            link = display
        }
        updateRate()
        return stream
    }

    private func updateRate() {
        guard let fastest = listeners.values.map({ $0.cadence.interval }).min() else {
            link?.invalidate()
            link = nil
            return
        }
        let fps = Float((1 / fastest).rounded())
        link?.preferredFrameRateRange = CAFrameRateRange(minimum: min(30, fps), maximum: fps, preferred: fps)
    }

    func stop(_ id: UUID) {
        listeners.removeValue(forKey: id)?.stream.finish()
        updateRate()
    }

    @objc private func tick(_ display: CADisplayLink) {
        let time = display.targetTimestamp
        for listener in listeners.values where listener.cadence.due(time) {
            listener.stream.yield(time)
        }
    }
}

#if DEBUG
/// Only the explicit simulator measurement scene publishes aggregate counters.
@MainActor @Observable
final class FaceProbe {
    static let shared = FaceProbe()
    let enabled = ProcessInfo.processInfo.arguments.contains("-measureFaces")
    private(set) var report = "Starting"
    @ObservationIgnored var railReady = ""
    @ObservationIgnored private var start = CACurrentMediaTime()
    @ObservationIgnored private var counts: [String: Int] = [:]
    @ObservationIgnored private var samples = 0
    @ObservationIgnored private var late = 0
    @ObservationIgnored private var longest = 0.0

    @ObservationIgnored private var why: [String: String] = [:]
    /// Temporary: what each face believes about itself, in the order it learned it.
    func note(_ face: String, onScreen: Bool, covered: Bool, active: Bool) {
        guard enabled else { return }
        why[face, default: ""] += onScreen ? (covered ? "c" : active ? "S" : "b") : "-"
        if !covered, face.hasSuffix("40") { print("IW WHY " + why.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value)" }.joined(separator: " ")) }
        railWhy = why.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value.suffix(12))" }.joined(separator: " ")
    }
    @ObservationIgnored var railWhy = ""

    func record(id: String, dt: Double, active: Bool, interval: Double) {
        guard enabled, active, dt > 0 else { return }
        counts[id, default: 0] += 1
        if dt < 0.45 {
            samples += 1
            if dt > interval * 1.5 + 0.0005 { late += 1 }
            longest = max(longest, dt)
        }
        let now = CACurrentMediaTime()
        guard now - start >= 2 else { return }
        let rates = counts.values.map { Int((Double($0) / (now - start)).rounded()) }.sorted()
        report = "\(railReady) \(railWhy) faces=\(counts.count) fps=\(rates) slow=\(late)/\(samples) maxMs=\(Int(longest * 1000))"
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
