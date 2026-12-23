import SwiftUI

/// What a bot's thinking bubble says, and when. A step stands at least `Timing.reads` once it is written; of the ones that come faster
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
        since = now + WrittenStep.takes(from: shown?.count ?? 0, to: newest.count); shown = newest
        return nil
    }
}

/// A bot's bubble while its turn runs: the step it is at, on one line. The words of a new step are written once in place of the ones
/// before, and the bubble goes with them (`Writing`); then they stand, with a soft light running through them while the bot is still
/// at it. The bubble is never narrower than it is high.
struct ThinkingBubble: View {
    let step: String
    var room: ChatRoom?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scene
    @State private var writing = Writing()
    @State private var seen = true
    private var writes: Bool { seen && scene != .background && !reduceMotion && !Motion.stillForTests }

    var body: some View {
        Lines(writing: writing)
            .padding(.horizontal, ChatRhythm.horizontal).padding(.vertical, ChatRhythm.vertical)
            .modifier(Ground(writing: writing, room: room))
            .onScrollVisibilityChange(threshold: 0.01) { seen = $0 }
            .onChange(of: writes, initial: true) { _, on in writing.may(on) }
            .onChange(of: step, initial: true) { _, step in
                writing.room = room; room?.thinkingWriting = writing
                writing.says(step, moves: writes)
            }
            .onDisappear { writing.may(false) }
    }

    /// The words there are: the ones that go, or the ones that come or stand.
    private struct Lines: View {
        let writing: Writing
        var body: some View {
            ZStack(alignment: .leading) {
                // One line high whatever is there.
                Text(verbatim: " ").accessibilityHidden(true)
                if let old = writing.old { line(old, writing.oldLetters).accessibilityHidden(true) }
                line(writing.words, writing.letters)
                    .overlay { if writing.shines { StepLight() } }
            }
            .font(.body)
        }
        private struct LaidOut: Equatable { let words: String; let width: CGFloat }
        private func line(_ words: String, _ letters: Int?) -> some View {
            WrittenWords(words: words, shown: letters).foregroundStyle(writing.shines ? Theme.stepUnderLight : Theme.subtle)
                .onGeometryChange(for: LaidOut.self) { [words] in LaidOut(words: words, width: $0.size.width) } action: { writing.laidOut($0.width, for: $0.words) }
        }
    }

    /// The ground as wide as it is now; the words are only ever seen inside it.
    private struct Ground: ViewModifier {
        let writing: Writing
        let room: ChatRoom?
        func body(content: Content) -> some View {
            let strip = Strip(width: writing.width)
            content
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { room?.thinkingSize.height = $0 }
                .clipShape(strip).background(Theme.botBubble, in: strip)
        }
    }
    private struct Strip: Shape {
        let width: CGFloat?
        func path(in rect: CGRect) -> Path {
            RoundedRectangle(cornerRadius: ChatRhythm.radius, style: .continuous)
                .path(in: CGRect(x: rect.minX, y: rect.minY, width: min(rect.width, max(width ?? rect.width, rect.height)), height: rect.height))
        }
    }
}
