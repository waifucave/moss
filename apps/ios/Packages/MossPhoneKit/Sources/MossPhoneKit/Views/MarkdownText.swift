import SwiftUI

/// A bot's or agent's reply, drawn as Markdown the way the desktop does: paragraphs, headings, lists, block quotes,
/// fenced code (monospace, scrolling sideways), and bold, italic, code and links inside the lines. Colours are the
/// theme's neutral ones; links are tinted by the caller (`Theme.link`) and open through the system.
struct MarkdownText: View {
    private let blocks: [MarkdownBlock]
    private let speaker: String?
    /// `speaker`: who says it, for VoiceOver, which reads the words as drawn (never the Markdown marks).
    init(_ text: String, speaker: String? = nil) { blocks = Markdown.cachedBlocks(text); self.speaker = speaker }

    @ViewBuilder
    var body: some View {
        let column = VStack(alignment: .leading, spacing: 8) {
            ForEach(blocks) { b in MarkdownBlockView(block: b) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        if let speaker {
            column.accessibilityElement(children: .ignore).accessibilityLabel("\(speaker): \(Markdown.plainText(blocks))")
        } else {
            column
        }
    }
}

private struct MarkdownBlockView: View {
    let block: MarkdownBlock

    var body: some View {
        switch block.style {
        case .code(let language):
            ScrollView(.horizontal, showsIndicators: false) {
                Text(verbatim: String(block.text.characters))
                    .font(.system(.footnote, design: .monospaced))
                    .fixedSize(horizontal: true, vertical: true)
                    .padding(10)
            }
            .background(Color.primary.opacity(0.07), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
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
                Text(block.text).font(font).foregroundStyle(block.quoteDepth > 0 ? Theme.subtle : Color.primary)
            }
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
        case .heading(let level):
            switch level { case 1: return .title2.bold(); case 2: return .title3.bold(); case 3: return .headline; default: return .subheadline.bold() }
        default: return .body
        }
    }
}
