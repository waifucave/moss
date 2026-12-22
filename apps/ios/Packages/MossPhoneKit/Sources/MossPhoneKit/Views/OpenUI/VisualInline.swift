import Foundation
import SwiftUI

// The texts of a card that take inline Markdown: bold, italic, code and links (the desktop's client/openui/inline.tsx). Only the
// inline half of Markdown is read: a heading mark, a list or quote mark, a rule or an image mark stays the characters it is, and
// markup of the page's own kind is never read. A card has no strike-through, so `~` is kept as typed. A link goes through the one
// link rule (`VisualLinks.safe`) and shows the real host beside words that are not it; in a row that is itself pressable it shows
// as its words and where it goes, never as a link inside the button.
enum VisualInline {
    /// A string with none of these characters has no inline Markdown in it: it is drawn as it is.
    private static let significant = CharacterSet(charactersIn: "*_`[\\<&~")

    /// `text` as styled words. `links` false draws a link as its words (nothing to press); `notes` false leaves out the host
    /// note after a link whose words are not where it goes (for the words a screen reader says).
    static func attributed(_ text: String, links: Bool = true, notes: Bool = true) -> AttributedString {
        let source = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard source.rangeOfCharacter(from: significant) != nil else { return AttributedString(source) }
        // Strike-through and an image's mark stay the characters typed: the mark is escaped before the parser reads it.
        let escaped = source.replacingOccurrences(of: "~", with: "\\~").replacingOccurrences(of: "![", with: "\\![")
        var options = AttributedString.MarkdownParsingOptions()
        options.interpretedSyntax = .inlineOnlyPreservingWhitespace
        options.failurePolicy = .returnPartiallyParsedIfPossible
        guard var out = try? AttributedString(markdown: escaped, options: options) else { return AttributedString(source) }
        // Each link as one group of runs: where it ends (a count of characters from the start), and the host to name beside it.
        var groups: [(range: Range<AttributedString.Index>, url: URL)] = []
        for run in out.runs {
            guard let url = run.link else { continue }
            if let last = groups.last, last.url == url, last.range.upperBound == run.range.lowerBound {
                groups[groups.count - 1].range = last.range.lowerBound..<run.range.upperBound
            } else {
                groups.append((run.range, url))
            }
        }
        var hosts: [(end: Int, host: String)] = []
        for g in groups {
            let safe = VisualLinks.safe(g.url.absoluteString)
            if let safe, notes, let host = VisualLinks.target(of: safe), !host.isEmpty {
                let words = String(out[g.range].characters).trimmingCharacters(in: .whitespaces)
                if !VisualLinks.wordsShowTarget(words, safe) {
                    hosts.append((out.characters.distance(from: out.startIndex, to: g.range.upperBound), host))
                }
            }
            out[g.range].link = (links && safe != nil) ? safe : nil
            out[g.range].underlineStyle = out[g.range].link != nil ? .single : nil
        }
        for n in hosts.reversed() {
            var note = AttributedString(" (\(n.host))")
            note.foregroundColor = VisualTheme.subtle
            note.font = .footnote
            out.insert(note, at: out.characters.index(out.startIndex, offsetBy: n.end))
        }
        return out
    }

    /// The words a screen reader says for `text`: its characters with the marks gone, and no host note.
    static func spoken(_ text: String) -> String { String(attributed(text, links: false, notes: false).characters) }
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
