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
    /// The pose it stands in, and how often it was drawn standing still.
    @State private var standing = StandingFace()
    @State private var drawn = 0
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
    /// One of the side panel's: the list keeps only the rows near the screen, and fewer pictures do.
    private let inPanel: Bool
    @State private var onScreen = false
    @Environment(\.colorScheme) private var scheme
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.drawerFacesPaused) private var drawerPaused
    @Environment(\.drawerMoving) private var drawerMoving
    @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
    private var reduceMotion: Bool { systemReduceMotion || Motion.stillForTests }

    static func frameInterval(mood: Mood) -> Double {
        switch mood { case .asleep: return 1.0 / 15; case .idle: return 1.0 / 30; default: return 1.0 / 60 }
    }
    /// In the side panel, where many stand together and small: a bot with nothing to do needs fewer pictures.
    static func panelInterval(mood: Mood) -> Double {
        switch mood { case .asleep: return 1.0 / 10; case .idle: return 1.0 / 15; default: return 1.0 / 30 }
    }
    /// While the phone saves its battery a bot with nothing to do moves in its chat as calmly as in the panel. One that is busy stays as it is.
    static func interval(mood: Mood, inPanel: Bool, saving: Bool) -> Double {
        let own = inPanel ? panelInterval(mood: mood) : frameInterval(mood: mood)
        return saving && mood == .idle ? max(own, 1.0 / 15) : own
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
    public init(name: String, face: BotFaceSpec?, mood: Mood = .idle, size: CGFloat, tracksScroll: Bool = true, inPanel: Bool = false, initialElapsed: Double = 0) {
        self.initialElapsed = initialElapsed
        self.tracksScroll = tracksScroll && !inPanel
        self.inPanel = inPanel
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
                                playing: !Self.paused(reduceMotion: reduceMotion, onScreen: onScreen && !drawerPaused && !drawerMoving, active: scenePhase == .active),
                                active: scenePhase == .active)
        let outline = railPortrait && Self.needsContour(face?.color, dark: playback.dark)
        // A face that holds still is a drawing of the page; one that moves has a view of its own, which starts in the pose this one stood in.
        // `drawn` is read in body: a still face gets only one asynchronous frame, and the deferred Canvas renderer cannot be the first reader of it.
        let pose = drawn >= 0 ? standing.pose ?? firstFrame : nil
        Group {
            if playback.playing {
                MovingFace(look: playback.look, name: name, face: face, mood: mood, dark: playback.dark, size: size, inPanel: inPanel, contour: outline,
                           stands: Self.stands(playback), standing: started(pose))
            } else { still(pose, outline: outline) }
        }
        .frame(width: size * Self.canvasScale, height: size * Self.canvasScale)
        .contentShape(Rectangle())
        .frame(width: size, height: size)
        .task(id: playback) { await stand(playback) }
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

    private func started(_ pose: FaceAnimator.Frame?) -> StandingFace {
        if standing.pose == nil { standing.pose = pose }
        return standing
    }

    private func still(_ pose: FaceAnimator.Frame?, outline: Bool) -> some View {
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
    }

    private static func stands(_ playback: Playback) -> String {
        [playback.look, playback.mood.rawValue, playback.dark ? "dark" : "light", "\(playback.size)"].joined(separator: "\u{1}")
    }

    /// Drawn once where nothing moves, and left as it stands where it moved before. A still Daybreak pose can settle in the kit before its first paint.
    private func stand(_ playback: Playback) async {
        guard playback.active, !playback.playing else { return }
        let id = playback.key, now = Self.stands(playback)
        guard standing.stands != now, standing.pose != nil || firstFrame == nil else { return }
        if let still = await FaceAnimator.shared.frame(key: id, look: playback.look, name: name, face: face, mood: playback.mood.rawValue,
                size: playback.size, dark: playback.dark, dt: initialElapsed), !Task.isCancelled, id == key {
            standing.pose = still
            standing.stands = now
            drawn += 1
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
