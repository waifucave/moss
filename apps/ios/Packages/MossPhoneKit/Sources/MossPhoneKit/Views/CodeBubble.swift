import SwiftUI
import UIKit

/// A block of code in a bot's answer: a bubble of its own with the rim, its language and the button that copies it above, the code below
/// in its colours. A long line runs on under the edge: the code moves sideways by itself.
struct CodeBubble: View {
    let code: String
    let language: String?
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                HStack(spacing: 8) {
                    MossGlyph(.code, size: 17)
                    Text(verbatim: CodeColours.name(language)).font(.footnote.weight(.medium)).fadesWhenLong(alwaysFade: true)
                }
                .accessibilityElement(children: .combine)
                Spacer(minLength: 0)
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
        .frame(maxWidth: .infinity, alignment: .leading)
        .clipShape(BubbleRim.shape)
        .modifier(ReplyBubble(style: .bubbles, wide: true, horizontal: 0, vertical: 0, rim: true))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("code-bubble")
    }
}
