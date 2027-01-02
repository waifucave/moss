import SwiftUI

/// The computer a bot or a coding session uses now, for its thinking bubble: the bubble closes round the screen once there is a picture of it, and a press
/// opens the page where the person takes over.
struct ScreenInBubble {
    /// Whose it is: a bot's name, or a coding session's agent.
    let name: String
    /// The bot's, for its pointer's colour; nil: a coding session's.
    var face: BotFaceSpec?
    let computer: ComputerInUse
    let open: () -> Void

    /// There is a picture to close round; before that the bubble stands alone.
    @MainActor var looked: Bool { computer.shape != nil }
    /// Somebody has control: the bot waits, and the line says who.
    @MainActor var held: String? { computer.held ? computer.line(name) : nil }
}

/// The ground of a thinking bubble round its row. While the computer is used the bubble closes round the screen too: the row stays on top,
/// with OpenSky's logo at its right, the picture stands under it, and a rim goes round both. Without a picture it has no rim.
struct AroundScreen: ViewModifier {
    let screen: ScreenInBubble?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// The phone's whole width; beside a wide page a set one, as the other cards.
    private var wide: CGFloat { UIDevice.current.userInterfaceIdiom == .phone ? .infinity : 420 }

    func body(content: Content) -> some View {
        let shown = screen.flatMap { $0.looked ? $0 : nil }, round = shown != nil
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 0) {
                content.frame(maxWidth: round ? .infinity : nil, alignment: .leading)
                if round {
                    // The row stays as high as the bubble was.
                    Image("opensky", bundle: .module).resizable().scaledToFit().frame(width: 26, height: 26)
                        .padding(.vertical, -8).padding(.trailing, 13).transition(.opacity)
                }
            }
            if let shown { Picture(screen: shown).transition(.opacity) }
        }
        .frame(maxWidth: round ? wide : nil)
        .background(Theme.botBubble).clipShape(BubbleRim.shape)
        // Always there, so it grows with the bubble.
        .overlay { BubbleRim.line.opacity(round ? 1 : 0) }
        .animation(reduceMotion || Motion.stillForTests ? nil : WrittenStep.animation, value: round)
    }

    /// The newest picture, from edge to edge with the card's corners; the row's grey comes down beside the upper ones.
    private struct Picture: View {
        let screen: ScreenInBubble
        /// One of a tall window stands in the middle of a room not much higher than it is wide, or it would fill the page.
        private static let tallest: CGFloat = 0.85
        private var tint: Color { CardPalette.botAccent(name: screen.name, face: screen.face).map { CardPalette.bubble($0) } ?? .black }
        var body: some View {
            let computer = screen.computer
            if let picture = computer.image, let shape = computer.shape {
                Image(uiImage: picture).resizable().aspectRatio(shape, contentMode: .fit)
                    .overlay { if let at = computer.now?.pointer { BotPointer(name: screen.name, tint: tint, at: at) } }
                    .frame(maxWidth: .infinity, maxHeight: .infinity).aspectRatio(max(shape, Self.tallest), contentMode: .fit)
                    .clipShape(BubbleRim.shape).bubbleRim()
            }
        }
    }
}

/// How the bubble is read: its step, or while the computer is used the button over it that opens it, with who uses which. (It hears each thing the worker does;
/// the conversation round it doesn't.)
struct ReadsAsTurn: ViewModifier {
    let line: String
    let screen: ScreenInBubble?
    let id: String
    /// Its one text is the element there is, and is read as `line`; else it is dots, and the bubble is the element.
    var words = false
    func body(content: Content) -> some View {
        Group {
            if words { content } else { content.accessibilityElement(children: .ignore) }
        }
            .accessibilityLabel(Text(verbatim: line))
            .accessibilityAddTraits(.updatesFrequently)
            .accessibilityIdentifier(screen == nil ? id : "")
            .accessibilityHidden(screen != nil)
            .overlay {
                if let screen {
                    Button(action: screen.open) { Color.clear.contentShape(BubbleRim.shape) }.buttonStyle(.plain)
                        // What it does there, where it said so.
                        .accessibilityLabel(Text(verbatim: screen.held ?? "\(screen.computer.line(screen.name)): \(screen.computer.now?.doing ?? line)"))
                        .accessibilityHint(Text(verbatim: phoneText("Opens its screen, where you can take over")))
                        .accessibilityAddTraits(.updatesFrequently)
                        .accessibilityIdentifier("computer-card")
                }
            }
    }
}

/// Its pictures are asked for only while the conversation's end, where the bubble stands, is in sight.
struct LooksAtComputer: ViewModifier {
    let computer: ComputerInUse
    let seen: Bool
    @Environment(\.scenePhase) private var scene
    func body(content: Content) -> some View {
        let looks = computer.uses && seen && scene == .active
        content.task(id: looks) { if looks { await computer.look() } }
    }
}

/// The screen came or went, or its picture made it higher: the end is followed.
struct FollowsComputer: ViewModifier {
    let computer: ComputerInUse
    let moved: () -> Void
    private struct Look: Equatable { let held: Bool, shape: CGFloat? }
    func body(content: Content) -> some View { content.onChange(of: Look(held: computer.held, shape: computer.shape)) { moved() } }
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
