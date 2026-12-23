import SwiftUI
import UIKit

/// The words of a bot's step while it stands: they stand long enough to be read, are deleted letter by letter and written again, for
/// as long as nothing new comes, and the bubble goes with them in one soft movement. Pure: the time since the step came (ms) and its
/// number of letters go in; the letters to show, how wide the bubble is and when to look again come out. The desktop's
/// `writtenStep.ts` and Android's `WrittenStep.kt` hold the same rules.
struct WrittenStep: Equatable {
    /// The pace the owner liked, here only: letters a second, how long the words stand (ms), and the time on either side of a moment
    /// over which the bubble's width is evened out (ms). `trail`: how far it is behind the letters (ms), so that it never
    /// touches the last one.
    enum Pace { static let write = 42.0, erase = 95.0, stand = 1_100.0, soft = 60.0, trail = 15.0 }

    let letters: Int
    /// How long nothing changes, words and width; 0 while they move: look again at the next frame.
    let rest: Double

    /// How many letters there are, in parts of one.
    private static func amount(_ t: Double, _ all: Double) -> Double {
        let erase = all / Pace.erase * 1000, write = all / Pace.write * 1000
        let at = max(0, t).truncatingRemainder(dividingBy: Pace.stand + erase + write)
        if at < Pace.stand { return all }
        let gone = at - Pace.stand
        return gone < erase ? all - gone / 1000 * Pace.erase : min(all, (gone - erase) / 1000 * Pace.write)
    }

    static func at(_ t: Double, letters all: Int) -> WrittenStep {
        let all = Double(all), erased = Pace.stand + all / Pace.erase * 1000, cycle = erased + all / Pace.write * 1000
        let at = max(0, t).truncatingRemainder(dividingBy: cycle), n = amount(t, all)
        let still = at < Pace.stand - Pace.soft && (at >= Pace.soft + Pace.trail || t < cycle)
        return WrittenStep(letters: Int(at < erased ? n.rounded(.up) : n.rounded(.down)), rest: still ? Pace.stand - Pace.soft - at : 0)
    }

    /// The width at `t`: evened out over the letters just before and after. `widths[n]`: how wide the first n letters are.
    static func width(_ t: Double, widths: [CGFloat]) -> CGFloat {
        let all = Double(widths.count - 1), parts = 8
        func at(_ time: Double) -> CGFloat {
            let n = amount(time, all), low = Int(n)
            return widths[low] + (widths[min(low + 1, widths.count - 1)] - widths[low]) * (n - Double(low))
        }
        let sum = (0...parts).reduce(CGFloat(0)) { $0 + at(t - Pace.trail + (Double($1) / Double(parts) * 2 - 1) * Pace.soft) }
        return sum / CGFloat(parts + 1)
    }
}

/// What a thinking bubble shows of its step: the letters there are, and how wide it is drawn. The text and the bubble's place are laid
/// out for the whole words once, so nothing around the bubble is measured again; only the letters and the ground read this. By a clock
/// of its own, which rests while nothing changes, and while the bubble is out of sight.
@MainActor @Observable
final class Writing {
    /// None: all of them.
    private(set) var letters: Int?
    /// The bubble's drawn width; none: as wide as it is laid out.
    private(set) var width: CGFloat?
    @ObservationIgnored private(set) var words = ""
    /// The letters that are there.
    @ObservationIgnored private(set) var there = ""
    @ObservationIgnored var room: ChatRoom?
    @ObservationIgnored private var full: CGFloat = 0
    @ObservationIgnored private var from: CGFloat?
    @ObservationIgnored private var widths: [CGFloat] = []
    @ObservationIgnored private var began: Double?
    @ObservationIgnored private var runs = false
    @ObservationIgnored private var link: CADisplayLink?
    @ObservationIgnored private var wake: Task<Void, Never>?

    /// A new step: it stands whole, and the bubble goes there from the width it has. What was there of the one before is returned.
    func says(_ step: String) -> String? {
        if step == words { return nil }
        let was = words.isEmpty ? nil : there
        words = step; there = step
        if letters != nil { letters = nil }
        return was
    }
    /// The bubble was laid out `wide` for its words.
    func laidOut(_ wide: CGFloat, for step: String, moves: Bool) {
        guard step == words else { return }
        from = moves && full > 0 ? width ?? full : nil
        full = wide; widths = []
        width = from ?? wide
        room?.thinkingSize.width = width!
        start()
    }
    /// Whether it may write: in sight, in front, and no Reduce Motion.
    func may(_ on: Bool) { if runs != on { runs = on; from = nil; start() } }
    func ends() { link?.invalidate(); link = nil; wake?.cancel() }

