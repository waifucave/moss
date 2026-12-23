import SwiftUI
import UIKit

/// A block of code in a bot's answer: a bubble of its own with the rim, its language and the button that copies it above, the code below
/// in its colours. It is as wide as its longest line, and at most as wide as the conversation: there a long line runs on under the edge
/// and the code moves sideways by itself.
struct CodeBubble: View {
    let code: String
    let language: String?
    @State private var copied = false

    var body: some View {
        WideAsItsWidest {
            HStack(spacing: 0) {
                HStack(spacing: 8) {
                    MossGlyph(.code, size: 17)
                    Text(verbatim: CodeColours.name(language)).font(.footnote.weight(.medium)).fadesWhenLong(alwaysFade: true)
                }
                // To VoiceOver the language is as high as its row: made of its parts it was only as high as its letters.
                .frame(minHeight: 44)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(CodeColours.name(language))
                .accessibilityAddTraits(.isStaticText)
                // However short the code, its language and the button stand well apart.
                Spacer(minLength: 24)
                Button {
                    UIPasteboard.general.string = code
                    copied = true
                } label: {
                    MossGlyph(copied ? .check : .copy, size: 17).frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(copied ? "Copied" : "Copy code")
                .padding(.trailing, -13)
                .task(id: copied) { if copied { try? await Task.sleep(for: .seconds(1.6)); copied = false } }
            }
            .foregroundStyle(Theme.subtle)
            .padding(.horizontal, ChatRhythm.horizontal)
            .frame(minHeight: 44)
            ScrollView(.horizontal, showsIndicators: false) {
                Text(CodeColours.coloured(code, language))
                    .font(.system(.footnote, design: .monospaced)).foregroundStyle(.primary)
                    .lineSpacing(3)
                    .fixedSize()
                    .padding(.horizontal, ChatRhythm.horizontal).padding(.top, 2).padding(.bottom, 16)
            }
            .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(code)
        }
        .clipShape(BubbleRim.shape)
        .modifier(ReplyBubble(style: .bubbles, wide: true, horizontal: 0, vertical: 0, rim: true))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("code-bubble")
    }
}

/// Its parts one under the other, each as wide as the widest of them would like to be, where there is room for that.
private struct WideAsItsWidest: Layout {
    private func width(_ proposal: ProposedViewSize, _ parts: Subviews) -> CGFloat {
        let widest = parts.map { $0.sizeThatFits(.unspecified).width }.max() ?? 0
        return min(widest.rounded(.up), proposal.width ?? .infinity)
    }
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = width(proposal, subviews)
        return CGSize(width: width, height: subviews.reduce(0) { $0 + $1.sizeThatFits(ProposedViewSize(width: width, height: nil)).height })
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for part in subviews {
            let size = part.sizeThatFits(ProposedViewSize(width: bounds.width, height: nil))
            part.place(at: CGPoint(x: bounds.minX, y: y), anchor: .topLeading, proposal: ProposedViewSize(width: bounds.width, height: size.height))
            y += size.height
        }
    }
}
