import Foundation
import OSLog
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
    /// A table row's cells, each in its column (`text` has them one after the other).
    var row: TableRow? = nil
}

enum Markdown {
    typealias Reader = (String) throws -> AttributedString
    private static let log = Logger(subsystem: Bundle.main.bundleIdentifier ?? "com.waifucave.moss.phone", category: "reply")
    /// Past this many characters a reply is drawn as plain text (its web addresses still linked), as on Android.
    static let maxChars = 20_000
    /// A line that opens with more than this many quote, list or indent marks is nested past what is drawn as structure.
    static let maxLeadingMarks = 64

    private final class Box { let blocks: [MarkdownBlock]; init(_ b: [MarkdownBlock]) { blocks = b } }
    private static let cache: NSCache<NSString, Box> = { let c = NSCache<NSString, Box>(); c.countLimit = 256; c.totalCostLimit = 4_000_000; return c }()

    /// `blocks`, parsed once per text: a view that is built again (each scroll, each streamed word elsewhere) reuses it.
    static func cachedBlocks(_ source: String, reader: Reader? = nil) -> [MarkdownBlock] {
        let key = source as NSString
        if reader == nil, let hit = cache.object(forKey: key) { return hit.blocks }
        #if DEBUG
        CalmWatch.drew("read anew")
        #endif
        let parsed = blocks(source, reader: reader)
        cache.setObject(Box(parsed), forKey: key, cost: source.utf8.count)
        return parsed
    }

    /// Reads what messages say before their rows are drawn, off the main thread: a page of them comes in with its Markdown and its links read.
    static func reads(_ messages: [ChatMessage], bubbles: Bool) async {
        let said = messages.filter { !$0.text.isEmpty }
        await Task.detached(priority: .userInitiated) {
            for m in said {
                switch m.role {
                case .bot where bubbles && !m.markdownOnly: _ = cachedBlocks(m.withWholeTable.text)
                case .bot, .agent: _ = cachedBlocks(m.text)
                case .user where bubbles: _ = Linked.attributed(MessageQuote.split(m.wordsAlone).body)
                default: break
                }
            }
        }.value
    }

