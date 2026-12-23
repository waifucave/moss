import SwiftUI
import UIKit

/// The words of a bot's step: a new step deletes the old words letter by letter and is written in their place, once, and the bubble goes
/// with them in one soft movement. Then it stands, and a soft light runs through the words while the bot is still at it. Pure: the time
/// since the step came (ms), the letters of the old words that were there and the letters of the new ones go in. The desktop's
/// `writtenStep.ts` and Android's `WrittenStep.kt` hold the same rules.
enum WrittenStep {
    /// The pace the owner liked, here only: letters a second, and the time on either side of a moment over which the bubble's width is
    /// evened out (ms). `trail`: how far it is behind the letters (ms), so that it never touches the last one.
    static let write = 42.0, erase = 95.0, soft = 60.0, trail = 15.0
    /// The light: how long it takes through the words, how long it is away (s), and how wide it is, as a part of the words.
    enum Light { static let sweep = 1.7, rest = 0.9, band: CGFloat = 0.5 }

    /// Nothing changes before the bubble's edge can go with it.
    private static let lead = soft - trail
    private static func erased(_ from: Int) -> Double { lead + Double(from) / erase * 1000 }
    /// How long the change takes, until words and bubble stand.
    static func takes(from: Int, to: Int) -> Double { erased(from) + Double(to) / write * 1000 + soft + trail }

    /// Which words are there at `t`, and how many letters of them.
    static func at(_ t: Double, from: Int, to: Int) -> (old: Bool, letters: Int) {
        let gone = erased(from)
        if t < gone { return (true, min(from, Int((Double(from) - max(0, t - lead) / 1000 * erase).rounded(.up)))) }
        return (false, min(to, Int((t - gone) / 1000 * write + 1e-9)))
    }

    /// The width at `t`: evened out over the letters just before and after. `from`, `to`: how wide the first n letters of the old words
    /// that were there, and of the new ones, are; `start`: how wide the words' part of the bubble was drawn.
    static func width(_ t: Double, from: [CGFloat], to: [CGFloat], start: CGFloat) -> CGFloat {
        let had = Double(from.count - 1), gone = erased(from.count - 1), parts = 8
        func part(_ widths: [CGFloat], _ n: Double) -> CGFloat {
            let low = Int(n)
            return widths[low] + (widths[min(low + 1, widths.count - 1)] - widths[low]) * (n - Double(low))
        }
        func at(_ time: Double) -> CGFloat {
            time < gone ? part(from, max(0, min(had, had - (time - lead) / 1000 * erase))) : part(to, min(Double(to.count - 1), (time - gone) / 1000 * write))
        }
        let sum = (0...parts).reduce(CGFloat(0)) { $0 + at(t - trail + (Double($1) / Double(parts) * 2 - 1) * soft) }
        // Where the bubble was on its way itself, it goes on from there.
        return sum / CGFloat(parts + 1) + (start - from[from.count - 1]) * max(0, 1 - t / (2 * soft))
    }
}

/// What a thinking bubble shows of its step: the letters there are, how wide it is drawn, and whether the light runs. Each text is laid
/// out whole, once; only the letters and the ground read this. Its clock runs only while words are written.
@MainActor @Observable
final class Writing {
    private(set) var words = ""
    /// How many letters of them; none: all.
    private(set) var letters: Int?
    /// The words before, while they are deleted.
    private(set) var old: String?
    private(set) var oldLetters: Int?
    /// The bubble's drawn width; none: as wide as it is laid out.
    private(set) var width: CGFloat?
    private(set) var shines = false
    /// The letters that are there.
    @ObservationIgnored private(set) var there = ""
    @ObservationIgnored var room: ChatRoom?
    /// How wide the words were laid out; 0: not yet.
    @ObservationIgnored private var wide: CGFloat = 0
    @ObservationIgnored private var widths: [CGFloat] = [0]
    @ObservationIgnored private var oldWidths: [CGFloat] = [0]
    @ObservationIgnored private var start: CGFloat = 0
    @ObservationIgnored private var began: Double?
    @ObservationIgnored private var runs = false
    @ObservationIgnored private var link: CADisplayLink?
    private static let sides = 2 * ChatRhythm.horizontal

    /// A new step. `moves`: it is written in place of the words there are; otherwise it stands at once.
    func says(_ step: String, moves: Bool) {
        guard step != words else { return }
        ends()
        runs = moves
        let count = there.count
        if moves {
            if old == nil { oldWidths = widths.count > count ? widths : Self.widths(of: words, room: max(wide, 1)); old = words.isEmpty ? nil : words }
            oldWidths = Array(oldWidths.prefix(count + 1))
            oldLetters = oldWidths.count - 1
            start = words.isEmpty ? 0 : (width ?? wide + Self.sides) - Self.sides
            if words.isEmpty { set(0) }
            letters = 0
        } else { old = nil; oldLetters = nil; letters = nil; there = step; width = nil }
        shines = false
        words = step; wide = 0; widths = [0]; began = nil
    }
    /// These words were laid out `wide`.
    func laidOut(_ wide: CGFloat, for text: String) {
        guard text == words, wide > 0 else { return }
        self.wide = wide
        widths = Self.widths(of: words, room: wide)
        if letters == nil { set(wide + Self.sides); shines = runs } else if link == nil { go() }
    }
    /// Whether it may move: in sight, in front, and no Reduce Motion.
    func may(_ on: Bool) {
        guard runs != on else { return }
        runs = on
        if !on { stands() } else if letters == nil, wide > 0 { shines = true }
    }

