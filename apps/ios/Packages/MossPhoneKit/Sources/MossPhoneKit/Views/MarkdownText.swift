import SwiftUI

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
    private var drawsAFence: Bool { renderFence != nil && blocks.contains(where: Markdown.isVisualFence) }

    @ViewBuilder
    var body: some View {
        let column = VStack(alignment: .leading, spacing: 8) {
            ForEach(blocks) { b in
                if let renderFence, Markdown.isVisualFence(b), let drawn = renderFence(b) {
                    drawn
                } else if style.hasBubble, let row = b.row {
                    // In a quote, a list or an agent's report: a bot's own table stands in its own bubble (`Markdown.pieces`).
                    if row.header, let table = BotTableWords(Array(blocks.drop { $0.id != b.id })) {
                        BotTable(words: table, taken: 2 * ChatRhythm.horizontal + (b.quoteDepth > 0 ? 12 : 0) + 24 * CGFloat(b.listDepth))
                            .padding(.leading, (b.quoteDepth > 0 ? 12 : 0) + 24 * CGFloat(b.listDepth))
                    }
                } else if readAsOne, headed {
                    // A heading is one for VoiceOver too, so the blocks are read one by one, the first led by who says it.
                    let words = Markdown.plainText([b])
                    MarkdownBlockView(block: b)
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel(b.id == blocks.first?.id ? speaker.map { "\($0): \(words)" } ?? words : words)
                        .accessibilityAddTraits(b.isHeading ? .isHeader : [])
                } else {
                    MarkdownBlockView(block: b)
                }
            }
        }
        .frame(maxWidth: hugs ? nil : .infinity, alignment: .leading)
        if readAsOne, !drawsAFence, !headed {
            let words = Markdown.plainText(blocks)
            column.accessibilityElement(children: .ignore).accessibilityLabel(speaker.map { "\($0): \(words)" } ?? words)
        } else {
            column
        }
    }
}

extension MarkdownBlock {
    var isHeading: Bool { if case .heading = style { return true }; return false }
}

/// One block, as Markdown draws it (also the plain code a reply's interface falls back to).
struct MarkdownBlockView: View {
    @Environment(\.replyStyle) private var style
    let block: MarkdownBlock

    var body: some View {
        switch block.style {
        case .code(let language):
            ScrollView(.horizontal, showsIndicators: false) {
                Text(verbatim: String(block.text.characters))
                    .font(.system(.footnote, design: .monospaced))
                    .fixedSize(horizontal: true, vertical: true)
                    .padding(.horizontal, 16).padding(.vertical, 11)
            }
            .background(Color.primary.opacity(0.07), in: RoundedRectangle(cornerRadius: 20, style: .continuous))
            .padding(.leading, quoted)
            .overlay(alignment: .leading) { quoteBar }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(language.map { "Code, \($0): \(String(block.text.characters))" } ?? "Code: \(String(block.text.characters))")
        case .rule:
            Divider().padding(.vertical, 4)
        default:
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                if block.listDepth > 0 {
                    Text(block.marker ?? " ").frame(minWidth: 18, alignment: .trailing).opacity(block.marker == nil ? 0 : 1).accessibilityHidden(block.marker == nil)
                }
                if style == .fullWidth, block.listDepth == 0, let url = block.text.runs.first?.link,
                   ["https", "http"].contains(url.scheme?.lowercased() ?? ""),
                   block.text.runs.allSatisfy({ $0.link == url }) {
                    MossGlyph(.browser, size: 15, relativeTo: .footnote).accessibilityHidden(true)
                }
                (style == .fullWidth ? Text(block.text) : KnownSite.text(block.text)).font(font).foregroundStyle(block.quoteDepth > 0 ? Theme.subtle : Color.primary)
            }
            // A 17 pt body on a roughly 26 pt baseline grid in Code.
            .lineSpacing(style == .fullWidth ? 4 : 0)
            .padding(.leading, CGFloat(max(0, block.listDepth - 1)) * 16 + quoted)
            .overlay(alignment: .leading) { quoteBar }
        }
    }

    private var quoted: CGFloat { block.quoteDepth > 0 ? 12 : 0 }
    private var quoteBar: some View {
        Rectangle().fill(Theme.subtle.opacity(0.5)).frame(width: 3).opacity(block.quoteDepth > 0 ? 1 : 0).accessibilityHidden(true)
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
