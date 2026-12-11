import Foundation
import SwiftUI

/// One block of a reply drawn as Markdown: a paragraph, a heading, a fenced code block, a table row or a rule, with how
/// deep it sits in block quotes and lists. Built from Apple's own Markdown parser (`AttributedString(markdown:)`, full
/// syntax) by walking each run's block presentation intent; nothing else is parsed, and no HTML is ever interpreted.
struct MarkdownBlock: Identifiable, Equatable, Sendable {
    enum Style: Equatable, Sendable {
        case paragraph
        case heading(Int)
        /// A fenced or indented code block; any language tag (OpenUI Lang's among them) is only a name, never acted on.
        case code(language: String?)
        case tableRow
        case rule
    }
    let id: Int
    var style: Style
    var text: AttributedString
    var quoteDepth: Int = 0
    var listDepth: Int = 0
    /// The bullet or number, on the first block of a list item only.
    var marker: String?
}

enum Markdown {
    /// Past this many characters a reply is drawn as plain text (its web addresses still linked), as on Android.
    static let maxChars = 20_000
    /// A line that opens with more than this many quote, list or indent marks is nested past what is drawn as structure.
    static let maxLeadingMarks = 64

    private final class Box { let blocks: [MarkdownBlock]; init(_ b: [MarkdownBlock]) { blocks = b } }
    private static let cache: NSCache<NSString, Box> = { let c = NSCache<NSString, Box>(); c.countLimit = 256; c.totalCostLimit = 4_000_000; return c }()

    /// `blocks`, parsed once per text: a view that is built again (each scroll, each streamed word elsewhere) reuses it.
    static func cachedBlocks(_ source: String) -> [MarkdownBlock] {
        let key = source as NSString
        if let hit = cache.object(forKey: key) { return hit.blocks }
        let parsed = blocks(source)
        cache.setObject(Box(parsed), forKey: key, cost: source.utf8.count)
        return parsed
    }

    /// The words of the blocks as they read once drawn: what VoiceOver says, never the Markdown marks.
    static func plainText(_ blocks: [MarkdownBlock]) -> String {
        blocks.map { b in
            let words = String(b.text.characters)
            switch b.style {
            case .rule: return ""
            case .code: return words
            default: return b.marker.map { "\($0) \(words)" } ?? words
            }
        }.filter { !$0.isEmpty }.joined(separator: "\n")
    }

    /// Whether some line opens with more quote, list and indent marks than `maxLeadingMarks`.
    private static func nestedTooDeep(_ source: String) -> Bool {
        for line in source.split(separator: "\n", omittingEmptySubsequences: true) {
            var n = 0
            for ch in line { if ch == " " || ch == "\t" || ch == ">" || ch == "-" || ch == "*" || ch == "+" { n += 1; if n > maxLeadingMarks { return true } } else { break } }
        }
        return false
    }

