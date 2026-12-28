import SwiftUI
import UIKit

/// A bot's or agent's reply, drawn as Markdown the way the desktop does: paragraphs, headings, lists, block quotes,
/// fenced code (monospace, scrolling sideways), and bold, italic, code and links inside the lines. Colours are the
/// theme's neutral ones; links are tinted by the caller (`Theme.link`) and open through the system.
///
/// `renderFence`: draws a fenced block in place of its code when it returns a view (a conversation's `openui-lang`
/// blocks inside a quote or a list); without it, or when it returns nil, every fence is the plain code it is. Cards and
/// questions pass none.
struct MarkdownText: View {
    private let blocks: [MarkdownBlock]
    private let speaker: String?
    private let readAsOne: Bool
    private let renderFence: ((MarkdownBlock) -> AnyView?)?
    private var hugs = false
    private var plan = false
    /// Keep a plan's compact headings and spacing, with the same tables as a Code answer.
    func inPlan() -> MarkdownText { var copy = self; copy.plan = true; return copy }
    @Environment(\.replyStyle) private var style
    /// In a bubble the column is as wide as its words, so a short reply is a short bubble.
    func hugging(_ on: Bool) -> MarkdownText { var copy = self; copy.hugs = on; return copy }
    /// `speaker`: who says it, for VoiceOver, which reads the words as drawn (never the Markdown marks).
    init(_ text: String, speaker: String? = nil, renderFence: ((MarkdownBlock) -> AnyView?)? = nil) {
        blocks = Markdown.cachedBlocks(text); self.speaker = speaker; readAsOne = speaker != nil; self.renderFence = renderFence
    }

    /// Some of a reply's blocks (one prose segment of it). `readAsOne`: VoiceOver reads them as one element, led by
    /// `speaker` when there is one.
    init(blocks: [MarkdownBlock], speaker: String?, readAsOne: Bool, renderFence: ((MarkdownBlock) -> AnyView?)? = nil) {
        self.blocks = blocks; self.speaker = speaker; self.readAsOne = readAsOne; self.renderFence = renderFence
    }

    /// Whether a fence here draws as something other than its code (its controls must stay reachable).
    private var headed: Bool { style.hasBubble && blocks.contains(where: \.isHeading) }
    private var hasTable: Bool { blocks.contains { $0.row != nil } }
    private var drawsAFence: Bool { renderFence != nil && blocks.contains(where: Markdown.isVisualFence) }

    @ViewBuilder
    var body: some View {
        // An answer across the page keeps its own room between blocks (`AnswerRhythm`), a bubble the same eight points everywhere.
        let gaps = style == .fullWidth ? AnswerRhythm.gaps(blocks) : nil
        let column = VStack(alignment: .leading, spacing: gaps == nil ? 8 : 0) {
            ForEach(blocks) { b in
                Group {
                if let renderFence, Markdown.isVisualFence(b), let drawn = renderFence(b) {
                    drawn
                } else if let row = b.row {
                    // In a quote, a list or an agent's report: a bot's own table stands in its own bubble (`Markdown.pieces`).
                    if row.header, let table = BotTableWords(Array(blocks.drop { $0.id != b.id })) {
                        let indent = (b.quoteDepth > 0 ? 12 : 0) + 24 * CGFloat(b.listDepth)
                        if style.hasBubble && !plan {
                            BotTable(words: table, taken: 2 * ChatRhythm.horizontal + indent).padding(.leading, indent)
                        } else {
                            CodeTable(words: table).padding(.leading, indent)
                        }
                    }
                } else if readAsOne, headed {
                    // A heading is one for VoiceOver too, so the blocks are read one by one, the first led by who says it.
                    let words = Markdown.plainText([b], spoken: true)
                    MarkdownBlockView(block: b)
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel(b.id == blocks.first?.id ? speaker.map { "\($0): \(words)" } ?? words : words)
                        .accessibilityAddTraits(b.isHeading ? .isHeader : [])
                } else {
                    MarkdownBlockView(block: b)
                }
                }
                .padding(.top, gaps?[b.id] ?? 0)
            }
        }
        .frame(maxWidth: hugs ? nil : .infinity, alignment: .leading)
        if readAsOne, !drawsAFence, !headed, !hasTable {
            let words = Markdown.plainText(blocks, spoken: true)
            column.accessibilityElement(children: .ignore).accessibilityLabel(speaker.map { "\($0): \(words)" } ?? words)
        } else {
            column
        }
    }
}

