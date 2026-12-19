import SwiftUI

struct BotControls {
    let bot: Bot
    let activity: String?
    let routines: () -> Void
    let settings: () -> Void
    let open: () -> Void
    let bell: () -> Void
    let notices: () -> Void
    let count: Int
    let hasNotices: Bool
}

extension EnvironmentValues {
    @Entry var botControls: BotControls? = nil
}

/// The face and side controls share a centre line; the capsule defines the reading edge.
struct BotTopBar: View {
    let bot: Bot
    let mood: BotFaceView.Mood
    let onBrowser: (() -> Void)?
    let siteIcon: String?
    @Environment(\.botControls) private var controls
    static let faceSize: CGFloat = 64

    var body: some View {
        ZStack(alignment: .top) {
            VStack(spacing: -10) {
                BotFaceView(name: bot.name, face: bot.face, mood: mood, size: Self.faceSize, tracksScroll: false)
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
            .padding(.horizontal, onBrowser == nil ? 52 : 100)

            HStack(spacing: 8) {
                if let controls {
                    RoundButton(symbol: "chevron.backward.2", label: "Open the side panel", action: controls.open)
                        .accessibilityIdentifier("drawer-open")
                        .railBaseline("top")
                }
                Spacer()
                if let onBrowser {
                    Button(action: onBrowser) { SiteMark(icon: siteIcon).frame(width: 44, height: 44) }
                        .buttonStyle(.plain)
                        .glassEffect(.regular.interactive(), in: .circle)
                        .accessibilityLabel("Browser")
                        .accessibilityIdentifier("browser-button")
                }
                if let controls {
                    RoundButton(symbol: "bell", label: controls.count > 0 ? "\(controls.count) need you" : "Notices",
                                badge: controls.count, action: controls.bell)
                        .accessibilityIdentifier("bell")
                        .contextMenu { if controls.hasNotices { Button("Notices", action: controls.notices) } }
                }
            }
            .padding(.top, (Self.faceSize - 44) / 2)
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 12)
        .padding(.top, -6).padding(.bottom, 6)
        // The element's frame is the bar itself (the inset the conversation keeps clear).
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("bot-top")
    }
}

/// A coding session keeps its own toolbar.
struct BotTopChrome: ViewModifier {
    let bot: Bot?
    let mood: BotFaceView.Mood
    let onBrowser: (() -> Void)?
    let siteIcon: String?

    @Environment(\.pageBounds) private var bounds
    @State private var topClearance: CGFloat = 0

    func body(content: Content) -> some View {
        if let bot {
            content
                .toolbar(.hidden, for: .navigationBar)
                .safeAreaBar(edge: .top, spacing: 0) {
                    BotTopBar(bot: bot, mood: mood, onBrowser: onBrowser, siteIcon: siteIcon)
                        .padding(.top, topClearance)
                        .onGeometryChange(for: CGFloat.self, of: { $0.frame(in: .global).minY }) { edge in
                            topClearance = max(0, bounds.minY - edge)
                        }
                }
                .scrollEdgeEffectStyle(.soft, for: .top)
        } else {
            content
        }
    }
}
