import SwiftUI

struct MessageQuote: Equatable {
    let excerpt: String
    let token = UUID()

    init(_ text: String) {
        excerpt = String(text.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ").prefix(200))
    }

    func attaching(to body: String) -> String { "> " + excerpt + "\n\n" + body }

    static func split(_ text: String) -> (quote: String?, body: String) {
        guard text.hasPrefix("> "), let end = text.range(of: "\n\n") else { return (nil, text) }
        let quote = String(text[text.index(text.startIndex, offsetBy: 2)..<end.lowerBound])
        let body = String(text[end.upperBound...])
        guard !quote.isEmpty, !quote.contains("\n"), !body.isEmpty else { return (nil, text) }
        return (quote, body)
    }
}

struct QuoteStrip: View {
    let text: String
    var close: (() -> Void)? = nil

    var body: some View {
        HStack(spacing: 10) {
            Text(verbatim: text).font(.subheadline)
                .foregroundStyle(Theme.subtle)
                .fadesWhenLong(wrapLines: 2)
                .padding(.leading, 10)
                .overlay(alignment: .leading) { Capsule().fill(Theme.subtle).frame(width: 3) }
                .accessibilityLabel("Replying to \(text)")
            if let close {
                Spacer(minLength: 0)
                Button(action: close) {
                    MossGlyph(.dismiss, size: 21).frame(width: 44, height: 44).contentShape(.rect)
                }.buttonStyle(.plain).accessibilityLabel("Cancel reply")
            }
        }
        .padding(.horizontal, 12).padding(.vertical, close == nil ? 8 : 3)
        .background(Theme.softButton, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
}

/// The middle of a message's own bubbles: without the line over them, the word or a reaction under them.
extension VerticalAlignment {
    private enum BubbleMiddle: AlignmentID { static func defaultValue(in d: ViewDimensions) -> CGFloat { d[VerticalAlignment.center] } }
    static let bubbleMiddle = VerticalAlignment(BubbleMiddle.self)
}

struct MessageActions: ViewModifier {
    let message: ChatMessage
    let model: ConversationModel
    @State private var offset: CGFloat = 0
    @State private var crossed = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var words: String {
        if message.text.isEmpty { return message.file?.name ?? message.files.first?.name ?? "" }
        return message.role == .user ? MessageQuote.split(message.text).body : message.text
    }
    private func reply() { model.open(threadOf: message.id, answer: true) }

    func body(content: Content) -> some View {
        if model.kind == .bot, [.user, .bot, .agent].contains(message.role), !words.isEmpty {
            content
                .offset(x: reduceMotion ? 0 : offset)
                .background(alignment: .init(horizontal: .trailing, vertical: .bubbleMiddle)) {
                    MossGlyph(.reply, size: 20)
                        .foregroundStyle(crossed ? Color.primary : Theme.subtle)
                        .opacity(min(1, -offset / 48)).accessibilityHidden(true)
                }
                .contentShape(Rectangle())
                .gesture(HorizontalPan(leftward: true, enabled: !model.gone, changed: { moved, gone in
                    offset = max(-80, min(0, moved))
                    if gone <= -56, !crossed {
                        crossed = true
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    }
                }, ended: { gone, _ in
                    if gone <= -56 { reply() }
                    crossed = false
                    withAnimation(reduceMotion ? nil : .snappy(duration: 0.2)) { offset = 0 }
                }))
                .environment(\.holdsIn, model).environment(\.heldMessage, message.id)
                .accessibilityAction(named: "Reply") { reply() }
        } else { content }
    }
}
