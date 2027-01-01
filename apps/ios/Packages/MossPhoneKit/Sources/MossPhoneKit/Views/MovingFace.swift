import SwiftUI
import UIKit

/// The pose a face stands in. It isn't a state of the page: a new one lays nothing out and draws nothing but the face.
@MainActor final class StandingFace {
    var pose: FaceAnimator.Frame?
    /// The look, mood and appearance it was drawn in.
    var stands: String?
}

/// A face that moves, in a view of its own: each new pose draws this one small view again. As a value of the page around it, every pose took the whole page
/// through an update, which cost many times what the face itself does.
struct MovingFace: UIViewRepresentable {
    let look: String
    let name: String
    let face: BotFaceSpec?
    let mood: BotFaceView.Mood
    let dark: Bool
    let size: CGFloat
    let inPanel: Bool
    let contour: Bool
    let stands: String
    let standing: StandingFace

    func makeUIView(context: Context) -> FaceCanvas { FaceCanvas(standing) }
    func updateUIView(_ view: FaceCanvas, context: Context) { view.shows(self) }
    static func dismantleUIView(_ view: FaceCanvas, coordinator: ()) { view.ends() }
}

@MainActor final class FaceCanvas: UIView {
    private let standing: StandingFace
    private var asked: MovingFace?
    private var playing: Task<Void, Never>?
    private var watching: Task<Void, Never>?
    private var paint: (glow: FaceGlow, gradient: CGGradient?, bands: CGImage?)?
    /// How long a covered face waits before it looks again.
    static let looksAgain = Duration.milliseconds(250)

    init(_ standing: StandingFace) {
        self.standing = standing
        super.init(frame: .zero)
        isOpaque = false
        backgroundColor = .clear
        contentMode = .redraw
        isUserInteractionEnabled = false
        NotificationCenter.default.addObserver(self, selector: #selector(powerChanged), name: .NSProcessInfoPowerStateDidChange, object: nil)
    }
    required init?(coder: NSCoder) { nil }

    func shows(_ next: MovingFace) {
        let same = asked.map { ($0.look, $0.dark, $0.size, $0.mood, $0.inPanel) == (next.look, next.dark, next.size, next.mood, next.inPanel) } ?? false
        if asked?.contour != next.contour { setNeedsDisplay() }
        asked = next
        if !same || playing == nil { play() }
    }

    func ends() { asked = nil; stop() }
    private func stop() { playing?.cancel(); playing = nil; watching?.cancel(); watching = nil }

    /// Out of its window (a page over the whole screen takes the ones below out of it) it asks for nothing, and goes on where it was when it is back.
    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil { stop() } else if asked != nil, playing == nil { play() }
    }

    @objc private nonisolated func powerChanged() { Task { @MainActor in if playing != nil { play() } } }

    private func play() {
        stop()
        guard let asked, window != nil else { return }
        guard !FaceCover.covers(self) else {
            watching = Task { [weak self] in
                while !Task.isCancelled {
                    try? await Task.sleep(for: Self.looksAgain)
                    guard let self, !Task.isCancelled else { return }
                    if !FaceCover.covers(self) { self.play(); return }
                }
            }
            return
        }
        let interval = BotFaceView.interval(mood: asked.mood, inPanel: asked.inPanel, saving: ProcessInfo.processInfo.isLowPowerModeEnabled)
        playing = Task { [weak self] in
            let seat = UUID(), at = LivingFaces.Key(look: asked.look, dark: asked.dark)
            defer { LivingFaces.shared.leave(seat, at: at) }
            var looked = CACurrentMediaTime()
            for await next in LivingFaces.shared.sit(seat, at: at, name: asked.name, spec: asked.face, seat: .init(size: asked.size, mood: asked.mood, interval: interval)) {
                guard let self, !Task.isCancelled else { return }
                self.standing.pose = next
                self.standing.stands = asked.stands
                self.setNeedsDisplay()
                let now = CACurrentMediaTime()
                if now - looked > 0.25 {
                    looked = now
                    if FaceCover.covers(self) { self.play(); return }
                }
            }
        }
    }

    override func draw(_ rect: CGRect) {
        guard let pose = standing.pose, let context = UIGraphicsGetCurrentContext(), let asked else { return }
        let scale = min(bounds.width, bounds.height) / 1000
        context.scaleBy(x: scale, y: scale)
        context.concatenate(pose.transform)
        let body = pose.body.cgPath
        if asked.contour {
            let unit = max(0.001, scale * hypot(pose.transform.a, pose.transform.b))
            context.saveGState()
            context.addPath(body)
            context.setStrokeColor(UIColor(white: asked.dark ? 1 : 0, alpha: 0.58).cgColor)
            context.setLineWidth(2 / unit)
            context.strokePath()
            context.restoreGState()
        }
        if let glow = pose.glow {
            context.addPath(body)
            context.clip()
            if paint?.glow.colors != glow.colors || paint?.glow.finish != glow.finish { paint = (glow, glow.cgGradient, glow.cgBands) }
            glow.fill(body, gradient: paint?.gradient, bands: paint?.bands, in: context)
        } else {
            context.addPath(body)
            context.setFillColor(UIColor(pose.fill).cgColor)
            context.fillPath()
        }
        context.setFillColor(UIColor(pose.eye).cgColor)
        for eye in pose.eyes { context.addPath(eye.cgPath); context.fillPath() }
    }
}

/// Whether a page lies over a face: a sheet at its full height, Settings, a photo. (A page over the whole screen takes the face out of its window by itself.)
@MainActor enum FaceCover {
    /// Pages over the screen that are seen through.
    static var seenThrough = 0

    static func covers(_ view: UIView) -> Bool {
        guard seenThrough == 0, let window = view.window, var page = window.rootViewController else { return false }
        let place = view.convert(view.bounds, to: window)
        while let next = page.presentedViewController {
            if let over = next.viewIfLoaded, over.window === window, !view.isDescendant(of: over), !next.isBeingDismissed,
               covers(place, with: over.convert(over.bounds, to: window)) { return true }
            page = next
        }
        return false
    }
    static func covers(_ face: CGRect, with page: CGRect) -> Bool { page.contains(face) }
}

/// For a page over the screen that is seen through: what lies behind it goes on moving.
struct SeenThrough: ViewModifier {
    func body(content: Content) -> some View {
        content.onAppear { FaceCover.seenThrough += 1 }.onDisappear { FaceCover.seenThrough -= 1 }
    }
}
