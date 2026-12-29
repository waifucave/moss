import SwiftUI

/// The last thing in a conversation while its bot or its coding session uses a computer: what it sees there, with who uses which computer under the picture;
/// before it has looked, that bar alone. A press opens the page where the person takes over.
struct ComputerCard: View {
    let name: String
    let computer: BotScreenModel
    let onOpen: () -> Void

    /// One of a tall window stands in the middle of a room not much higher than it is wide, or it would fill the page.
    private static let tallest: CGFloat = 0.85
    /// The phone's whole width; beside a wide page a set one, as the other cards.
    private var wide: CGFloat { UIDevice.current.userInterfaceIdiom == .phone ? .infinity : 420 }
    private var tint: Color { CardPalette.botAccent(name: computer.bot.name, face: computer.bot.face).map { CardPalette.bubble($0) } ?? .black }
    /// What it does there, where it said so and still does it.
    private var doing: String? { computer.now?.taken == true ? nil : computer.now?.doing }

    var body: some View {
        let words = computer.line(name)
        Button(action: onOpen) {
            VStack(spacing: 0) {
                if let picture = computer.image, let shape = computer.shape {
                    Image(uiImage: picture).resizable().aspectRatio(shape, contentMode: .fit)
                        .overlay { if let at = computer.now?.pointer { BotPointer(name: name, tint: tint, at: at) } }
                        .frame(maxWidth: .infinity, maxHeight: .infinity).aspectRatio(max(shape, Self.tallest), contentMode: .fit)
                        // The card's corners at its foot too; the bar's grey comes up beside them.
                        .clipShape(BubbleRim.shape).bubbleRim()
                }
                HStack(spacing: 12) {
                    BotScreenLine(words: words).font(.body).foregroundStyle(.primary).frame(maxWidth: .infinity, alignment: .leading)
                    Image("opensky", bundle: .module).resizable().scaledToFit().frame(width: 26, height: 26)
                }
                .padding(.leading, ChatRhythm.horizontal).padding(.trailing, 13).padding(.vertical, 11)
            }
            .background(Theme.botBubble).clipShape(BubbleRim.shape).bubbleRim().contentShape(BubbleRim.shape)
        }
        .buttonStyle(.plain)
        .frame(maxWidth: wide).frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .ignore).accessibilityAddTraits(.isButton)
        .accessibilityLabel(Text(verbatim: doing.map { "\(words): \($0)" } ?? words))
        .accessibilityHint(Text(phoneText("Opens its screen, where you can take over")))
        .accessibilityAction { onOpen() }
        .accessibilityIdentifier("computer-card")
    }
}

/// Its pictures while the turn runs and the conversation is looked at; when the turn is over the card is gone.
struct FollowsComputer: ViewModifier {
    let computer: BotScreenModel
    let busy: Bool, looked: Bool
    /// The card came or went, or its picture made it higher.
    let moved: () -> Void
    private struct Now: Equatable { let busy, looked: Bool }
    private struct Look: Equatable { let there: Bool, shape: CGFloat? }
    func body(content: Content) -> some View {
        content
            .task(id: Now(busy: busy, looked: looked)) { if !busy { computer.ends() } else if looked { await computer.follow() } }
            .onChange(of: Look(there: busy && computer.uses, shape: computer.shape)) { moved() }
    }
}

/// The screen a bot or a coding session works on, over the whole page: there the person takes over.
struct ShowsComputer: ViewModifier {
    @Binding var shown: Bool
    let source: ConversationModel.Source
    let client: any EngineClient
    func body(content: Content) -> some View {
        content.fullScreenCover(isPresented: $shown) {
            NavigationStack {
                BotScreenPage(source, client: client).navigationBarTitleDisplayMode(.inline)
                    .toolbar { ToolbarItem(placement: .topBarTrailing) { Button { shown = false } label: { MossGlyph(.close, size: 22) }.accessibilityLabel(phoneText("Close")).accessibilityIdentifier("bot-screen-done") } }
            }
        }
    }
}
