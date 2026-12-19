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

/// The system bar owns the controls. The face and its name stay together on the scroll edge.
struct BotTopBar: View {
    let bot: Bot
    let mood: BotFaceView.Mood
    @Environment(\.botControls) private var controls
    static let faceSize: CGFloat = 64

    var body: some View {
        HStack {
            VStack(spacing: -16) {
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
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 12)
        .padding(.top, 4).padding(.bottom, 6)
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

    @Environment(\.botControls) private var controls

    @State private var headerBottom: CGFloat = 0

    func body(content: Content) -> some View {
        if let bot {
            content
                // Fade the moving transcript only. The buttons, face and name
                // have no backdrop, and the first pixel below them is opaque.
                .mask {
                    GeometryReader { geo in
                        let edge = min(geo.size.height, max(0, headerBottom - geo.frame(in: .global).minY))
                        let fade = min(edge, 44)
                        VStack(spacing: 0) {
                            Color.clear.frame(height: edge - fade)
                            LinearGradient(colors: [.clear, .black.opacity(0.15), .black],
                                           startPoint: .top, endPoint: .bottom)
                                .frame(height: fade)
                            Color.black
                        }
                    }
                }
                .toolbar {
                    if let controls {
                        ToolbarItem(placement: .topBarLeading) {
                            Button("Open the side panel", systemImage: "chevron.backward.2", action: controls.open)
                                .accessibilityIdentifier("drawer-open")
                        }
                        ToolbarItem(placement: .topBarLeading) {
                            Button("Search bots and what was said", systemImage: "magnifyingglass", action: controls.search)
                                .accessibilityIdentifier("bot-search")
                        }
                        ToolbarItem(placement: .topBarTrailing) {
                            Button(controls.count > 0 ? "\(controls.count) need you" : "Notices", systemImage: "bell", action: controls.bell)
                                .badge(controls.count)
                                .accessibilityIdentifier("bell")
                                .contextMenu { if controls.hasNotices { Button("Notices", action: controls.notices) } }
                        }
                    }
                    if let onBrowser {
                        ToolbarItem(placement: .topBarTrailing) {
                            Button(action: onBrowser) { SiteMark(icon: siteIcon) }
                                .accessibilityLabel("Browser")
                                .accessibilityIdentifier("browser-button")
                        }
                    }
                }
                .safeAreaBar(edge: .top, spacing: 0) {
                    BotTopBar(bot: bot, mood: mood)
                        .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).maxY } action: { headerBottom = $0 }
                }
        } else {
            content
        }
    }
}
