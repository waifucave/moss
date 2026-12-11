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
}
