import SwiftUI

/// The colours a reply's interface wears: the app's theme tokens and the system's semantic colours only (no colour of
/// its own, and none of the bot's), so light, dark and the largest text sizes all apply.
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
