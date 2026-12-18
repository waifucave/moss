import SwiftUI

/// The top of a bot's conversation, in the spirit of a call screen's: the bot's own live face large and centred, its name
/// on a glass capsule that overlaps the face's foot, a round glass Back at the left and, only while the bot has a tab
/// open that the phone may watch, a round Browser button at the right. The conversation scrolls under it (it is a
/// `safeAreaBar`, so the scroll edge effect softens what passes beneath). The face is the bot's, drawn from its own
/// record, in the plain theme; it holds still under Reduce Motion (`BotFaceView`).
struct BotTopBar: View {
    let bot: Bot
    let onBack: () -> Void
    let onBrowser: (() -> Void)?

    static let faceSize: CGFloat = 64
    /// The soft fade below the opaque band; the conversation's first row starts below it.
    static let fade: CGFloat = 28

    var body: some View {
        ZStack(alignment: .top) {
            HStack(spacing: 0) {
                RoundButton(symbol: "chevron.left", label: "Back", action: onBack)
                    .accessibilityIdentifier("bot-top-back")
                Spacer(minLength: 0)
                if let onBrowser {
                    RoundButton(symbol: "safari", label: "Browser", action: onBrowser)
                        .accessibilityIdentifier("browser-button")
                }
            }
            .frame(height: Self.faceSize)
            VStack(spacing: -16) {
                BotFaceView(name: bot.name, face: bot.face, mood: (bot.state ?? .idle).faceMood, size: Self.faceSize)
                Text(bot.name)
                    .font(.headline)
                    .foregroundStyle(.primary)
                    .fadesWhenLong(wrapLines: 1)
                    .padding(.horizontal, 16).padding(.vertical, 6)
                    .glassEffect(.regular, in: .capsule)
            }
            // One element named for the bot: the face and the capsule are its picture.
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(bot.name)
            .accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier("bot-top-name")
        }
        .padding(.horizontal, 12)
        .padding(.top, 4).padding(.bottom, 6)
        // The element's frame is the bar itself (the inset the conversation keeps clear), not the blur behind it.
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("bot-top")
        // The top is an opaque band in the page colour down to the capsule's lower edge, then a soft fade into the content below: what
        // passes under it never shows behind the face or the name, and never as a block or an edge (the content is cleared of the fade at rest).
        .background(alignment: .top) {
            VStack(spacing: 0) {
                Color(uiColor: .systemBackground)
                LinearGradient(colors: [Color(uiColor: .systemBackground), Color(uiColor: .systemBackground).opacity(0)], startPoint: .top, endPoint: .bottom)
                    .frame(height: Self.fade)
            }
            .padding(.bottom, -Self.fade)
            .ignoresSafeArea(edges: .top)
        }
    }
}

/// A bot's conversation hides the system bar and draws `BotTopBar` in its place; any other conversation is unchanged.
struct BotTopChrome: ViewModifier {
    let bot: Bot?
    let onBack: () -> Void
    let onBrowser: (() -> Void)?

    func body(content: Content) -> some View {
        if let bot {
            content
                .toolbar(.hidden, for: .navigationBar)
                .safeAreaBar(edge: .top, spacing: 0) { BotTopBar(bot: bot, onBack: onBack, onBrowser: onBrowser) }
        } else {
            content
        }
    }
}