    /// The words of the blocks as they read once drawn, never the Markdown marks. `spoken`: what VoiceOver says, a formula by what it means.
    static func plainText(_ blocks: [MarkdownBlock], spoken: Bool = false) -> String {
        blocks.map { b in
            let words = spoken ? b.text.spoken : String(b.text.characters)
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
    static func blocks(_ source: String, reader: Reader? = nil) -> [MarkdownBlock] {
        if source.utf16.count > maxChars || nestedTooDeep(source) { return plainBlocks(source) }
        let held: (text: String, formulas: [String])?
        do { held = try Formulas.held(source) } catch {
            log.warning("Formula reading failed (invalid range)")
            return plainBlocks(source)
        }
        let options = AttributedString.MarkdownParsingOptions(
            allowsExtendedAttributes: false,
            interpretedSyntax: .full,
            failurePolicy: .returnPartiallyParsedIfPossible)
        let parsed: AttributedString
        do {
            if let reader { parsed = try reader(held?.text ?? source) }
            else { parsed = try AttributedString(markdown: held?.text ?? source, options: options) }
        } catch {
            // An error's description may include the source. Keep only a fixed kind.
            if error is CocoaError { log.warning("Markdown reading failed (CocoaError)") }
            else { log.warning("Markdown reading failed (Error)") }
            return plainBlocks(source)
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
            if let cells = b.row?.cells { b.row?.cells = cells.map(trimmed) }
            if b.style == .rule || !b.text.characters.isEmpty { out.append(b) }
        }

        for run in parsed.runs {
            let comps = run.presentationIntent?.components ?? []
            let leafID = comps.first?.identity ?? -1
            var key = leafID
            var isCell = false, column = 0
            if let first = comps.first, case .tableCell(let at) = first.kind, comps.count > 1 { key = comps[1].identity; isCell = true; column = at }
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
                current = MarkdownBlock(id: out.count, style: style, text: AttributedString(), quoteDepth: quote, listDepth: lists, marker: marker, row: isCell ? TableRow(comps) : nil)
                if isCell { rowKey = key; leaf = nil } else { leaf = key; rowKey = nil }
                lastLeaf = nil
            }
            if isCell, let l = lastLeaf, l != leafID { current?.text.append(AttributedString("  |  ")) }
            lastLeaf = leafID
            current?.text.append(AttributedString(parsed[run.range]))
            if isCell {
                guard let cells = current?.row?.cells, cells.indices.contains(column) else {
                    log.warning("Table reading failed (invalid column)")
                    return plainBlocks(source)
                }
                current?.row?.cells[column].append(AttributedString(parsed[run.range]))
            }
        }
        flush()
        // Ids follow the final order.
        for i in out.indices { out[i] = MarkdownBlock(id: i, style: out[i].style, text: out[i].text, quoteDepth: out[i].quoteDepth, listDepth: out[i].listDepth, marker: out[i].marker, row: out[i].row) }
        return out.map { b in
            var b = cleaned(b)
            if let cells = b.row?.cells { b.row?.cells = cells.map { cleaned(MarkdownBlock(id: 0, style: .paragraph, text: $0)).text } }
            if let held {
                let code = if case .code = b.style { true } else { false }
                b.text = Formulas.back(b.text, held.formulas, code: code)
                if let cells = b.row?.cells { b.row?.cells = cells.map { Formulas.back($0, held.formulas) } }
            }
            return b
        }
    }

    /// Links only to the web and mail (the rest are plain words), bare web addresses linked too. A link shows its words alone.
    private static func cleaned(_ b: MarkdownBlock) -> MarkdownBlock {
        var b = b
        if case .code = b.style { return b }
        for run in Array(b.text.runs) {
            if let url = run.link, !isOpenable(url) { b.text[run.range].link = nil }
            // A link is the text colour, underlined (as on the desktop).
            if b.text[run.range].link != nil { b.text[run.range].underlineStyle = .single }
            if run.imageURL != nil { b.text[run.range].imageURL = nil }
        }
        b.text = Linked.linkified(b.text)
        return b
    }

    /// Where a link goes, as the desktop's `targetOf` says it: a web link's host with its port (a `user@` before it is
    /// not the host), a mail link's address. The same rule as a reply's interface (`VisualLinks`).
    static func host(of url: URL) -> String { VisualLinks.target(of: url) ?? "" }

    /// Only the web (with a host) and mail open: the desktop's `safeLink`, the rule every surface keeps (`VisualLinks.safe`).
    static func isOpenable(_ url: URL) -> Bool { VisualLinks.safe(url.absoluteString) != nil }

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

/// A reply cut where it holds a top-level `openui-lang` block: the prose around it, drawn in the bubble, and each such
/// block, drawn in its own slot outside the bubble (VisualBlock). A fence inside a quote or a list is not cut out: it
/// stays in its prose and draws in place.
enum MarkdownSegment {
    case prose([MarkdownBlock])
    case visual(code: String, block: MarkdownBlock)
}

/// A bot's reply as it stands in its conversation: words, a bubble for each paragraph, and components, each on its own between them.
enum ReplyPiece {
    case words([MarkdownBlock])
    case part(BasicPart)

    /// What of it is quoted and copied; none for what is no words (a row of photos).
    var said: String {
        switch self {
        case .words(let blocks): Markdown.plainText(blocks)
        case .part(.links(let items)), .part(.map(let items)): items.map { [$0.title, $0.url].compactMap { $0 }.joined(separator: " ") }.joined(separator: "\n")
        case .part(.session(let all)): all.map(\.title).joined(separator: "\n")
        case .part: ""
        }
    }
    /// The same for the line of a reply to it, and for the bot: a table and a map say what they are first.
    var inReply: String {
        switch self {
        case .words(let blocks):
            guard let table = BotTableWords(blocks) else { return said }
            return "Table: " + ([table.head] + table.rows).map { $0.map(BotTableWords.words).joined(separator: ", ") }.joined(separator: "\n")
        case .part(.links(let items)): return items.compactMap(\.title).joined(separator: "\n")
        case .part(.map(let items)): return "Map: " + items.compactMap(\.title).joined(separator: ", ")
        case .part: return said
        }
    }
}

extension Markdown {
    private enum Kind { case paragraph, heading, list, table, code, quote }
    private static func kind(_ b: MarkdownBlock) -> Kind {
        if b.quoteDepth > 0 { return .quote }
        if b.listDepth > 0 { return .list }
        switch b.style {
        case .heading: return .heading
        case .code: return .code
        case .tableRow: return .table
        case .paragraph, .rule: return .paragraph
        }
    }
    /// The code these blocks are, when they are one block of it and nothing else.
    static func codeAlone(_ blocks: [MarkdownBlock]) -> (text: AttributedString, language: String?)? {
        guard blocks.count == 1, ownCode(blocks[0]), case .code(let language) = blocks[0].style else { return nil }
        return (blocks[0].text, language)
    }
    /// Code that stands in a bubble of its own: in the answer itself or in a list's item, below the item's words. An interactive block and
    /// a component that can't be read aren't it.
    private static func ownCode(_ b: MarkdownBlock) -> Bool {
        guard case .code(let language) = b.style, b.quoteDepth == 0 else { return false }
        return language != VisualLibrary.fenceTag && language != "moss-bot" && (b.listDepth == 0 || b.listDepth == 1 && b.marker == nil)
    }

    /// Whether a block stands in the bubble of the block before it.
    private static func joins(_ before: Kind, _ kind: Kind) -> Bool {
        if before == .heading { return true }
        switch kind {
        case .list, .code: return before != .quote && before != .table
        case .quote: return before == .quote
        case .paragraph, .heading, .table: return false
        }
    }

    /// The reply's pieces in the order it was written: it reads like someone texting. Every paragraph is a piece of its own; a
    /// heading stays with what follows it, a list with the paragraph that introduces it, and a quote whole; a table and code stand
    /// on their own, below the words that lead to them, code in a list's item too: the list goes on in the next bubble. A
    /// rule between bubbles isn't drawn: the gap is one. A malformed component is words. The desktop's `replyPieces` and
    /// Android's hold the same rules.
    static func pieces(_ blocks: [MarkdownBlock]) -> [ReplyPiece] {
        var out: [ReplyPiece] = [], run: [MarkdownBlock] = []
        var before: Kind?
        func flush() { if !run.isEmpty { out.append(.words(run.map(keepingLines))) }; run = []; before = nil }
        for each in blocks {
            var b = each
            let top = b.quoteDepth == 0 && b.listDepth == 0
            if top, b.style == .rule { flush(); continue }
            if top, b.style == .code(language: "moss-bot"), let part = BasicPart.parse(String(b.text.characters)) {
                flush(); out.append(.part(part)); continue
            }
            if top, let row = b.row {
                if row.header || before != .table { flush() }
                run.append(b); before = .table; continue
            }
            if ownCode(b) {
                flush()
                b.listDepth = 0
                out.append(.words([b])); continue
            }
            // An item's own words after its code: they lead the next bubble, without the room for a number.
            if run.isEmpty, b.listDepth == 1, b.quoteDepth == 0, b.marker == nil, b.style == .paragraph { b.listDepth = 0 }
            let kind = kind(b)
            if let before, joins(before, kind) {} else { flush() }
            run.append(b)
            before = kind
        }
        flush()
        return out
    }

    /// A line of its own stays one, as someone texting breaks it: the parser reads a single line break in a paragraph as a space (and marks it).
    static func keepingLines(_ b: MarkdownBlock) -> MarkdownBlock {
        guard b.row == nil, b.text.runs.contains(where: { $0.inlinePresentationIntent?.contains(.softBreak) == true }) else { return b }
        var b = b, text = AttributedString()
        for run in b.text.runs {
            var part = AttributedString(b.text[run.range])
            if run.inlinePresentationIntent?.contains(.softBreak) == true { part = AttributedString("\n", attributes: run.attributes); part.inlinePresentationIntent = nil }
            text.append(part)
        }
        b.text = text
        return b
    }

    /// Whether a block is an `openui-lang` fence (exactly that tag).
    static func isVisualFence(_ b: MarkdownBlock) -> Bool { b.style == .code(language: VisualLibrary.fenceTag) }

    /// The blocks as segments, in order: runs of prose, and each top-level `openui-lang` fence on its own.
    static func segments(_ blocks: [MarkdownBlock]) -> [MarkdownSegment] {
        var out: [MarkdownSegment] = [], prose: [MarkdownBlock] = []
        for b in blocks {
            if isVisualFence(b) || b.style == .code(language: "moss-bot"), b.quoteDepth == 0, b.listDepth == 0 {
                if !prose.isEmpty { out.append(.prose(prose)); prose = [] }
                out.append(.visual(code: String(b.text.characters), block: b))
            } else {
                prose.append(b)
            }
        }
        if !prose.isEmpty { out.append(.prose(prose)) }
        return out
    }
}
