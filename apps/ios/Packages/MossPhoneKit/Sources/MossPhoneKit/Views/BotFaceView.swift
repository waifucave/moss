import SwiftUI
import QuartzCore

final class TickBox {
    var last: Date?
    /// The look the kit's bot was made for (`BotFaceView.look`); nil: not made. A different look remakes it.
    var madeFor: String?
    var made: Bool { madeFor != nil }
    var fit: Double?; var ax = 500.0; var ay = 500.0
    /// The bot's outline as a path, built once per make (the outline is fixed for a bot; only its transform moves).
    var outline: Path?
    var lastFill: String?
    var paint: FaceGlow?

    /// Whether the bot must be made (again) for this look: not made yet, or made for another face or name.
    func needsMake(for look: String) -> Bool { madeFor != look }
    /// Made for `look`: what was measured for the previous look goes.
    func made(for look: String) { madeFor = look; fit = nil; outline = nil; lastFill = nil; paint = nil; last = nil }
    func dropped() { madeFor = nil; fit = nil; outline = nil; lastFill = nil; paint = nil; last = nil }
}

/// A bot's own living face, drawn by the kit (`FaceEngine`). Still when Reduce Motion is on.
public struct BotFaceView: View {
    public enum Mood: String, Sendable { case idle, listening, thinking, working, asking, stuck, done, asleep }
    let name: String
    let face: BotFaceSpec?
    let mood: Mood
    let size: CGFloat
    @State private var key = UUID().uuidString
    @State private var frame: FaceAnimator.Frame?
    private var firstFrame: FaceAnimator.Frame?
    private var railPortrait = false

    /// A pale custom colour can meet white paper. Follow the actual silhouette,
    /// never the button bounds, and leave the bot’s colour and its eyes untouched. The neutral bot always contrasts.
    nonisolated static func needsContour(_ color: String?, dark: Bool) -> Bool {
        guard CardPalette.customPin(color) != CardPalette.neutral, let color, color.count == 7, color.first == "#", let rgb = UInt32(color.dropFirst(), radix: 16) else { return false }
        let r = Double((rgb >> 16) & 255), g = Double((rgb >> 8) & 255), b = Double(rgb & 255)
        let brightness = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
        return dark ? brightness < 0.20 : brightness > 0.85
    }

