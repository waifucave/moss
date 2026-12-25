import Foundation
import SwiftUI

// The texts of a card that take inline Markdown: bold, italic, code and links (the desktop's client/openui/inline.tsx). Only the
// inline half of Markdown is read: a heading mark, a list or quote mark, a rule or an image mark stays the characters it is, and
// markup of the page's own kind is never read. A card has no strike-through, so `~` is kept as typed. A link goes through the one
// link rule (`VisualLinks.safe`) and shows its words alone; in a row that is itself pressable it is only its words, never a link
// inside the button.
enum VisualInline {
    /// A string with none of these characters has no inline Markdown in it: it is drawn as it is.
    private static let significant = CharacterSet(charactersIn: "*_`[\\<&~")

    /// `text` as styled words. `links` false draws a link as its words (nothing to press).
    static func attributed(_ text: String, links: Bool = true) -> AttributedString {
        let source = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard source.rangeOfCharacter(from: significant) != nil else { return AttributedString(source) }
        // Strike-through and an image's mark stay the characters typed: the mark is escaped before the parser reads it.
        let escaped = source.replacingOccurrences(of: "~", with: "\\~").replacingOccurrences(of: "![", with: "\\![")
        var options = AttributedString.MarkdownParsingOptions()
        options.interpretedSyntax = .inlineOnlyPreservingWhitespace
        options.failurePolicy = .returnPartiallyParsedIfPossible
        guard var out = try? AttributedString(markdown: escaped, options: options) else { return AttributedString(source) }
        for run in Array(out.runs) {
            guard let url = run.link else { continue }
            let safe = links ? VisualLinks.safe(url.absoluteString) : nil
            out[run.range].link = safe
            out[run.range].underlineStyle = safe != nil ? .single : nil
        }
        return out
    }

    /// The words a screen reader says for `text`: its characters with the marks gone.
    static func spoken(_ text: String) -> String { String(attributed(text, links: false).characters) }
}

/// A card's text drawn as inline Markdown (see `VisualInline`); a link opens through the system's URL handler, as a reply's do.
struct VisualInlineText: View {
    let text: String
    var links = true
    @Environment(\.visualAccent) private var accent
    var body: some View {
        Text(VisualInline.attributed(text, links: links)).tint(CardPalette.reply(accent, .text))
    }
}
