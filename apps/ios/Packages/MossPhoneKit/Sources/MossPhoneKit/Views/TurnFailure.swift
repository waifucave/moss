import SwiftUI
import UIKit

/// The colours of a failed turn's card and of a warning's, in the chat and behind the bell.
struct CardTint {
    let ink: Color, rim: Color, ground: Color
    init(red: Bool) { (ink, rim, ground) = red ? (Theme.errorInk, Theme.errorRim, Theme.errorGround) : (Theme.warningInk, Theme.warningRim, Theme.warningGround) }
    init(_ warning: ChatMessage.Warning) { self.init(red: warning == .modelEnded) }
}

/// The card of a failed turn and of a warning, in an answer's place: the bubble's shape in a thin red, or orange, with a rim of it. As wide as the
/// conversation on an iPhone, on an iPad as wide as a session's card.
struct AlertCard<Words: View>: View {
    let tint: CardTint
    @ViewBuilder let words: () -> Words
    @Environment(\.dynamicTypeSize) private var size
    /// (Letters of the accessibility sizes would break a word in the narrow one.)
    private var wide: CGFloat { UIDevice.current.userInterfaceIdiom == .phone || size.isAccessibilitySize ? .infinity : 340 }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            MossGlyph(.alert, size: 20).alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 6 }.accessibilityHidden(true)
            words()
        }
        .font(.body).foregroundStyle(tint.ink)
        .padding(.horizontal, ChatRhythm.horizontal).padding(.vertical, ChatRhythm.vertical)
        .frame(maxWidth: wide)
        .background(tint.ground, in: BubbleRim.shape)
        .overlay { BubbleRim.shape.strokeBorder(tint.rim, lineWidth: BubbleRim.width).allowsHitTesting(false).accessibilityHidden(true) }
    }
}

/// What the bot can't say itself: no internet, an allowance or a plan used up, and in red a model that has ended.
struct WarningCard: View {
    let words: String
    let red: Bool
    var body: some View {
        AlertCard(tint: CardTint(red: red)) {
            Text(verbatim: phoneText(words)).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityLabel(phoneText("Warning. ") + phoneText(words)).accessibilityIdentifier(red ? "warning-red" : "warning-orange")
        }
    }
}

/// A bot's warning occupies an answer's place. A coding session keeps its line.
struct TurnFailure: View {
    let message: ChatMessage
    let model: ConversationModel
    let card: Bool
    @State private var details = false
    private var done: Bool { model.shortenedAfter == message.id }
    private var words: String { done ? phoneText("Chat shortened. Send a message to continue.") : Self.words(message) }
    static func words(_ message: ChatMessage) -> String {
        // (The line of a lost connection holds the reason itself.)
        if message.failedTurn && !message.error && message.quiet == nil { return phoneText("The turn ended with an error.") }
        if message.text.isEmpty { return phoneText("Something went wrong.") }
        return PhoneWords.current.failure(message.failureCode, message.text)
    }

    var body: some View {
        if card {
            AlertCard(tint: CardTint(red: true)) { contents }
        } else {
            contents.font(.footnote).foregroundStyle(Theme.subtle)
        }
    }

    private var contents: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: words).fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityLabel(done ? words : phoneText("Error. {0}", words)).accessibilityIdentifier("turn-error")
            if message.shortenChat, !done, model.newest?.id == message.id, !model.isRunning, !model.gone {
                Button("Shorten chat") { Task { await model.shortenChat(after: message.id) } }
                    .disabled(!model.canPress).accessibilityIdentifier("shorten-chat")
            }
            if let technical = message.failureDetails {
                Button(details ? phoneText("Hide details") : phoneText("Details")) { details.toggle() }
                if details { Text(verbatim: technical).font(.footnote).fixedSize(horizontal: false, vertical: true) }
            }
        }.buttonStyle(.plain)
    }
}
