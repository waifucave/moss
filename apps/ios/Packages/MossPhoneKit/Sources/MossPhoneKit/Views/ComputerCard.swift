import SwiftUI

/// Whether a conversation's bot or coding session is using the computer now, and the newest picture of what it sees there. The picture is read
/// by the card alone, so a new one doesn't draw the conversation anew.
@MainActor @Observable final class ComputerInUse {
    private(set) var on = false
    private(set) var picture: UIImage?
    private(set) var now: BotScreenNow?
    /// Said just before the screen comes or goes: the bubbles make room for it.
    @ObservationIgnored var changes: () -> Void = {}

    /// One picture after the other for as long as the turn runs; then the card is gone.
    func follow(_ read: () async -> BotScreenNow?) async {
        repeat {
            let now = await read()
            guard !Task.isCancelled else { return }
            if let now {
                picture = Data(base64Encoded: now.picture).flatMap(UIImage.init(data:)); self.now = now
                // Until it has looked there is the thinking bubble alone.
                if !on, picture != nil { changes(); on = true }
            } else { ends() }
            try? await Task.sleep(for: .seconds(0.8))
        } while !Task.isCancelled
    }
    func ends() { if on { changes(); on = false }; picture = nil; now = nil }
}

/// The screen the thinking bubble closes round while the computer is used, and what a press on it does.
struct ScreenInBubble {
    /// Whose it is: a bot's name, or a coding session's agent.
    let name: String
    let computer: ComputerInUse
    let open: () -> Void
}

/// The ground of a thinking bubble round its row. While the computer is used the bubble closes round the screen too: the row stays on top,
/// with OpenSky's logo at its right, the picture stands under it, and a rim goes round both. Without a screen it has no rim.
struct AroundScreen: ViewModifier {
    let screen: ScreenInBubble?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// The phone's whole width; beside a wide page a set one, as the other cards.
    private var wide: CGFloat { UIDevice.current.userInterfaceIdiom == .phone ? .infinity : 420 }

    func body(content: Content) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 0) {
                content.frame(maxWidth: screen == nil ? nil : .infinity, alignment: .leading)
                if screen != nil {
                    // The row stays as high as the bubble was.
                    Image("opensky", bundle: .module).resizable().scaledToFit().frame(width: 26, height: 26)
                        .padding(.vertical, -8).padding(.trailing, 13).transition(.opacity)
                }
            }
            if let screen { Picture(computer: screen.computer).transition(.opacity) }
        }
        .frame(maxWidth: screen == nil ? nil : wide)
        .background(Theme.botBubble).clipShape(BubbleRim.shape)
        // Always there, so it grows with the bubble.
        .overlay { BubbleRim.line.opacity(screen == nil ? 0 : 1) }
        .contentShape(BubbleRim.shape).onTapGesture { screen?.open() }
        .allowsHitTesting(screen != nil)
        .animation(reduceMotion || Motion.stillForTests ? nil : WrittenStep.animation, value: screen != nil)
    }

    /// The newest picture, from edge to edge with the card's corners; the row's grey comes down beside the upper ones.
    private struct Picture: View {
        let computer: ComputerInUse
        var body: some View {
            if let picture = computer.picture {
                Image(uiImage: picture).resizable().aspectRatio(picture.size.width / max(1, picture.size.height), contentMode: .fit)
                    .clipShape(BubbleRim.shape).bubbleRim()
            }
        }
    }
}

extension View {
    /// How the bubble is read: its step, or with a screen in it the button that opens it.
    @ViewBuilder func readsAsTurn(_ line: String, screen: ScreenInBubble?, id: String) -> some View {
        accessibilityElement(children: .ignore)
            .accessibilityLabel(screen.map { "\($0.computer.now?.words($0.name) ?? $0.name). \(line)" } ?? line)
            .accessibilityHint(screen == nil ? "" : "Opens its screen, where you can take over")
            .accessibilityAddTraits(screen == nil ? .updatesFrequently : [.updatesFrequently, .isButton])
            .accessibilityAction { screen?.open() }
            .accessibilityIdentifier(screen == nil ? id : "computer-card")
    }
}
