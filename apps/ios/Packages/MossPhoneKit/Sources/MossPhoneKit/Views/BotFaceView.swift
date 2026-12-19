import SwiftUI

final class TickBox {
    var last: Date?
    /// The look the kit's bot was made for (`BotFaceView.look`); nil: not made. A different look remakes it.
    var madeFor: String?
    var made: Bool { madeFor != nil }
    var fit: Double?; var ax = 500.0; var ay = 500.0
    /// The bot's outline as a path, built once per make (the outline is fixed for a bot; only its transform moves).
    var outline: Path?

    /// Whether the bot must be made (again) for this look: not made yet, or made for another face or name.
    func needsMake(for look: String) -> Bool { madeFor != look }
    /// Made for `look`: what was measured for the previous look goes.
    func made(for look: String) { madeFor = look; fit = nil; outline = nil; last = nil }
    func dropped() { madeFor = nil; fit = nil; outline = nil; last = nil }
}

/// A bot's own living face, drawn by the kit (`FaceEngine`). Still when Reduce Motion is on.
public struct BotFaceView: View {
    public enum Mood: String, Sendable { case idle, listening, thinking, working, asking, stuck, done, asleep }
    let name: String
    let face: BotFaceSpec?
    let mood: Mood
    let size: CGFloat
    @State private var key = UUID().uuidString
    @State private var clock = TickBox()
    @State private var onScreen = false
    @Environment(\.colorScheme) private var scheme
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.drawerFacesPaused) private var drawerPaused
    @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
    private var reduceMotion: Bool { systemReduceMotion || Motion.stillForTests }

    static func frameInterval(mood: Mood) -> Double {
        switch mood { case .asleep: return 1; case .idle: return 0.5; default: return 1.0 / 60 }
    }
    /// No frames are asked for while the face is off screen, the app is not in front, or Reduce Motion is on.
    static func paused(reduceMotion: Bool, onScreen: Bool, active: Bool) -> Bool { reduceMotion || !onScreen || !active }
    /// The look a face is made for: its name and its pins. A change to either remakes the bot in place.
    static func look(name: String, face: BotFaceSpec?) -> String {
        [name, face?.shape ?? "", face?.color ?? "", face?.eyes ?? "", face?.temper ?? "", face?.seed.map(String.init) ?? ""].joined(separator: "\u{1}")
    }

    static let canvasScale: CGFloat = 1.12
    public init(name: String, face: BotFaceSpec?, mood: Mood = .idle, size: CGFloat) {
        self.name = name; self.face = face; self.mood = mood; self.size = size
    }

    public var body: some View {
        TimelineView(.animation(minimumInterval: Self.frameInterval(mood: mood),
                                paused: Self.paused(reduceMotion: reduceMotion, onScreen: onScreen && !drawerPaused, active: scenePhase == .active))) { timeline in
            Canvas { ctx, canvasSize in
                let dt: Double = {
                    guard let last = clock.last else { return 0 }
                    return min(max(timeline.date.timeIntervalSince(last), 0), 1.5)
                }()
                clock.last = timeline.date
                let engine = FaceEngine.shared
                let look = Self.look(name: name, face: face)
                if clock.needsMake(for: look) { engine.make(key: key, name: name, face: face, mood: mood.rawValue); clock.made(for: look) }
                guard let pose = engine.pose(key: key, dt: reduceMotion ? 0 : dt, px: Double(size), dark: scheme == .dark) else { return }
                let s = min(canvasSize.width, canvasSize.height) / 1000
                // The kit draws a shape with air around it; scale so the shape's own longer side fills the face's box (the canvas
                // is a little larger than the box, so a squash or a bounce is not cut off), centred on where it first stood.
                if clock.fit == nil {
                    let xs = pose.outline.compactMap { $0.count == 2 ? $0[0] : nil }, ys = pose.outline.compactMap { $0.count == 2 ? $0[1] : nil }
                    if let x0 = xs.min(), let x1 = xs.max(), let y0 = ys.min(), let y1 = ys.max() {
                        let ext = max((x1 - x0) * pose.sx, (y1 - y0) * pose.sy)
                        clock.fit = ext > 1 ? (1000 / Double(Self.canvasScale)) / ext : 1
                        clock.ax = pose.x + ((x0 + x1) / 2 - 500) * pose.sx
                        clock.ay = pose.y + ((y0 + y1) / 2 - pose.foot) * pose.sy
                    } else { clock.fit = 1 }
                }
                var c = ctx
                c.translateBy(x: (canvasSize.width - 1000 * s) / 2, y: (canvasSize.height - 1000 * s) / 2)
                c.scaleBy(x: s, y: s)
                c.translateBy(x: 500, y: 500)
                c.scaleBy(x: clock.fit ?? 1, y: clock.fit ?? 1)
                c.translateBy(x: -clock.ax, y: -clock.ay)
                c.translateBy(x: pose.x, y: pose.y)
                c.rotate(by: .radians(pose.roll))
                c.scaleBy(x: pose.sx, y: pose.sy)
                c.translateBy(x: -500, y: -pose.foot)
                let body = clock.outline ?? path(pose.outline)
                clock.outline = body
                c.fill(body, with: .color(Self.parse(pose.fill)))
                for eye in pose.eyes { c.fill(path(flat: eye), with: .color(Theme.ink)) }
            }
        }
        .frame(width: size * Self.canvasScale, height: size * Self.canvasScale)
        .frame(width: size, height: size)
        .onAppear { onScreen = true }
        .onScrollVisibilityChange(threshold: 0.01) { visible in onScreen = visible; clock.last = nil }
        .onChange(of: drawerPaused) { _, _ in clock.last = nil }
        .onChange(of: scenePhase) { _, _ in clock.last = nil }
        .onDisappear { onScreen = false; FaceEngine.shared.drop(key: key); clock.dropped() }
        .onChange(of: mood) { _, m in if clock.made { FaceEngine.shared.setMood(key: key, mood: m.rawValue) } }
        .accessibilityHidden(true)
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

    /// The kit gives a `#rrggbb` or an `rgb(r,g,b)` fill.
    static func parse(_ s: String) -> Color {
        if s.hasPrefix("#") { return Theme.color(hex: s) }
        let nums = s.filter { "0123456789,.".contains($0) }.split(separator: ",").compactMap { Double($0) }
        guard nums.count >= 3 else { return .gray }
        return Color(red: nums[0] / 255, green: nums[1] / 255, blue: nums[2] / 255)
    }
}

public extension BotState {
    func mood(waiting: Bool, working: Bool, activity: String? = nil) -> BotFaceView.Mood {
        if self == .paused || self == .asleep { return .asleep }
        if waiting { return .asking }
        if let activity, let derived = BotFaceView.Mood(rawValue: activity), derived != .idle || !working {
            return derived
        }
        return working ? .working : faceMood
    }
    var faceMood: BotFaceView.Mood {
        switch self { case .idle: return .idle; case .thinking: return .thinking; case .asleep, .paused: return .asleep }
    }
}
