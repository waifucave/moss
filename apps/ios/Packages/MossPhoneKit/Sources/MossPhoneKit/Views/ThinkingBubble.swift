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
/// new width while the old words fade in it and the new ones come in.
struct ThinkingBubble: View {
    let step: String
    var room: ChatRoom?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var width: CGFloat?
    @State private var old: String?
    @State private var oldGone = true
    @State private var newHere = true
    private var still: Bool { reduceMotion || Motion.stillForTests }

    var body: some View {
        words(step)
            .animation(newHere ? .linear(duration: MessageMotion.newWords).delay(MessageMotion.newWordsAfter) : nil) { $0.opacity(newHere ? 1 : 0) }
            .overlay(alignment: .leading) {
                if let old {
                    words(old).fixedSize().accessibilityHidden(true).animation(oldGone ? .linear(duration: MessageMotion.oldWords) : nil) { $0.opacity(oldGone ? 0 : 1) }
                }
            }
            .padding(.horizontal, ChatRhythm.horizontal).padding(.vertical, ChatRhythm.vertical)
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { new in
                if width == nil || still { width = new } else { withAnimation(MessageMotion.changes) { width = new } }
            }
            .modifier(Ground(width: width, room: room))
            .onChange(of: step) { was, _ in
                guard !still else { return }
                old = was; oldGone = false; newHere = false
                Task { @MainActor in await FrameClock.presented(); oldGone = true; newHere = true }
            }
    }

    private func words(_ text: String) -> some View {
        Text(text).font(.body).foregroundStyle(Theme.subtle).fadesWhenLong(alwaysFade: true)
    }

    /// The ground on its way to the words' width; the words are only ever seen inside it.
    private struct Ground: ViewModifier, @preconcurrency Animatable {
        var width: CGFloat?
        let room: ChatRoom?
        var animatableData: CGFloat { get { width ?? 0 } set { if width != nil { width = newValue } } }
        func body(content: Content) -> some View {
            content
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { room?.thinkingSize.height = $0 }
                .clipShape(Strip(width: width)).background(Theme.botBubble, in: Strip(width: width))
                .onChange(of: width, initial: true) { _, now in if let now { room?.thinkingSize.width = now } }
        }
    }
    private struct Strip: Shape {
        let width: CGFloat?
        func path(in rect: CGRect) -> Path {
            RoundedRectangle(cornerRadius: ChatRhythm.radius, style: .continuous).path(in: CGRect(x: rect.minX, y: rect.minY, width: width ?? rect.width, height: rect.height))
        }
    }
}