extension MarkdownBlock {
    var isHeading: Bool { if case .heading = style { return true }; return false }
}

/// The room above each block of an answer drawn across the page in MOSS Code: words stand well apart, a heading holds on to what it
/// opens, the points of a list stay together.
enum AnswerRhythm {
    /// Between two lines of one text: 17 pt words stand 25.7 points apart.
    static let line: CGFloat = 5
    static let words: CGFloat = 29, heading: CGFloat = 26, opened: CGFloat = 14, point: CGFloat = 7, kept: CGFloat = 8

    static func gap(after a: MarkdownBlock, before b: MarkdownBlock) -> CGFloat {
        // The lines of one quote and the rows of one table belong together.
        if a.quoteDepth > 0, b.quoteDepth > 0 { return kept }
        if a.row != nil, b.row != nil { return kept }
        if b.isHeading { return a.isHeading ? opened : heading }
        if a.isHeading { return opened }
        if a.listDepth > 0, b.listDepth > 0 { return point }
        // What introduces a list stands over it, as a heading does.
        if b.listDepth > 0, a.style == .paragraph { return opened }
        if a.style == .paragraph, b.style == .paragraph { return words }
        return opened
    }

    /// By block id; none above the first.
    static func gaps(_ blocks: [MarkdownBlock]) -> [Int: CGFloat] {
        var out: [Int: CGFloat] = [:]
        for (a, b) in zip(blocks, blocks.dropFirst()) { out[b.id] = gap(after: a, before: b) }
        return out
    }
}

/// One block, as Markdown draws it (also the plain code a reply's interface falls back to).
struct MarkdownBlockView: View {
    @Environment(\.codeAppearance) private var codeAppearance
    @Environment(\.replyStyle) private var style
    @Environment(\.personalShard) private var design
    @Environment(\.pageBounds) private var bounds
    /// A list's column across the page: its numbers end where it does, and a point's disc stands in it.
    @ScaledMetric(relativeTo: .body) private var column: CGFloat = 21
    @ScaledMetric(relativeTo: .body) private var disc: CGFloat = 7
    @ScaledMetric(relativeTo: .body) private var discRise: CGFloat = 6
    let block: MarkdownBlock