    func prepared(_ pose: FaceAnimator.Frame?) -> Self {
        var copy = self
        copy.firstFrame = pose
        copy.railPortrait = true
        return copy
    }
    private let initialElapsed: Double
    let tracksScroll: Bool
    @State private var onScreen = false
    @Environment(\.colorScheme) private var scheme
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.drawerFacesPaused) private var drawerPaused
    @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
    private var reduceMotion: Bool { systemReduceMotion || Motion.stillForTests }

    static func frameInterval(mood: Mood) -> Double {
        switch mood { case .asleep: return 1.0 / 15; case .idle: return 1.0 / 30; default: return 1.0 / 60 }
    }
    /// No frames are asked for while the face is off screen, the app is not in front, or Reduce Motion is on.
    static func paused(reduceMotion: Bool, onScreen: Bool, active: Bool) -> Bool { reduceMotion || !onScreen || !active }
    /// The look a face is made for: its name and its pins. A change to either remakes the bot in place.
    static func look(name: String, face: BotFaceSpec?) -> String {
        let seed = face?.seed.map(String.init) ?? ""
        let parts: [String] = [name, face?.shape ?? "", face?.color ?? "", face?.eyes ?? "", face?.temper ?? "", face?.material ?? "flat", seed]
        return parts.joined(separator: "\u{1}")
    }

    nonisolated static let canvasScale: CGFloat = 1.12
    public init(name: String, face: BotFaceSpec?, mood: Mood = .idle, size: CGFloat, tracksScroll: Bool = true, initialElapsed: Double = 0) {
        self.initialElapsed = initialElapsed
        self.tracksScroll = tracksScroll
        self.name = name; self.face = face; self.mood = mood; self.size = size
    }

    private struct Playback: Equatable {
        let key: String
        let look: String
        let mood: Mood
        let dark: Bool
        let size: CGFloat
        let playing: Bool
        let active: Bool
    }

    public var body: some View {
        let playback = Playback(key: key, look: Self.look(name: name, face: face), mood: mood,
                                dark: scheme == .dark, size: size,
                                playing: !Self.paused(reduceMotion: reduceMotion, onScreen: onScreen && !drawerPaused, active: scenePhase == .active),
                                active: scenePhase == .active)
        let outline = railPortrait && Self.needsContour(face?.color, dark: playback.dark)
        // Observe the pose in body. A still face gets only one asynchronous frame,
        // so the deferred Canvas renderer cannot be the first reader of this state.
        let pose = frame ?? firstFrame
        Canvas { context, bounds in
            guard let frame = pose else { return }
            if outline {
                var edge = context
                let scale = min(bounds.width, bounds.height) / 1000
                edge.scaleBy(x: scale, y: scale)
                edge.concatenate(frame.transform)
                let unit = max(0.001, scale * hypot(frame.transform.a, frame.transform.b))
                edge.stroke(frame.body, with: .color(.primary.opacity(0.58)), lineWidth: 2 / unit)
            }
            frame.draw(in: &context, bounds: bounds)
        }
        .frame(width: size * Self.canvasScale, height: size * Self.canvasScale)
        .frame(width: size, height: size)
        .task(id: playback) { await animate(playback) }
        #if DEBUG
        .onChange(of: [onScreen, drawerPaused, scenePhase == .active], initial: true) { _, now in
            FaceProbe.shared.note("\(name)\(Int(size))", onScreen: now[0], covered: now[1], active: now[2])
        }
        #endif
        .onAppear { onScreen = true }
        .onScrollVisibilityChange(threshold: 0.01) { visible in
            if tracksScroll { onScreen = visible }
        }
        .onDisappear {
            onScreen = false
            let old = key
            key = UUID().uuidString
            Task { await FaceAnimator.shared.drop(old) }
        }
        .accessibilityHidden(true)
    }

    private func animate(_ playback: Playback) async {
        guard playback.active else { return }
        let id = playback.key
        let interval = Self.frameInterval(mood: playback.mood)
        // A still Daybreak pose can settle in the kit before its first paint.
        var last: Double?
        func draw(_ time: Double) async {
            let dt = last.map { min(1.5, max(0, time - $0)) } ?? (frame == nil || reduceMotion ? initialElapsed : 0)
            last = time
            guard let next = await FaceAnimator.shared.frame(key: id, look: playback.look, name: name,
                    face: face, mood: playback.mood.rawValue, size: playback.size,
                    dark: playback.dark, dt: dt), !Task.isCancelled, id == key else { return }
            frame = next
            #if DEBUG
            FaceProbe.shared.record(id: id, dt: dt, active: playback.playing, interval: interval)
            #endif
        }

        // Draw once even when motion is reduced.
        await draw(CACurrentMediaTime())
        guard playback.playing, !Task.isCancelled else { return }
        let subscription = UUID()
        defer { FaceDisplayClock.shared.stop(subscription) }
        for await time in FaceDisplayClock.shared.ticks(subscription, interval: interval) {
            if Task.isCancelled { return }
            await draw(time)
        }
    }

    /// The kit gives a `#rrggbb` or an `rgb(r,g,b)` fill.
    nonisolated static func parse(_ s: String) -> Color {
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


extension FaceAnimator.Frame {
    func draw(in context: inout GraphicsContext, bounds: CGSize) {
        let scale = min(bounds.width, bounds.height) / 1000
        context.scaleBy(x: scale, y: scale)
        context.concatenate(transform)
        if let glow = glow {
            context.clip(to: body)
            glow.fill(body, in: context)
        } else {
            context.fill(body, with: .color(fill))
        }
        for eye in eyes { context.fill(eye, with: .color(self.eye)) }
    }
}
