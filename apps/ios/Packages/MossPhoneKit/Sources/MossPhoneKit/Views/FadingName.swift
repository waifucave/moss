import SwiftUI

/// A name on one line that is drawn whole and, when it does not fit, fades out at its trailing end (as the Mac's does) instead
/// of ending in "…". Only an overflowing name is faded: a name that fits is drawn as it was. At the accessibility text sizes a
/// name wraps and fades on its last visible line. VoiceOver still reads the whole name (the text is not cut, only clipped).
struct FadingName: ViewModifier {
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.layoutDirection) private var direction
    /// Use nil for a scrolling page where the row can grow with the text.
    var wrapLines: Int? = 3
    /// Fade at every size, the accessibility sizes too (a name in a one-line control that must not grow, like the model chip).
    var alwaysFade = false
    /// A path says the most at its end: that is what shows, and its beginning fades.
    var keepsEnd = false

    /// The width of the fade at the trailing end.
    static let fadeWidth: CGFloat = 28

    func body(content: Content) -> some View {
        if typeSize.isAccessibilitySize && !alwaysFade, let wrapLines {
            content.modifier(FadingLines(lines: wrapLines))
        } else if typeSize.isAccessibilitySize && !alwaysFade {
            content.lineLimit(nil)
        } else {
            // Resolve the shaped text and its direction in the same layout
            // pass. An offscreen render has no later preference-change pass.
            content.lineLimit(1).fixedSize(horizontal: false, vertical: true).hidden()
                .overlayPreferenceValue(Text.LayoutKey.self) { layouts in
                    let reading = layouts.first?.layout.first?.first?.layoutDirection ?? direction
                    let trailing = keepsEnd != (reading != direction)
                    FadeFit(keepsEnd: trailing) {
                        content.lineLimit(1).fixedSize(horizontal: true, vertical: false)
                        LinearGradient(colors: [.clear, .black], startPoint: trailing ? .trailing : .leading, endPoint: trailing ? .leading : .trailing)
                            .blendMode(.destinationOut)
                            .accessibilityHidden(true)
                    }
                    .compositingGroup()
                    .clipped()
                }
        }
    }
}

/// The name at the width it has (never wider than it is offered), and, only when it is longer than that, a strip over its last
/// `FadingName.fadeWidth` points. Decided in layout: nothing is measured after the fact.
struct FadeFit: Layout {
    /// The end shows, and the strip stands over the beginning.
    var keepsEnd = false
    /// The width of the fading strip: none when the name fits (a half point of slack), else the fade's width (never more than the room).
    static func stripWidth(ideal: CGFloat, width: CGFloat) -> CGFloat {
        ideal > width + 0.5 ? min(FadingName.fadeWidth, max(width, 0)) : 0
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let name = subviews.first else { return .zero }
        let ideal = name.sizeThatFits(.unspecified)
        return CGSize(width: min(ideal.width, proposal.width ?? ideal.width), height: ideal.height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard subviews.count == 2 else { return }
        let ideal = subviews[0].sizeThatFits(.unspecified)
        subviews[0].place(at: CGPoint(x: keepsEnd ? min(bounds.minX, bounds.maxX - ideal.width) : bounds.minX, y: bounds.minY), anchor: .topLeading, proposal: ProposedViewSize(width: ideal.width, height: ideal.height))
        let strip = Self.stripWidth(ideal: ideal.width, width: bounds.width)
        subviews[1].place(at: CGPoint(x: keepsEnd ? bounds.minX : bounds.maxX - strip, y: bounds.minY), anchor: .topLeading, proposal: ProposedViewSize(width: strip, height: bounds.height))
    }
}

/// Keep the same line budget at every text size. Measure the limited text,
/// but draw the full layout so SwiftUI never inserts a truncation mark.
struct FadingLines: ViewModifier {
    @Environment(\.layoutDirection) private var direction
    let lines: Int
    var reservesSpace = false
    /// The text itself ends with its last line that shows, where something else stands right under it: laid out whole it lies, unseen, over that.
    var endsThere = false

    func body(content: Content) -> some View {
        content.lineLimit(lines, reservesSpace: reservesSpace).fixedSize(horizontal: false, vertical: true).hidden()
            .overlay(alignment: .topLeading) {
                content.lineLimit(endsThere ? lines : nil).fixedSize(horizontal: false, vertical: true)
                    .textRenderer(TitleLines(lines: lines, fallback: direction))
            }
            .clipped()
    }

