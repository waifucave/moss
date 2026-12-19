import SwiftUI

struct BotControls {
    let bot: Bot
    let activity: String?
    let routines: () -> Void
    let settings: () -> Void
    let open: () -> Void
    let search: () -> Void
    let bell: () -> Void
    let notices: () -> Void
    let count: Int
    let hasNotices: Bool
}

extension EnvironmentValues {
    @Entry var botControls: BotControls? = nil
}

/// The top of a bot's conversation, in the spirit of a call screen's: the bot's own live face large and centred, its name
/// on a glass capsule that overlaps the face's foot, a round panel button at the left and, only while the bot has a tab
/// open that the phone may watch, a round Browser button at the right. The conversation scrolls under it (it is a
/// `safeAreaBar`, so the system's soft scroll edge effect softens what passes beneath, as in Messages: no band or fade of
/// our own, so text stays fully readable right up to the face and the capsule). The face is the bot's, drawn from its own
/// record, in the plain theme; it holds still under Reduce Motion (`BotFaceView`).
struct BotTopBar: View {
    let bot: Bot
    let mood: BotFaceView.Mood
    @Environment(\.botControls) private var controls
    let onBrowser: (() -> Void)?
    let siteIcon: String?

    static let faceSize: CGFloat = 64

    var body: some View {
        ZStack(alignment: .top) {
            HStack(spacing: 0) {
                if let controls {
                    RoundButton(symbol: "chevron.backward.2", label: "Open the side panel", action: controls.open)
                        .accessibilityIdentifier("drawer-open")
                        .railBaseline("top")
                    RoundButton(symbol: "magnifyingglass", label: "Search bots and what was said", action: controls.search)
                        .accessibilityIdentifier("bot-search")
                }
                Spacer(minLength: 0)
                if let controls {
                    RoundButton(symbol: "bell", label: controls.count > 0 ? "\(controls.count) need you" : "Notices", badge: controls.count, action: controls.bell)
                        .accessibilityIdentifier("bell")
                        .contextMenu { if controls.hasNotices { Button("Notices", action: controls.notices) } }
                }
                if let onBrowser {
                    Button(action: onBrowser) {
                        SiteMark(icon: siteIcon).frame(width: 40, height: 40)
                            .glassEffect(.regular.interactive(), in: .circle)
                            .frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Browser")
                    .accessibilityIdentifier("browser-button")
                }
            }
            .frame(height: Self.faceSize)
            VStack(spacing: -16) {
                BotFaceView(name: bot.name, face: bot.face, mood: mood, size: Self.faceSize)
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
            .contentShape(Rectangle())
            .gesture(LongPressGesture(minimumDuration: 0.45).exclusively(before: TapGesture()).onEnded { action in
                switch action {
                case .first: controls?.settings()
                case .second: controls?.routines()
                }
            })
            .accessibilityAddTraits([.isHeader, .isButton])
            .accessibilityHint("Tap for routines. Hold for bot settings.")
            .accessibilityAction { controls?.routines() }
            .accessibilityAction(named: "Bot settings") { controls?.settings() }
            .accessibilityIdentifier("bot-top-name")
        }
        .padding(.horizontal, 12)
        .padding(.top, 4).padding(.bottom, 6)
        // The element's frame is the bar itself (the inset the conversation keeps clear).
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("bot-top")
    }
}

/// A bot's conversation hides the system bar and draws `BotTopBar` in its place; any other conversation is unchanged.
struct BotTopChrome: ViewModifier {
    let bot: Bot?
    let mood: BotFaceView.Mood
    let onBrowser: (() -> Void)?
    let siteIcon: String?

    func body(content: Content) -> some View {
        if let bot {
            content
                .toolbar(.hidden, for: .navigationBar)
                .safeAreaBar(edge: .top, spacing: 0) { BotTopBar(bot: bot, mood: mood, onBrowser: onBrowser, siteIcon: siteIcon) }
        } else {
            content
        }
    }
}
