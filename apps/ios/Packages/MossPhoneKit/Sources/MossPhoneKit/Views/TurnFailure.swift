import SwiftUI
import UIKit

/// A bot's warning occupies an answer's place. A coding session keeps its line.
struct TurnFailure: View {
    let message: ChatMessage
    let model: ConversationModel
    let card: Bool
    @State private var details = false
    private var wide: CGFloat { UIDevice.current.userInterfaceIdiom == .phone ? .infinity : 340 }
    private var done: Bool { model.shortenedAfter == message.id }
    private var words: String { done ? phoneText("Chat shortened. Send a message to continue.") : PhoneWords.current.failure(message.failureCode, message.text) }

    var body: some View {
        if card {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                MossGlyph(.alert, size: 20).alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 6 }.accessibilityHidden(true)
                contents
            }
            .font(.body).foregroundStyle(Theme.errorInk)
            .padding(.horizontal, ChatRhythm.horizontal).padding(.vertical, ChatRhythm.vertical)
            .frame(maxWidth: wide)
            .background(Theme.errorGround, in: BubbleRim.shape)
            .overlay { BubbleRim.shape.strokeBorder(Theme.errorRim, lineWidth: BubbleRim.width).allowsHitTesting(false).accessibilityHidden(true) }
        } else {
            contents.font(.footnote).foregroundStyle(Theme.subtle)
        }
    }

    private var contents: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: words).fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityLabel(done ? words : phoneText("Error. ") + words).accessibilityIdentifier("turn-error")
            if !done, model.messages.last?.id == message.id, !model.isRunning, !model.gone {
                if message.shortenChat {
                    Button("Shorten chat") { Task { await model.shortenChat(after: message.id) } }
                        .disabled(!model.canPress).accessibilityIdentifier("shorten-chat")
                } else if !card, message.retryTurn, // In a bot's chat the person writes again.
                          model.retriedAfter != message.id {
                    Button("Try again") { Task { await model.retryTurn(after: message.id) } }
                        .disabled(!model.canPress).accessibilityIdentifier("retry-turn")
                }
            }
            if let technical = message.failureDetails {
                Button(phoneText(details ? "Hide details" : "Details")) { details.toggle() }
                if details { Text(verbatim: technical).font(.footnote).fixedSize(horizontal: false, vertical: true) }
            }
        }.buttonStyle(.plain)
    }
}