    private struct TitleLines: TextRenderer {
        let lines: Int
        let fallback: LayoutDirection
        func draw(layout: Text.Layout, in context: inout GraphicsContext) {
            for (index, line) in layout.prefix(lines).enumerated() {
                guard index == lines - 1, layout.count > lines || layout.isTruncated else { context.draw(line); continue }
                // Ended there, its last sign is the system's mark for what is left out: that one isn't drawn. (From right to left it lies in the fade.)
                let signs = layout.isTruncated && line.first?.layoutDirection != .rightToLeft ? line.flatMap { run in run.indices.map { run[$0] } }.dropLast() : []
                // A wrapped line may stop well before the trailing edge of the column.
                let rect = signs.isEmpty ? line.typographicBounds.rect : signs.map(\.typographicBounds.rect).reduce(CGRect.null) { $0.union($1) }
                let width = min(FadingName.fadeWidth, rect.width / 2)
                guard width > 0 else { context.draw(line); continue }
                let rtl = (line.first?.layoutDirection ?? fallback) == .rightToLeft
                let end = rtl ? rect.minX : rect.maxX
                context.drawLayer { layer in
                    if signs.isEmpty { layer.draw(line) } else { for sign in signs { layer.draw(sign) } }
                    layer.blendMode = .destinationOut
                    layer.fill(Path(rect), with: .linearGradient(Gradient(colors: [.clear, .black]),
                        startPoint: CGPoint(x: end + (rtl ? width : -width), y: 0), endPoint: CGPoint(x: end, y: 0)))
                }
            }
        }
    }
}

struct ConversationTitle: ViewModifier {
    /// It stands right over the page's own words.
    var endsThere = false
    func body(content: Content) -> some View {
        if endsThere { content.modifier(FadingLines(lines: 2, endsThere: true)) } else { content.fadesWhenLong(wrapLines: 2) }
    }
}

/// An icon and a name that fades, for a row of a list. The name alone is measured: a whole `Label` asked there for the size it wants
/// answers with its icon's, and the name would have no room at all.
struct FadingLabel: View {
    let name: String
    let icon: MossIcon
    var wrapLines = 3
    init(_ name: String, moss icon: MossIcon, wrapLines: Int = 3) { self.name = name; self.icon = icon; self.wrapLines = wrapLines }

    var body: some View {
        Label { Text(name).fadesWhenLong(wrapLines: wrapLines) } icon: { Image(uiImage: icon.template(side: 20)).renderingMode(.template) }
    }
}

/// A name in a field of one line. Written in, the field shows it as ever; otherwise its letters are drawn as a name's are, faded at
/// the end where they don't fit, which the system's field ends in "…". The field keeps its value, for VoiceOver and all else.
struct FadesInField: ViewModifier {
    let words: String
    var keepsEnd = false
    /// A vertical field can show all its lines instead of drawing a faded copy over the first.
    var wraps = false
    @FocusState private var writing: Bool

    func body(content: Content) -> some View {
        let drawn = !wraps && !writing && !words.isEmpty
        content.lineLimit(wraps ? nil : 1).focused($writing).foregroundStyle(drawn ? Color.clear : Color.primary)
            .overlay(alignment: .leading) {
                if drawn { Text(verbatim: words).foregroundStyle(Color.primary).modifier(FadingName(alwaysFade: true, keepsEnd: keepsEnd)).allowsHitTesting(false).accessibilityHidden(true) }
            }
    }
}

/// Text of several lines held to about `lines` of them, its foot faded where there is more; the whole of it once `open`.
struct Folded: ViewModifier {
    let open: Bool
    let lines: Int
    @ScaledMetric(relativeTo: .subheadline) private var line: CGFloat = 20
    @State private var height: CGFloat = 0

    func body(content: Content) -> some View {
        let room = CGFloat(lines) * line
        let cut = !open && height > room + line / 2
        content.fixedSize(horizontal: false, vertical: true)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
            .frame(height: cut ? room : nil, alignment: .top)
            .mask { LinearGradient(stops: [.init(color: .black, location: cut ? 1 - 1 / CGFloat(lines) : 1), .init(color: .black.opacity(cut ? 0 : 1), location: 1)], startPoint: .top, endPoint: .bottom) }
    }
}

extension View {
    /// A session's or bot's name: whole when it fits, faded at its end when it does not.
    func fadesWhenLong(wrapLines: Int? = 3, alwaysFade: Bool = false) -> some View { modifier(FadingName(wrapLines: wrapLines, alwaysFade: alwaysFade)) }
}

extension TextField {
    /// `words`: what stands in the field. `keepsEnd`: a path, whose end shows.
    func fadesWhenLong(_ words: String, keepsEnd: Bool = false) -> some View { modifier(FadesInField(words: words, keepsEnd: keepsEnd)) }
}