    var body: some View {
        switch block.style {
        case .code(let language):
            ScrollView(.horizontal, showsIndicators: false) {
                let source = String(block.text.characters)
                Text(codeAppearance.map { CodeColours.coloured(source, language, theme: $0.theme) } ?? AttributedString(source))
                    .font(codeAppearance?.font(.footnote) ?? .system(.footnote, design: .monospaced))
                    .fixedSize(horizontal: true, vertical: true)
                    .padding(.horizontal, 16).padding(.vertical, 11)
            }
            .background(Color.primary.opacity(0.07), in: RoundedRectangle(cornerRadius: 20, style: .continuous))
            .padding(.leading, quoted)
            .overlay(alignment: .leading) { quoteBar }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(language.map { phoneText("Code, {0}: {1}", $0, String(block.text.characters)) } ?? phoneText("Code: {0}", String(block.text.characters)))
        case .rule:
            Divider().padding(.vertical, 4)
        default:
            let across = style == .fullWidth, listed = block.listDepth > 0
            let link = across ? PersonColour.link(for: design) : Theme.link
            HStack(alignment: .firstTextBaseline, spacing: across && listed ? 8 : 6) {
                if listed, across, block.marker == "\u{2022}" || block.marker == "\u{25E6}" {
                    // A point's own disc: the typed one is half its size.
                    Circle().fill(Color.primary).frame(width: disc, height: disc)
                        .frame(width: column * 1.2).frame(width: column, alignment: .leading)
                        .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + discRise }
                        .accessibilityHidden(true)
                } else if listed, across {
                    Text(block.marker ?? " ").frame(minWidth: column, alignment: .trailing).opacity(block.marker == nil ? 0 : 1).accessibilityHidden(block.marker == nil)
                } else if listed {
                    Text(block.marker ?? " ").frame(minWidth: 18, alignment: .trailing).opacity(block.marker == nil ? 0 : 1).accessibilityHidden(block.marker == nil)
                }
                if across, !listed, let url = block.text.runs.first?.link,
                   ["https", "http"].contains(url.scheme?.lowercased() ?? ""),
                   block.text.runs.allSatisfy({ $0.link == url }) {
                    MossGlyph(.browser, size: 17, relativeTo: .body).foregroundStyle(link)
                        .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 2.5 }.padding(.trailing, -1.5).accessibilityHidden(true)
                }
                Group {
                    if block.text.hasFormula {
                        FormulaWords(words: block.text, letters: letters, room: formulaRoom, centred: across && !listed && block.quoteDepth == 0) {
                            across ? Text(Self.quietCode(Self.unlined($0))) : KnownSite.text($0)
                        }
                    } else { across ? Text(Self.quietCode(Self.unlined(block.text))) : KnownSite.text(block.text) }
                }
                    .font(font)
                    .foregroundStyle(block.quoteDepth > 0 ? Theme.subtle : Color.primary).tint(link)
            }
            .lineSpacing(across ? AnswerRhythm.line : 0)
            .padding(.leading, CGFloat(max(0, block.listDepth - 1)) * (across ? 24 : 16) + quoted)
            .overlay(alignment: .leading) { quoteBar }
        }
    }

    /// In MOSS Code a link is told by the person's own colour, with no line under it.
    static func unlined(_ text: AttributedString) -> AttributedString {
        guard text.runs.contains(where: { $0.link != nil }) else { return text }
        var out = text
        for run in text.runs where run.link != nil {
            out[run.range].swiftUI.underlineStyle = nil
            out[run.range].uiKit.underlineStyle = nil
        }
        return out
    }
    /// In MOSS Code a command or a path inside a sentence is quieter than the words around it; one that is a link keeps the link's colour.
    static func quietCode(_ text: AttributedString) -> AttributedString {
        var out = text
        for run in text.runs where run.link == nil && run.inlinePresentationIntent?.contains(.code) == true {
            out[run.range].swiftUI.foregroundColor = Theme.subtle
        }
        return out
    }
    private var quoted: CGFloat { block.quoteDepth > 0 ? 12 : 0 }
    private var quoteBar: some View {
        Rectangle().fill(Theme.subtle.opacity(0.5)).frame(width: 3).opacity(block.quoteDepth > 0 ? 1 : 0).accessibilityHidden(true)
    }
    /// About how wide a line is here: a formula wider than that has a line of its own, to be moved sideways.
    private var formulaRoom: CGFloat {
        let page = min(bounds.isEmpty ? 393 : bounds.width, 760)
        return max(120, (style.hasBubble ? page * 0.70 - 2 * ChatRhythm.horizontal : page - 40) - quoted - 24 * CGFloat(block.listDepth))
    }
    /// The size of `font`.
    private var letters: UIFont.TextStyle {
        guard case .heading(let level) = block.style, !style.hasBubble else { return .body }
        return switch level { case 1: .title2; case 2: .title3; case 3: .headline; default: .subheadline }
    }
    private var font: Font {
        switch block.style {
        // In a bubble a heading doesn't shout: the words' own size, bold, whatever its level.
        case .heading where style.hasBubble: return .body.bold()
        case .heading(let level):
            switch level { case 1: return .title2.bold(); case 2: return .title3.bold(); case 3: return .headline; default: return .subheadline.bold() }
        default: return .body
        }
    }
}
