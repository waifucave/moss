import SwiftUI

/// What a bot's thinking bubble says, and when. A step stands at least `Timing.reads` once it is there; of the ones that come faster
/// only the newest is shown. A message takes the bubble at once, whatever it says, and the next bubble comes only when nothing has come for
/// `Timing.soon`: a bot that just writes on has none. Pure: the clock (ms) goes in, when to look again comes out; nothing is due
/// while it stands. The desktop's `thinkingLine.ts` and Android's `ThinkingLine.kt` hold the same rules.
struct ThinkingLine: Equatable {
    /// `soon`: longer than any pause between two bubbles, so none stands between them.
    enum Timing { static let reads = 700.0, soon = Pace.pause * Pace.long + 50 }

    /// The newest step there is; none once the bot answered.
    private(set) var newest: String?
    /// The words that stand in the bubble; none: there is no bubble.
    private(set) var shown: String?
    private var since = 0.0
    private var quietUntil = 0.0

    mutating func step(_ words: String?, at now: Double) -> Double? { newest = words; return look(now) }
    /// A message came: it was the bubble.
    mutating func said(at now: Double) -> Double? { shown = nil; quietUntil = now + Timing.soon; return look(now) }

    /// What stands at `now`, and how long until it changes by itself.
    mutating func look(_ now: Double) -> Double? {
        guard let newest else { shown = nil; return nil }
        if shown == newest { return nil }
        let due = shown == nil ? quietUntil : since + Timing.reads
        if now < due { return due - now }
        since = shown == nil ? now : now + WrittenStep.change; shown = newest
        return nil
    }
}

/// A bot's bubble while its turn runs: the step it is at, on one line. A new step takes the place of the one before in a blur, and the
/// bubble goes with it (`WrittenStep`); then it stands, with a soft light running through it while the bot is still at it. The bubble is
/// never narrower than it is high.
struct ThinkingBubble: View {
    /// None: the bot is saying something while it uses the computer, and the words before stay.
    let step: String?
    var room: ChatRoom?
    /// While the computer is used: the screen this bubble closes round.
    var screen: ScreenInBubble?
    /// Whose it is, for who hears it; nil: it goes without saying.
    var speaker: String?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scene
    /// The words that stand; the first ones are there at once.
    @State private var words: String?
    @State private var seen = true
    private var moves: Bool { screen?.held == nil && seen && scene != .background && !reduceMotion && !Motion.stillForTests }

    var body: some View {
        let held = screen?.held, there = held ?? words ?? step ?? phoneText("Using the computer")
        ZStack(alignment: .leading) {
            // One line high whatever is there.
            Text(verbatim: " ").accessibilityHidden(true)
            // In the chat the bubble is one element, read with whose it is (`ReadsAsTurn`). The words say the same: a tool that looks at each text finds no second saying.
            Group {
                // Who has control names a computer at its end: it goes on in the next line whatever the letters' size.
                if held != nil { BotScreenLine(words: there, whole: true) } else { Text(verbatim: there).accessibilityLabel(Text(verbatim: speaker.map { "\($0): \(there)" } ?? there)).fadesWhenLong(alwaysFade: true) }
            }
                // The light is a cover over brighter words; without it they are simply grey.
                .foregroundStyle(moves ? Theme.stepUnderLight : Theme.subtle)
                .id(there).transition(BlurFade())
        }
        .font(.body)
        .overlay { if moves { StepLight().padding(.trailing, -ChatRhythm.horizontal) } }
        .padding(.horizontal, ChatRhythm.horizontal).padding(.vertical, ChatRhythm.vertical)
        .frame(minWidth: 48, alignment: .leading)
        .modifier(AroundScreen(screen: screen))
        .onGeometryChange(for: CGSize.self) { $0.size } action: { room?.thinkingSize = $0 }
        .onScrollVisibilityChange(threshold: 0.01) { seen = $0 }
        .onChange(of: step, initial: true) { _, step in
            guard let step else { return }
            room?.thinkingWords = step
            if words != nil, moves { withAnimation(WrittenStep.animation) { words = step } } else { words = step }
        }
    }
}
