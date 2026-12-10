import Foundation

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
    /// A reply's text as blocks. A reply the parser can't read at all is one plain paragraph.
    static func blocks(_ source: String) -> [MarkdownBlock] {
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
        return out.map(cleaned)
    }

    /// Links only to the web and mail (the rest are plain words), and bare web addresses linked too.
    private static func cleaned(_ b: MarkdownBlock) -> MarkdownBlock {
        var b = b
        if case .code = b.style { return b }
        for run in Array(b.text.runs) {
            if let url = run.link, !isOpenable(url) { b.text[run.range].link = nil }
            if run.imageURL != nil { b.text[run.range].imageURL = nil }
        }
        b.text = Linked.linkified(b.text)
        return b
    }

    static func isOpenable(_ url: URL) -> Bool {
        guard let s = url.scheme?.lowercased() else { return false }
        return s == "https" || s == "http" || s == "mailto"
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
