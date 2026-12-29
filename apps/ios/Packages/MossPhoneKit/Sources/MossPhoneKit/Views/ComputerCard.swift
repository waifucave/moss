import SwiftUI

/// Whether a conversation's bot or coding session is using the computer now, and the newest picture of what it sees there. The picture is read
/// by the card alone, so a new one doesn't draw the conversation anew.
@MainActor @Observable final class ComputerInUse {
    private(set) var on = false
    private(set) var picture: UIImage?
    private(set) var now: BotScreenNow?

    /// One picture after the other for as long as the turn runs; then the card is gone.
    func follow(_ read: () async -> BotScreenNow?) async {
        repeat {
            let now = await read()
            guard !Task.isCancelled else { return }
            if let now {
                picture = Data(base64Encoded: now.picture).flatMap(UIImage.init(data:)); self.now = now
                if !on { on = true }
            } else { ends() }
            try? await Task.sleep(for: .seconds(0.8))
        } while !Task.isCancelled
    }
    func ends() { if on { on = false }; picture = nil; now = nil }
}

/// What it sees while it uses the computer, with who does so under the picture; before it has looked, that bar alone. A press opens the page where the person takes over.
struct ComputerCard: View {
    let name: String
    let computer: ComputerInUse
    let onOpen: () -> Void
    /// The phone's whole width; beside a wide page a set one, as the other cards.
    private var wide: CGFloat { UIDevice.current.userInterfaceIdiom == .phone ? .infinity : 420 }
    private var words: String { computer.now?.words(name) ?? "" }
    var body: some View {
        Button(action: onOpen) {
            VStack(spacing: 0) {
                if let picture = computer.picture {
                    Image(uiImage: picture).resizable().aspectRatio(picture.size.width / max(1, picture.size.height), contentMode: .fit)
                        // The card's corners at its foot too; the bar's grey comes up beside them.
                        .clipShape(BubbleRim.shape).bubbleRim()
                }
                HStack(spacing: 12) {
                    Text(verbatim: words).font(.body).foregroundStyle(.primary).fadesWhenLong(wrapLines: 1).frame(maxWidth: .infinity, alignment: .leading)
                    Image("opensky", bundle: .module).resizable().scaledToFit().frame(width: 26, height: 26)
                }
                .padding(.leading, ChatRhythm.horizontal).padding(.trailing, 13).padding(.vertical, 11)
            }
            .background(Theme.botBubble).clipShape(BubbleRim.shape).bubbleRim().contentShape(BubbleRim.shape)
        }
        .buttonStyle(.plain)
        .frame(maxWidth: wide)
        .accessibilityElement(children: .ignore).accessibilityAddTraits(.isButton)
        .accessibilityLabel("\(words): \(computer.now?.title ?? "")")
        .accessibilityHint("Opens its screen, where you can take over")
        .accessibilityIdentifier("computer-card")
    }
}
