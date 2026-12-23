import SwiftUI

/// The words of a bot's step while it stands: they stand long enough to be read, are deleted letter by letter and written again, for
/// as long as nothing new comes. Pure: the time since the step came (ms) and its number of letters go in; the letters to show, how
/// strong the cursor is and when to look again come out. The desktop's `writtenStep.ts` and Android's `WrittenStep.kt` hold the same
/// rules.
struct WrittenStep: Equatable {
    /// The pace the owner liked, here only: letters a second, how long the words stand (one blink of the cursor), the least time
    /// between two changes (ms).
    enum Pace { static let write = 42.0, erase = 95.0, stand = 1_100.0, frame = 1000.0 / 60 }

    let letters: Int
    let cursor: Double
    let next: Double

    static func at(_ t: Double, letters all: Int) -> WrittenStep {
        let erase = Double(all) / Pace.erase * 1000, write = Double(all) / Pace.write * 1000
        let at = max(0, t).truncatingRemainder(dividingBy: Pace.stand + erase + write)
        func due(_ done: Int, _ rate: Double, _ spent: Double) -> Double { max(Pace.frame, Double(done + 1) / rate * 1000 - spent) }
        if at < Pace.stand {
            let (cursor, next) = blink(at / Pace.stand)
            return WrittenStep(letters: all, cursor: cursor, next: min(next * Pace.stand, Pace.stand - at) + 0.01)
        }
        let gone = at - Pace.stand
        if gone < erase {
            let n = Int(gone / 1000 * Pace.erase)
            return WrittenStep(letters: all - n, cursor: 1, next: due(n, Pace.erase, gone))
        }
        let spent = gone - erase, n = min(all, Int(spent / 1000 * Pace.write))
        return WrittenStep(letters: n, cursor: 1, next: due(n, Pace.write, spent))
    }

    /// The cursor in one blink (0 to 1), and how long until it changes, in blinks.
    private static func blink(_ p: Double) -> (Double, Double) {
        let frame = Pace.frame / Pace.stand, low = 0.1
        func soft(_ x: Double) -> Double { x * x * (3 - 2 * x) }
        if p < 0.45 { return (1, 0.45 - p) }
        if p < 0.65 { return (1 - (1 - low) * soft((p - 0.45) / 0.2), frame) }
        if p < 0.85 { return (low, 0.85 - p) }
        return (low + (1 - low) * soft((p - 0.85) / 0.15), frame)
    }
}

/// The step's words, deleted and written again while they stand. The text is laid out whole, once: only how much of it is drawn
/// changes, so nothing around it is measured again. Out of sight, and under Reduce Motion, they stand.
struct WrittenWords: View {
    let words: String
    let accent: String?
    /// The letters there are now, for what takes the bubble's place.
    let tell: (String) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scene
    @State private var now: WrittenStep?
    @State private var seen = true

    private struct Moment: Equatable { let words: String; let runs: Bool }

    var body: some View {
        let still = reduceMotion || Motion.stillForTests
        Text(words)
            .textRenderer(Letters(shown: now?.letters, of: words.count, cursor: still ? 0 : now?.cursor ?? 1, ink: CardPalette.reply(accent, .figure)))
            .padding(.trailing, Letters.room)
            .fadesWhenLong(alwaysFade: true)
            .padding(.trailing, -Letters.room)
            .onScrollVisibilityChange(threshold: 0.01) { seen = $0 }
            .task(id: Moment(words: words, runs: seen && scene != .background && !still)) {
                now = nil
                tell(words)
                guard seen, scene != .background, !still else { return }
                let began = ProcessInfo.processInfo.systemUptime * 1000, all = words.count
                while !Task.isCancelled {
                    let look = WrittenStep.at(ProcessInfo.processInfo.systemUptime * 1000 - began, letters: all)
                    if now?.letters != look.letters { tell(String(words.prefix(look.letters))) }
                    if now?.letters != look.letters || now?.cursor != look.cursor { now = look }
                    try? await Task.sleep(for: .milliseconds(look.next))
                }
            }
    }

    /// Draws the first letters of a line, and the cursor after them.
    private struct Letters: TextRenderer {
        static let room: CGFloat = 5
        /// None: all of them.
        let shown: Int?
        let of: Int
        let cursor: Double
        let ink: Color

        var displayPadding: EdgeInsets { EdgeInsets(top: 0, leading: Self.room, bottom: 0, trailing: Self.room) }

        func draw(layout: Text.Layout, in context: inout GraphicsContext) {
            guard let line = layout.first else { return }
            var slices: [Text.Layout.RunSlice] = []
            for run in line { for slice in run { slices.append(slice) } }
            // In the order they are read, whichever way they are written.
            slices.sort { a, b in
                guard let a = a.characterIndices.first, let b = b.characterIndices.first else { return false }
                return a < b
            }
            // Two letters may be drawn as one: then as large a part of them.
            let count = shown.map { $0 >= of || of == 0 ? slices.count : slices.count == of ? $0 : slices.count * $0 / of } ?? slices.count
            for slice in slices.prefix(count) { context.draw(slice) }
            guard cursor > 0 else { return }
            let box = line.typographicBounds, back = line.first?.layoutDirection == .rightToLeft
            let from = back ? box.rect.maxX : box.rect.minX
            let at = count == 0 ? from : back ? slices[count - 1].typographicBounds.rect.minX : slices[count - 1].typographicBounds.rect.maxX
            let high = box.ascent + box.descent, bar = CGRect(x: back ? at - 4 : at + 2, y: box.rect.minY + high * 0.08, width: 2, height: high * 0.88)
            context.opacity = cursor
            context.fill(Path(roundedRect: bar, cornerRadius: 1), with: .color(ink))
        }
    }
}
