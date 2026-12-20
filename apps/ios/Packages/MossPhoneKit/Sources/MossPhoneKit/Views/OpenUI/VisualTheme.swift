import SwiftUI

/// The colours a reply's interface wears: the app's theme tokens and the system's semantic colours only, so light, dark and
/// the largest text sizes all apply. The one other colour is a card's accent, one of the ten names of `CardPalette` (a bot's
/// face colour, or a colour a card, a figure, a series or a button asked for by name): the views put the name in the
/// environment (`visualAccent`) and ask the palette; nothing here holds a value.
enum VisualTheme {
    /// The block's surface, as a file card's.
    static let surface = Color(uiColor: .systemBackground)
    /// The block's hairline border.
    static let hairline = Color.primary.opacity(0.14)
    /// Quiet words: subtitles, hints, labels, a stat's label.
    static let subtle = Theme.subtle
    /// A field's, a row button's and a secondary button's fill.
    static let controlFill = Theme.softButton
    /// A primary button: the text's colour as its fill (black on light, near white on dark), the canvas's as its words.
    static let inverse = Theme.inverse
    static let onInverse = Color(uiColor: .systemBackground)
    /// How a control that waits (the turn runs, or a press is on its way) is drawn.
    static let waitingOpacity = 0.5

    /// A callout's leading bar.
    static func calloutBar(_ variant: VACalloutVariant) -> Color {
        switch variant {
        case .info: return Theme.subtle
        case .success: return Color(uiColor: .systemGreen)
        case .warning: return Theme.waiting
        case .error: return Color(uiColor: .systemRed)
        }
    }

    /// The four neutral shades a chart's series wear, in order (then again), told apart by shade and, for lines, by dash.
    static let series: [Color] = [Color.primary, Theme.subtle, Color.primary.opacity(0.45), Color.primary.opacity(0.25)]
    static let dashes: [[CGFloat]] = [[], [6, 3], [2, 3], [8, 3, 2, 3]]
}

extension EnvironmentValues {
    /// The accent a card wears by default (see `VisualTheme`): one of the ten names, or nil for neutral.
    @Entry var visualAccent: String? = nil
}

/// Shared spacing and hairlines for grouped rows, fields and figures.
extension View {
    func visualSurface(shaded: Bool = false) -> some View {
        let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)
        return background(shaded ? VisualTheme.controlFill : VisualTheme.surface, in: shape)
            .overlay(shape.strokeBorder(VisualTheme.hairline, lineWidth: 0.5).allowsHitTesting(false))
    }
}
