import SwiftUI

/// Cancel, Save, Done in the system's bar. The bar keeps its words at its own size, whatever size the person chose: at the accessibility sizes each is a sign,
/// said by the same word.
/// (`large` is read by the page: inside the bar the text size may be the bar's own.)
struct BarButton: View {
    let words: String
    let sign: MossIcon
    let large: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            if large { MossGlyph(sign, size: 22) } else { Text(words) }
        }
        .accessibilityLabel(words)
    }
}
