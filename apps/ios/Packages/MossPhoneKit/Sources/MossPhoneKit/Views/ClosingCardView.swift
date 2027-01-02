import SwiftUI

/// The card a session's agent left as it ended its turn, over the message box: where things stand and, where the person has something to
/// decide, its question with the answers it offers. A press sends that answer as their message. VoiceOver reads it in that order, the cross last.
struct ClosingCardView: View {
    let card: ClosingCard
    let model: ConversationModel
    /// Answered or put away here: gone at once, before the session's row says so.
    @State private var over = false
    @State private var going = false
    @State private var height: CGFloat?
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.verticalSizeClass) private var tall

    /// The message box below it stays in reach: what is longer scrolls.
    private var most: CGFloat { tall == .compact ? 110 : typeSize.isAccessibilitySize ? 380 : 350 }

    var body: some View {
        if !over {
            HStack(alignment: .top, spacing: 0) {
                ScrollView {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(verbatim: Sealed.visible(card.recap)).foregroundStyle(Theme.subtle)
                            .fixedSize(horizontal: false, vertical: true).accessibilitySortPriority(3)
                        if let ask = card.ask {
                            Text(verbatim: Sealed.visible(ask)).fixedSize(horizontal: false, vertical: true).accessibilitySortPriority(2)
                        }
                        if !card.actions.isEmpty {
                            VisualFlow { ForEach(Array(card.actions.enumerated()), id: \.offset) { answer($0.element, first: $0.offset == 0) } }
                                .padding(.top, 6).accessibilityElement(children: .contain).accessibilitySortPriority(1)
                        }
                    }
                    .font(.body).multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.leading, 16).padding(.vertical, 14)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
                }
                .frame(maxHeight: min(height ?? most, most)).scrollBounceBehavior(.basedOnSize).scrollIndicatorsFlash(onAppear: true)
                .accessibilitySortPriority(1)
                Button(action: putAway) { MossGlyph(.close, size: 18).foregroundStyle(Theme.subtle).dynamicTypeSize(...DynamicTypeSize.xLarge).frame(width: 44, height: 44).contentShape(.rect) }
                    .buttonStyle(.plain).contentShape(.hoverEffect, .circle).hoverEffect(.highlight).disabled(going)
                    .accessibilityLabel("Dismiss").accessibilityIdentifier("closing-away").padding(2)
            }
            // The question card's ground and rim (`CodeQuestionView`).
            .background(Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? .secondarySystemBackground : .systemBackground }).opacity(0.92),
                        in: RoundedRectangle(cornerRadius: 28, style: .continuous))
            .cardRim(28)
            .modifier(ComposerChrome(horizontal: 12, bottom: 2, radius: 28))
            .accessibilityElement(children: .contain).accessibilityLabel("Where things stand").accessibilityIdentifier("closing-card")
        }
    }

    private func answer(_ words: String, first: Bool) -> some View {
        Button { Task { if await model.sendPress(words) { over = true } } } label: { ClosingAnswer(words: words, first: first) }
            .buttonStyle(.plain).contentShape(.hoverEffect, .rect(cornerRadius: 22)).hoverEffect(.highlight)
            .disabled(!model.canPress || going)
    }

    private func putAway() {
        going = true
        Task { if await model.putAway(card) { over = true } else { going = false } }
    }
}

/// An answer on the card: the first in the inverse of the canvas. Long words wrap.
struct ClosingAnswer: View {
    let words: String, first: Bool
    var body: some View {
        Text(verbatim: Sealed.visible(words)).font(.body.weight(.medium)).multilineTextAlignment(.center)
            .foregroundStyle(first ? Color(uiColor: .systemBackground) : Color.primary)
            .padding(.horizontal, 18).padding(.vertical, 10).frame(minWidth: 44, minHeight: 44)
            .background(first ? Color.primary : Color.primary.opacity(0.08), in: RoundedRectangle(cornerRadius: 22, style: .continuous))
            .contentShape(.rect(cornerRadius: 22))
    }
}
