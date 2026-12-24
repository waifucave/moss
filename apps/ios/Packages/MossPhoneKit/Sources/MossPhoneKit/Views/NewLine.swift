import SwiftUI

/// Before the first thing that came since the person last saw the session's end: the word between two thin waves, in their own colour.
struct NewLine: View {
    static let id = "new-line"
    @Environment(\.personalShard) private var design
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var run = false

    var body: some View {
        HStack(spacing: 11) {
            wave
            Text("New").font(.footnote)
            wave
        }
        .foregroundStyle(PersonColour.line(for: design))
        .padding(.vertical, 10)
        .accessibilityElement(children: .ignore).accessibilityLabel("New").accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier(Self.id)
        .onAppear { run = true }
    }

    /// It runs by three waves as it comes; then it lies still.
    private var wave: some View {
        Wave(shift: run || reduceMotion || Motion.stillForTests ? 3 : 0).stroke(lineWidth: 1).opacity(0.7)
            .frame(height: 4).frame(maxWidth: .infinity).clipped()
            .animation(reduceMotion || Motion.stillForTests ? nil : .easeOut(duration: 2.4), value: run)
    }

    private struct Wave: Shape {
        /// In waves.
        var shift: Double
        var animatableData: Double { get { shift } set { shift = newValue } }
        func path(in rect: CGRect) -> Path {
            var path = Path()
            for x in stride(from: rect.minX, through: rect.maxX, by: 1) {
                let at = CGPoint(x: x, y: rect.midY - sin((x / 12 + shift) * 2 * .pi) * 1.2)
                if x == rect.minX { path.move(to: at) } else { path.addLine(to: at) }
            }
            return path
        }
    }
}

/// The person's own colour, their shard's seam, for what is thin or small on the conversation's ground: darker in light and lighter in dark
/// as far as it takes to read there.
@MainActor
enum PersonColour {
    static func line(for design: ShardDesign?) -> Color { reads(UIColor(ShardLibrary.shared.accent(for: design))) }

    /// The same for words to press. A blue seam stays in the shard itself: a link is never blue (Android's `codeAccent`).
    static func link(for design: ShardDesign?) -> Color {
        let seam = UIColor(ShardLibrary.shared.accent(for: design))
        return reads(isBlue(seam) ? UIColor(red: 0xE7 / 255, green: 0x6F / 255, blue: 0x81 / 255, alpha: 1) : seam)
    }
    nonisolated static func isBlue(_ colour: UIColor) -> Bool {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        colour.getRed(&r, green: &g, blue: &b, alpha: &a)
        return b > r && b > g
    }

    private static func reads(_ seam: UIColor) -> Color {
        Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? readable(seam.resolvedColor(with: $0), on: 0.012, towards: 1) : readable(seam.resolvedColor(with: $0), on: 1, towards: 0) })
    }

    /// `colour` moved towards black or white until it stands 4.5 to 1 against a ground of this luminance.
    nonisolated static func readable(_ colour: UIColor, on ground: CGFloat, towards end: CGFloat) -> UIColor {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        colour.getRed(&r, green: &g, blue: &b, alpha: &a)
        for step in 0...20 {
            let mixed = [r, g, b].map { $0 + (end - $0) * CGFloat(step) / 20 }
            let light = luminance(mixed), ratio = (max(light, ground) + 0.05) / (min(light, ground) + 0.05)
            if ratio >= 4.5 { return UIColor(red: mixed[0], green: mixed[1], blue: mixed[2], alpha: 1) }
        }
        return UIColor(white: end, alpha: 1)
    }
    nonisolated static func luminance(_ rgb: [CGFloat]) -> CGFloat {
        let l = rgb.map { $0 <= 0.04045 ? $0 / 12.92 : pow(($0 + 0.055) / 1.055, 2.4) }
        return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2]
    }
}

/// A row that may be new says when it comes into view and goes out of it.
struct ComesIntoView: ViewModifier {
    let fresh: SessionFresh?
    let seq: Int64?
    func body(content: Content) -> some View {
        if let fresh, let seq, seq > fresh.floor, !EarlierShown.isShown(seq) {
            content.onScrollVisibilityChange(threshold: 0.02) { fresh.sees(seq, inView: $0) }.onDisappear { fresh.sees(seq, inView: false) }
        } else { content }
    }
}