    /// A reply drawn as one plain paragraph: its web and mail addresses linked, nothing else read as Markdown.
    private static func plainBlocks(_ source: String) -> [MarkdownBlock] {
        guard !source.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return [] }
        return [MarkdownBlock(id: 0, style: .paragraph, text: Linked.linkified(AttributedString(source)))]
    }

    /// A reply's text as blocks. A reply the parser can't read at all is one plain paragraph; a reply past `maxChars`
    /// or nested past the cap is plain text with its addresses linked.
    static func blocks(_ source: String) -> [MarkdownBlock] {
        if source.utf16.count > maxChars || nestedTooDeep(source) { return plainBlocks(source) }
        let options = AttributedString.MarkdownParsingOptions(
            allowsExtendedAttributes: false,
            interpretedSyntax: .full,
            failurePolicy: .returnPartiallyParsedIfPossible)
        guard let parsed = try? AttributedString(markdown: source, options: options) else {
            return [MarkdownBlock(id: 0, style: .paragraph, text: Linked.linkified(AttributedString(source)))]
        }
        var out: [MarkdownBlock] = []
        var leaf: Int? = nil          // the identity of the block being filled
        var rowKey: Int? = nil        // a table row's identity, while its cells are filled
        var lastItem: Int? = nil      // the list item last given its marker
        var current: MarkdownBlock? = nil
        var lastLeaf: Int? = nil

        func flush() {
            guard var b = current else { return }
            current = nil
            b.text = trimmed(b.text)
            if b.style == .rule || !b.text.characters.isEmpty { out.append(b) }
        }

        for run in parsed.runs {
            let comps = run.presentationIntent?.components ?? []
            let leafID = comps.first?.identity ?? -1
            var key = leafID
            var isCell = false
            if let first = comps.first, case .tableCell = first.kind, comps.count > 1 { key = comps[1].identity; isCell = true }
            if key != (isCell ? rowKey : leaf) || current == nil {
                flush()
                var style: MarkdownBlock.Style = .paragraph
                var quote = 0, lists = 0
                var ordered: [Bool] = []
                var item: (ordinal: Int, id: Int)? = nil
                for c in comps {
                    switch c.kind {
                    case .header(let level): style = .heading(level)
                    case .codeBlock(let hint): style = .code(language: (hint?.isEmpty ?? true) ? nil : hint)
                    case .thematicBreak: style = .rule
                    case .tableCell, .tableRow, .tableHeaderRow: style = .tableRow
                    case .blockQuote: quote += 1
                    case .orderedList: lists += 1; ordered.append(true)
                    case .unorderedList: lists += 1; ordered.append(false)
                    case .listItem(let ordinal): if item == nil { item = (ordinal, c.identity) }
                    default: break
                    }
                }
                var marker: String? = nil
                if let item, item.id != lastItem {
                    lastItem = item.id
                    // The innermost list is the first one met walking outwards: `ordered` was filled innermost first.
                    marker = (ordered.first ?? false) ? "\(item.ordinal)." : (lists > 1 ? "\u{25E6}" : "\u{2022}")
                }
                current = MarkdownBlock(id: out.count, style: style, text: AttributedString(), quoteDepth: quote, listDepth: lists, marker: marker)
                if isCell { rowKey = key; leaf = nil } else { leaf = key; rowKey = nil }
                lastLeaf = nil
            }
            if isCell, let l = lastLeaf, l != leafID { current?.text.append(AttributedString("  |  ")) }
            lastLeaf = leafID
            current?.text.append(AttributedString(parsed[run.range]))
        }
        flush()
        // Ids follow the final order.
        for i in out.indices { out[i] = MarkdownBlock(id: i, style: out[i].style, text: out[i].text, quoteDepth: out[i].quoteDepth, listDepth: out[i].listDepth, marker: out[i].marker) }
        let refused = backslashedAddresses(source)
        return out.map { cleaned($0, refused: refused) }
    }

    /// Links only to the web and mail (the rest are plain words), bare web addresses linked too, and, beside a link whose
    /// words are not where it goes, the real host.
    private static func cleaned(_ b: MarkdownBlock, refused: Set<String> = []) -> MarkdownBlock {
        var b = b
        if case .code = b.style { return b }
        for run in Array(b.text.runs) {
            if let url = run.link, !isOpenable(url) || refused.contains(url.absoluteString.lowercased()) { b.text[run.range].link = nil }
            if run.imageURL != nil { b.text[run.range].imageURL = nil }
        }
        // Where each link ends (a character count from the start) and the host it goes to, when its words aren't it.
        var notes: [(end: Int, host: String)] = []
        var group: (range: Range<AttributedString.Index>, url: URL)? = nil
        func close() {
            guard let g = group else { return }
            group = nil
            let label = String(b.text[g.range].characters).trimmingCharacters(in: .whitespaces).lowercased()
            let goesTo = host(of: g.url)
            if goesTo.isEmpty || label == g.url.absoluteString.lowercased() || label == goesTo { return }
            notes.append((b.text.characters.distance(from: b.text.startIndex, to: g.range.upperBound), goesTo))
        }
        for run in b.text.runs {
            guard let url = run.link else { close(); continue }
            if let g = group, g.url == url, g.range.upperBound == run.range.lowerBound { group = (g.range.lowerBound..<run.range.upperBound, url) }
            else { close(); group = (run.range, url) }
        }
        close()
        b.text = Linked.linkified(b.text)
        for n in notes.reversed() {
            var note = AttributedString(" (\(n.host))")
            note.foregroundColor = .secondary
            note.font = .footnote
            b.text.insert(note, at: b.text.characters.index(b.text.startIndex, offsetBy: n.end))
        }
        return b
    }

    /// The web addresses a reply's links name with a backslash in them, as the parser may hand them on without it (the URL
    /// reader turns `\` into `/`, or drops an escape): each in the forms the link may come back as, lower-cased. A link that
    /// comes back as one of these is no link, as on Android (a browser reads `\` as `/`, so the host can't be told).
    private static func backslashedAddresses(_ source: String) -> Set<String> {
        guard source.contains("\\"), let re = try? NSRegularExpression(pattern: #"\]\(\s*<?([^)\s>]{1,2000})"#) else { return [] }
        var out = Set<String>()
        let ns = source as NSString
        for m in re.matches(in: source, range: NSRange(location: 0, length: ns.length)).prefix(500) {
            let raw = ns.substring(with: m.range(at: 1)).lowercased()
            guard raw.contains("\\"), raw.hasPrefix("http://") || raw.hasPrefix("https://") else { continue }
            out.insert(raw.replacingOccurrences(of: "\\", with: "/"))
            out.insert(raw.replacingOccurrences(of: "\\", with: ""))
            out.insert(raw.replacingOccurrences(of: "\\", with: "%5c"))
        }
        return out
    }

    /// A web link's host (a `user@` before it is not the host), a mail link's address.
    static func host(of url: URL) -> String {
        if url.scheme?.lowercased() == "mailto" {
            let s = url.absoluteString
            return String(s.dropFirst("mailto:".count).prefix { $0 != "?" })
        }
        return (url.host(percentEncoded: false) ?? "").lowercased()
    }

    /// Only the web and mail open. A web address with a backslash is no link either: a browser reads `\` as `/`, so the
    /// host it names can't be told (the parser may have written it as `%5C`).
    static func isOpenable(_ url: URL) -> Bool {
        guard let s = url.scheme?.lowercased() else { return false }
        if s == "mailto" { return true }
        guard s == "https" || s == "http" else { return false }
        let all = url.absoluteString
        return !all.contains("\\") && !all.uppercased().contains("%5C")
    }

    /// The text without the newlines the parser leaves at a block's ends (a code block's own spaces stay).
    private static func trimmed(_ a: AttributedString) -> AttributedString {
        var a = a
        while let last = a.characters.last, last == "\n" || last == "\r" {
            guard let lo = a.characters.index(a.endIndex, offsetBy: -1, limitedBy: a.startIndex) else { break }
            a.removeSubrange(lo..<a.endIndex)
        }
        while let first = a.characters.first, first == "\n" || first == "\r" {
            let hi = a.characters.index(after: a.startIndex)
            a.removeSubrange(a.startIndex..<hi)
        }
        return a
    }
}
