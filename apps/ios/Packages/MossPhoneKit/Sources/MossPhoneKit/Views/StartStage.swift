import SwiftUI

/// One opening of the app, from the first plain page to the app itself: the link, then whatever the first screen still
/// reads. One logo stays in place over all of it, and leaves once.
@MainActor @Observable
final class StartStage {
    enum Step { case waiting, leaving, done }
    /// How long the first screen may keep the page after the link is there. Then the app shows what it has.
    static let patience: Duration = .milliseconds(1500)

    private(set) var step = Step.waiting
    /// The logo has been on the screen: only then is there anything to turn gold.
    private(set) var shown = false
    private(set) var since = Date.now
    var resting = false
    var cardUp = false { didSet { if !cardUp { decide() } } }
    private var connected = false
    private var overdue = false
    private var waits: Set<UUID> = []
    private var leftAt: ContinuousClock.Instant?
    private var decision: Task<Void, Never>?

    var waiting: Bool { step == .waiting }
    var covers: Bool { step == .leaving || (step == .waiting && (connected || !waits.isEmpty)) }

    func arm() {
        decision?.cancel()
        (step, shown, resting, connected, overdue) = (.waiting, false, false, false, false)
    }

    func link() {
        guard step == .waiting, !connected else { return }
        // Connected before the logo would even show: nothing to see off.
        guard shown else { waits.removeAll(); step = .done; return }
        connected = true
        decide()
        Task { [weak self] in
            try? await Task.sleep(for: Self.patience)
            guard let self, connected else { return }
            overdue = true
            decide()
        }
    }

    func came(_ id: UUID) {
        guard step == .waiting else { return }
        // Something else stood here meanwhile, pairing for one: this wait is a new one.
        if waits.isEmpty, !connected, let leftAt, ContinuousClock.now - leftAt > .milliseconds(40) { shown = false }
        waits.insert(id)
    }
    func left(_ id: UUID) {
        guard waits.remove(id) != nil else { return }
        leftAt = .now
        decide()
    }
    func show() {
        guard step == .waiting, !shown else { return }
        shown = true
        since = .now
    }

    /// One screen follows another within a moment: wait for the next before taking the page away.
    private func decide() {
        guard step == .waiting, connected else { return }
        decision?.cancel()
        decision = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(40))
            guard let self, !Task.isCancelled, step == .waiting, connected, overdue || (!cardUp && waits.isEmpty) else { return }
            waits.removeAll()
            step = .leaving
        }
    }

    func finish() { step = .done }
}

extension EnvironmentValues {
    @Entry var startStage: StartStage? = nil
}

/// Holds a place in the opening, or, later in the app, draws the quiet logo where it stands.
struct StartWait: View {
    let app: PhoneApp
    let phase: DaybreakPhase
    let visible: Bool
    @Environment(\.startStage) private var stage
    @State private var id = UUID()
    @State private var since = Date.now

    private var resting: Bool { phase == .unavailable || phase == .offline }

    var body: some View {
        ZStack {
            Color.clear
            if visible && stage?.covers != true { StartMarkView(app: app, resting: resting, since: since) }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Connecting")
        .onAppear { stage?.came(id); tell() }
        .onDisappear { stage?.left(id) }
        .onChange(of: visible) { tell() }
        .onChange(of: resting) { tell() }
    }

    private func tell() {
        guard let stage, stage.waiting else { return }
        if visible { stage.show() }
        stage.resting = resting
    }
}

/// The page over the app while it opens, and the way it leaves.
struct StartCover: ViewModifier {
    let app: PhoneApp
    let connected: Bool
    /// Pictures only: the leaving is held at this moment (seconds).
    var held: TimeInterval?
    @State private var stage = StartStage()
    @State private var handedOver = false
    @State private var golden = false
    @State private var gone = false
    @Environment(\.accessibilityReduceMotion) private var reduced
    @Environment(\.colorScheme) private var scheme

    func body(content: Content) -> some View {
        content
            .environment(\.startStage, stage)
            .accessibilityHidden(stage.step == .waiting && stage.covers)
            .overlay {
                if stage.covers && !handedOver {
                    ZStack {
                        Color(uiColor: .systemBackground)
                        if stage.shown {
                            StartMarkView(app: app, resting: stage.resting || stage.step == .leaving, since: stage.since).opacity(golden ? 0 : 1)
                            if stage.step == .leaving { StartGold(app: app).opacity(golden ? 1 : 0) }
                        }
                    }
                    .ignoresSafeArea()
                    .opacity(gone ? 0 : 1)
                    .allowsHitTesting(stage.step == .waiting)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("Connecting")
                }
            }
            .background { if stage.step == .leaving { StartWarpHost(start: leave) } }
            .onChange(of: connected, initial: true) { before, on in if on { stage.link() } else if before { stage.arm() } }
    }

    private func leave(_ window: UIWindow?) {
        (handedOver, golden, gone) = (false, false, false)
        let level = stage.resting ? StartLight.low : Motion.stillForTests ? StartLight.still : StartLight.level(at: Date.now.timeIntervalSince(stage.since))
        if !reduced, !Motion.stillForTests || held != nil, let window,
           let warp = StartWarpView(app: app, dark: scheme == .dark, level: level, held: held, over: window) {
            warp.run(shown: { handedOver = true }, done: { stage.finish(); handedOver = false })
            return
        }
        withAnimation(.easeInOut(duration: 0.3)) { golden = true }
        withAnimation(.easeInOut(duration: 0.25).delay(0.35)) { gone = true } completion: {
            stage.finish()
            (golden, gone) = (false, false)
        }
    }
}

private struct StartGold: View {
    let app: PhoneApp
    var body: some View {
        Canvas { context, size in
            context.withCGContext { cg in
                cg.scaleBy(x: size.width / 100, y: size.height / 100)
                StartMark.drawGold(app, in: cg)
            }
        }
        .frame(width: StartMark.size, height: StartMark.size)
    }
}
