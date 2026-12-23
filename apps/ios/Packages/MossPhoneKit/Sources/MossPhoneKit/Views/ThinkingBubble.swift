import SwiftUI

/// What a bot's thinking bubble says, and when. A step stands at least `Timing.reads`; of the ones that come faster only the newest
/// is shown. A message takes the bubble at once, whatever it says, and the next bubble comes only when nothing has come for
/// `Timing.soon`: a bot that just writes on has none. Pure: the clock (ms) goes in, when to look again comes out; nothing is due
/// while it stands. The desktop's `thinkingLine.ts` and Android's `ThinkingLine.kt` hold the same rules.
struct ThinkingLine: Equatable {
    enum Timing { static let reads = 700.0, soon = 650.0 }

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
        shown = newest; since = now
        return nil
    }
}

/// A bot's bubble while its turn runs: the step it is at, on one line. When the step changes, the same bubble goes softly to its
/// new width while the old words fade in it and the new ones come in. While it stands its words are deleted and written again, and the
/// bubble grows and shrinks with them (`Writing`); it is never narrower than it is high.
struct ThinkingBubble: View {
    let step: String
    var room: ChatRoom?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scene
    @State private var writing = Writing()
    @State private var seen = true
    /// The words before the ones that stand: read as they change, in the very frame they do.
    private final class Said { var step: String?; var before: String? }
    @State private var said = Said()
    private var still: Bool { reduceMotion || Motion.stillForTests }
    private var writes: Bool { seen && scene != .background && !still }

    var body: some View {
        let before = previous()
        Words(text: step, writing: writing, comes: before != nil).id(step)
            .overlay(alignment: .leading) {
                if let before { Words(text: before, goes: true).id("before " + step).fixedSize().accessibilityHidden(true) }
            }
            .padding(.horizontal, ChatRhythm.horizontal).padding(.vertical, ChatRhythm.vertical)
            .onGeometryChange(for: LaidOut.self) { [step] in LaidOut(step: step, width: $0.size.width) } action: { writing.laidOut($0.width, for: $0.step, moves: !still) }
            .modifier(Ground(writing: writing, room: room))
            .onScrollVisibilityChange(threshold: 0.01) { seen = $0 }
            .onChange(of: writes) { _, on in writing.may(on) }
            .onAppear { writing.may(writes) }
            .onDisappear { writing.may(false) }
    }
    private struct LaidOut: Equatable { let step: String; let width: CGFloat }

    private func previous() -> String? {
        if said.step != step {
            writing.room = room; room?.thinkingWriting = writing
            said.before = writing.says(step); said.step = step
        }
        return still ? nil : said.before
    }

    /// The words of one step, as they come in or go.
    private struct Words: View {
        let text: String
        @State private var here: Bool
        private let goes: Bool
        private let writing: Writing?
        init(text: String, writing: Writing? = nil, comes: Bool = false, goes: Bool = false) {
            self.text = text; self.writing = writing; self.goes = goes; _here = State(initialValue: goes || !comes)
        }
        @ViewBuilder private var words: some View {
            if let writing { WrittenWords(words: text, writing: writing) } else { Text(text).fadesWhenLong(alwaysFade: true) }
        }
        var body: some View {
            words.font(.body).foregroundStyle(Theme.subtle)
                .animation(goes ? .linear(duration: MessageMotion.oldWords) : .linear(duration: MessageMotion.newWords).delay(MessageMotion.newWordsAfter)) { $0.opacity(here ? 1 : 0) }
                .onAppear { here = !goes }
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