    private func ends() { link?.invalidate(); link = nil }
    private func stands() {
        ends()
        old = nil; oldLetters = nil; letters = nil; there = words
        if wide > 0 { set(wide + Self.sides) } else { width = nil }
        shines = runs && wide > 0
    }
    private func set(_ wide: CGFloat) {
        if width != wide { width = wide }
        room?.thinkingSize.width = max(wide, room?.thinkingSize.height ?? 0)
    }
    private func go() {
        let l = CADisplayLink(target: Frames(self), selector: #selector(Frames.frame))
        l.preferredFrameRateRange = CAFrameRateRange(minimum: 30, maximum: 60, preferred: 60)
        l.add(to: .main, forMode: .common)
        link = l
    }
    private func tick(_ now: Double) {
        if began == nil { began = now }
        let t = (now - began!) * 1000, from = oldWidths.count - 1, to = widths.count - 1
        if t >= WrittenStep.takes(from: from, to: to) { stands(); return }
        let look = WrittenStep.at(t, from: from, to: to)
        if look.old {
            if oldLetters != look.letters { oldLetters = look.letters; there = String((old ?? "").prefix(look.letters)) }
        } else {
            if old != nil { old = nil; oldLetters = nil }
            if letters != look.letters || there.isEmpty { letters = look.letters; there = String(words.prefix(look.letters)) }
        }
        set(WrittenStep.width(t, from: oldWidths, to: widths, start: start) + Self.sides)
    }

    /// How wide the first letters are, one after the other, in the text's own size. What is cut at the bubble's edge is not written:
    /// nobody would see it.
    private static func widths(of words: String, room: CGFloat) -> [CGFloat] {
        let font = UIFont.preferredFont(forTextStyle: .body)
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

/// The soft light that runs through a step's words. The system moves it by itself: the app draws nothing for it, and there is none while
/// the bubble is out of sight. It is a cover in the bubble's own colour, seen only where there are letters: on dark it keeps them grey
/// and lets them through where the light is; on light it lets them be and makes them paler there.
struct StepLight: UIViewRepresentable {
    func makeUIView(context: Context) -> Cover { Cover() }
    func updateUIView(_ view: Cover, context: Context) {}

    final class Cover: UIView {
        private let light = CAGradientLayer()
        private var made = CGSize.zero
        init() {
            super.init(frame: .zero)
            isUserInteractionEnabled = false
            clipsToBounds = true
            accessibilityElementsHidden = true
            light.startPoint = CGPoint(x: 0, y: 0.5); light.endPoint = CGPoint(x: 1, y: 0.5)
            layer.addSublayer(light)
            colour()
            registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: Cover, _) in view.colour() }
        }
        required init?(coder: NSCoder) { nil }

        private func colour() {
            let dark = traitCollection.userInterfaceStyle == .dark, ground = UIColor(Theme.botBubble).resolvedColor(with: traitCollection)
            let kept = ground.withAlphaComponent(dark ? Theme.stepCover : 0).cgColor, lit = ground.withAlphaComponent(dark ? 0 : 0.62).cgColor
            light.colors = [kept, kept, lit, kept, kept]
        }
        override func layoutSubviews() {
            super.layoutSubviews()
            guard bounds.size != made, bounds.width > 0 else { return }
            made = bounds.size
            // It covers the words wherever the light in its middle is.
            let w = bounds.width, band = w * WrittenStep.Light.band, all = 2 * w + band
            CATransaction.begin(); CATransaction.setDisableActions(true)
            light.frame = CGRect(x: -(w + band), y: 0, width: all, height: bounds.height)
            light.locations = [0, NSNumber(value: Double(w / all)), 0.5, NSNumber(value: Double((w + band) / all)), 1]
            CATransaction.commit()
            let sweep = CABasicAnimation(keyPath: "position.x")
            sweep.fromValue = light.position.x; sweep.toValue = light.position.x + w + band
            sweep.beginTime = WrittenStep.Light.rest; sweep.duration = WrittenStep.Light.sweep
            let again = CAAnimationGroup()
            again.animations = [sweep]
            again.duration = WrittenStep.Light.rest + WrittenStep.Light.sweep
            again.repeatCount = .infinity
            again.isRemovedOnCompletion = false
            again.preferredFrameRateRange = CAFrameRateRange(minimum: 15, maximum: 30, preferred: 30)
            light.add(again, forKey: "light")
        }
    }
}

/// The step's words, as far as they are written.
struct WrittenWords: View {
    let words: String
    /// None: all of them.
    let shown: Int?
    var body: some View { Text(words).textRenderer(Letters(shown: shown, of: words.count)).fadesWhenLong(alwaysFade: true) }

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
