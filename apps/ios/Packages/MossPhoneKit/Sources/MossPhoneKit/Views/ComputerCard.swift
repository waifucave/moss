import SwiftUI

/// The last thing in a conversation while its bot or its coding session uses a computer: what it sees there, with who uses which computer under the picture;
/// before it has looked, that bar alone. A press opens the page where the person takes over.
struct ComputerCard: View {
    let name: String
    /// The bot's, for its pointer's colour; nil: a coding session's.
    var face: BotFaceSpec?
    let computer: ComputerInUse
    let onOpen: () -> Void
    @State private var seen = false
    @Environment(\.scenePhase) private var scene
    @Environment(\.dynamicTypeSize) private var letters

    /// It stands a little freer than the next bubble of the same speaker, as on the desktop.
    static let above: CGFloat = 6
    /// One of a tall window stands in the middle of a room not much higher than it is wide, or it would fill the page.
    private static let tallest: CGFloat = 0.85
    /// The phone's whole width; beside a wide page a set one, as the other cards.
    private var wide: CGFloat { UIDevice.current.userInterfaceIdiom == .phone ? .infinity : 420 }
    private var tint: Color { CardPalette.botAccent(name: name, face: face).map { CardPalette.bubble($0) } ?? .black }
    /// What it does there, where it said so and still does it.
    private var doing: String? { computer.now?.taken == nil ? computer.now?.doing : nil }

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
                    Group {
                        // The computer's name is at the end of the sentence: with the largest letters it stands whole.
                        if letters.isAccessibilitySize { Text(verbatim: words).fixedSize(horizontal: false, vertical: true) } else { BotScreenLine(words: words) }
                    }
                    .font(.body).foregroundStyle(.primary).multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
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
        // Its pictures only while it is in sight.
        .onScrollVisibilityChange(threshold: 0.01) { seen = $0 }
        .task(id: seen && scene == .active) { if seen, scene == .active { await computer.look() } }
    }
}

/// The card came or went, or its picture made it higher: the end is followed.
struct FollowsComputer: ViewModifier {
    let computer: ComputerInUse
    let moved: () -> Void
    private struct Look: Equatable { let there: Bool, shape: CGFloat? }
    func body(content: Content) -> some View { content.onChange(of: Look(there: computer.uses, shape: computer.shape)) { moved() } }
}

/// The screen a bot or a coding session works on, over the whole page: there the person takes over.
struct ShowsComputer: ViewModifier {
    @Binding var shown: Bool
    let source: ConversationModel.Source
    let computer: ComputerInUse
    let client: any EngineClient
    func body(content: Content) -> some View {
        content.fullScreenCover(isPresented: $shown) {
            NavigationStack {
                BotScreenPage(source, at: computer.now?.computer, tab: computer.now?.tab, client: client).navigationBarTitleDisplayMode(.inline)
                    .toolbar { ToolbarItem(placement: .topBarTrailing) { Button { shown = false } label: { MossGlyph(.close, size: 22) }.accessibilityLabel(phoneText("Close")).accessibilityIdentifier("bot-screen-done") } }
            }
        }
    }
}
