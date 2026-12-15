import SwiftUI

/// A name on one line that is drawn whole and, when it does not fit, fades out at its trailing end (as the Mac's does) instead
/// of ending in "…". Only an overflowing name is masked: a name that fits is drawn as it was. At the accessibility text sizes a
/// name keeps its wrap (`wrapLines` lines) and is not faded. VoiceOver still reads the whole name (the text is not cut, only masked).
struct FadingName: ViewModifier {
    @Environment(\.dynamicTypeSize) private var typeSize
    /// How many lines the name may take at the accessibility sizes.
    var wrapLines = 3

    /// The width of the fade at the trailing end.
    static let fadeWidth: CGFloat = 28

    /// Whether a long name fades (off: it ends in "…", as before).
    static let enabled = false

    func body(content: Content) -> some View {
        if !Self.enabled {
            content.lineLimit(typeSize.isAccessibilitySize ? wrapLines : 1)
        } else if typeSize.isAccessibilitySize {
            content.lineLimit(wrapLines)
        } else {
            // The first child is chosen when the name fits at its own width; otherwise the second, which takes the room there
            // is, clips and fades the end of the name.
            ViewThatFits(in: .horizontal) {
                content.lineLimit(1).fixedSize(horizontal: true, vertical: false)
                content.lineLimit(1).fixedSize(horizontal: true, vertical: false)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .clipped()
                    .mask(FadingName.endFade)
            }
        }
    }

    /// Opaque, then clear over the last `fadeWidth` points.
    static var endFade: some View {
        GeometryReader { geo in
            let stop = max(0, 1 - fadeWidth / max(geo.size.width, 1))
            LinearGradient(stops: [.init(color: .black, location: 0), .init(color: .black, location: stop), .init(color: .clear, location: 1)],
                           startPoint: .leading, endPoint: .trailing)
        }
    }
}

extension View {
    /// A session's or bot's name: whole when it fits, faded at its end when it does not.
    func fadesWhenLong(wrapLines: Int = 3) -> some View { modifier(FadingName(wrapLines: wrapLines)) }
}
