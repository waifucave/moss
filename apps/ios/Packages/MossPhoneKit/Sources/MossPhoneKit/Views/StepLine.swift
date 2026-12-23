import SwiftUI

/// The line that says what a bot is doing: each step is written letter by letter, stands, is deleted letter by letter and gives way
/// to the newest one. Pure: the clock (ms) and the newest step go in, the letters to show and when to look again come out. Nothing
/// is due while a line stands, so nothing runs then. The desktop's `stepLine.ts` and Android's `StepLine.kt` hold the same rules.
struct StepLine: Equatable {
    /// Speed (letters a second), the least a finished line stands, and the least time between two changes (30 a second), in ms.
    enum Timing {
        static let write = 42.0, erase = 95.0, hold = 550.0, frame = 1000.0 / 30
    }
    enum Phase { case write, rest, erase }
    /// `next`: until it changes again by itself, in ms; none while it stands.
    struct Look { let line: StepLine; let shown: String; let next: Double? }

    let target: String
    let phase: Phase
    let at: Double

    static func begin(_ step: String, at now: Double) -> StepLine { StepLine(target: step, phase: .write, at: now) }
    /// A line that stands already: back in sight, it shows the step there is now, whole.
    static func standing(_ step: String, at now: Double) -> StepLine { StepLine(target: step, phase: .rest, at: now) }

    /// The line at `now`, with `step` the newest there is. `calm` (Reduce Motion): whole steps, no letters.
    func look(_ now: Double, step: String, calm: Bool = false) -> Look {
        let count = target.count
        let spent = max(0, now - at)
        func due(_ done: Int, _ rate: Double) -> Double { max(Timing.frame, Double(done + 1) / rate * 1000 - spent) }
        switch phase {
        case .write:
            let n = calm ? count : Int(spent / 1000 * Timing.write)
            if n < count { return Look(line: self, shown: String(target.prefix(n)), next: due(n, Timing.write)) }
            return Self.standing(target, at: now).look(now, step: step, calm: calm)
        case .rest:
            if step == target { return Look(line: self, shown: target, next: nil) }
            if spent < Timing.hold { return Look(line: self, shown: target, next: Timing.hold - spent) }
            if calm { return Self.standing(step, at: now).look(now, step: step, calm: true) }
            return StepLine(target: target, phase: .erase, at: now).look(now, step: step)
        case .erase:
            let gone = calm ? count : Int(spent / 1000 * Timing.erase)
            if gone < count { return Look(line: self, shown: String(target.prefix(count - gone)), next: due(gone, Timing.erase)) }
            // Deleted: the newest step is next, whatever passed meanwhile.
            return Self.begin(step, at: now).look(now, step: step, calm: calm)
        }
    }
}

/// A bot's bubble while its turn runs: the step it is at, written out on one line. Out of sight nothing runs. VoiceOver reads the
/// whole step, never letters.
struct StepBubble: View {
    let step: String
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scene
    @State private var shown: String
    @State private var line: StepLine?
    @State private var seen = true
    @State private var long = false
    static let longAfter = 2.5

    init(step: String) {
        self.step = step
        _shown = State(initialValue: Motion.stillForTests ? step : "")
    }
    private struct Moment: Equatable { let step: String; let moving: Bool; let calm: Bool }

    var body: some View {
        let moving = seen && scene != .background && !Motion.stillForTests
        StepWords(shown: shown, shines: long && moving && !reduceMotion)
            // One that stands for long gets a light over its words, so the wait is seen to go on.
            .task(id: shown) {
                long = false
                guard shown == step, (try? await Task.sleep(for: .seconds(Self.longAfter))) != nil else { return }
                long = true
            }
            .onScrollVisibilityChange(threshold: 0.01) { seen = $0 }
            .task(id: Moment(step: step, moving: moving, calm: reduceMotion)) {
                guard moving else { line = nil; shown = step; return }
                while !Task.isCancelled {
                    let now = ProcessInfo.processInfo.systemUptime * 1000
                    // Its first line is written; one that comes back into sight stands.
                    let look = (line ?? (shown.isEmpty ? .begin(step, at: now) : .standing(step, at: now))).look(now, step: step, calm: reduceMotion)
                    line = look.line
                    if shown != look.shown { shown = look.shown }
                    guard let next = look.next else { return }
                    try? await Task.sleep(for: .milliseconds(next))
                }
            }
    }
}

/// The bubble with the letters there are: one line, as wide as they are up to a bubble's widest, where it fades.
struct StepWords: View {
    let shown: String
    var shines = false
    var body: some View {
        // An empty text has no height: the line keeps its own while nothing is written.
        Text(shown.isEmpty ? "\u{200B}" : shown).font(.body).foregroundStyle(Theme.subtle).fadesWhenLong(alwaysFade: true)
        .overlay(alignment: .leading) {
            if shines { Text(shown).font(.body).foregroundStyle(.primary).fadesWhenLong(alwaysFade: true).modifier(Shine()).accessibilityHidden(true) }
        }
        .modifier(ReplyBubble(style: .bubbles, wide: false))
    }
}

/// Lets what it is on show only under a soft light that passes over it, again and again.
private struct Shine: ViewModifier {
    @State private var past = false
    func body(content: Content) -> some View {
        content.mask {
            GeometryReader { geo in
                let band = max(60, geo.size.width * 0.5)
                LinearGradient(colors: [.clear, .black, .clear], startPoint: .leading, endPoint: .trailing)
                    .frame(width: band).offset(x: past ? geo.size.width + band * 0.6 : -band)
            }
        }
        .onAppear { withAnimation(.linear(duration: 2).repeatForever(autoreverses: false)) { past = true } }
    }
}