    private func start() {
        ends(); began = nil
        if full > 0, from != nil || runs { go() }
        if from == nil { stands() }
    }
    private func stands() {
        if letters != nil { letters = nil }
        there = words
        if full > 0 { set(full) }
    }
    private func set(_ wide: CGFloat) {
        if width != wide { width = wide }
        room?.thinkingSize.width = wide
    }
    private func go() {
        let l = CADisplayLink(target: Frames(self), selector: #selector(Frames.frame))
        l.preferredFrameRateRange = CAFrameRateRange(minimum: 30, maximum: 60, preferred: 60)
        l.add(to: .main, forMode: .common)
        link = l
    }
    private func tick(_ now: Double) {
        if began == nil { began = now }
        let t = now - began!
        if let from {
            // On its way from the bubble there was.
            if t < MessageMotion.change { set(from + (full - from) * MessageMotion.changed(t)); return }
            self.from = nil
            stands()
            if !runs { ends(); return }
        }
        if widths.isEmpty { widths = Self.widths(of: words, full: full) }
        let count = widths.count - 1, look = WrittenStep.at(t * 1000, letters: count)
        if look.rest > 0 {
            stands()
            ends()
            wake = Task { [weak self] in
                try? await Task.sleep(for: .milliseconds(look.rest))
                if !Task.isCancelled { self?.go() }
            }
            return
        }
        let all = look.letters >= count
        if letters != (all ? nil : look.letters) { letters = all ? nil : look.letters; there = all ? words : String(words.prefix(look.letters)) }
        set(min(full, WrittenStep.width(t * 1000, widths: widths) + 2 * ChatRhythm.horizontal))
    }

    /// How wide the first letters are, one after the other, in the text's own size. What is cut at the bubble's edge is not written:
    /// nobody would see it.
    private static func widths(of words: String, full: CGFloat) -> [CGFloat] {
        let room = full - 2 * ChatRhythm.horizontal, font = UIFont.preferredFont(forTextStyle: .body)
        func wide(_ s: String) -> CGFloat { (s as NSString).size(withAttributes: [.font: font]).width }
        let whole = wide(words), scale = whole > 0 && whole <= room * 1.02 ? room / whole : 1
        var out: [CGFloat] = [0], said = ""
        for letter in words {
            said.append(letter)
            let w = wide(said) * scale
            if w > room + 1 { out.append(room); break }
            out.append(w)
        }
        return out
    }

    /// The display link holds on to its target: this one lets the bubble go.
    private final class Frames: NSObject {
        weak var writing: Writing?
        init(_ writing: Writing) { self.writing = writing }
        @MainActor @objc func frame(_ link: CADisplayLink) {
            guard let writing else { link.invalidate(); return }
            writing.tick(link.targetTimestamp)
        }
    }
}

/// The step's words, as far as they are written.
struct WrittenWords: View {
    let words: String
    let writing: Writing
    var body: some View { Text(words).textRenderer(Letters(shown: writing.letters, of: words.count)).fadesWhenLong(alwaysFade: true) }

    /// Draws the first letters of a line.
    private struct Letters: TextRenderer {
        /// None: all of them.
        let shown: Int?
        let of: Int

        func draw(layout: Text.Layout, in context: inout GraphicsContext) {
            guard let shown, shown < of else { for line in layout { context.draw(line) }; return }
            guard let line = layout.first else { return }
            var slices: [Text.Layout.RunSlice] = []
            for run in line { for slice in run { slices.append(slice) } }
            // In the order they are read, whichever way they are written.
            slices.sort { a, b in
                guard let a = a.characterIndices.first, let b = b.characterIndices.first else { return false }
                return a < b
            }
            // Two letters may be drawn as one: then as large a part of them.
            for slice in slices.prefix(slices.count == of ? shown : slices.count * shown / of) { context.draw(slice) }
        }
    }
}
