import SwiftUI
import UIKit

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

struct SessionControls {
    let row: SessionRow
    let open: () -> Void
    let create: () -> Void
}

extension EnvironmentValues {
    @Entry var sessionControls: SessionControls? = nil
    @Entry var botControls: BotControls? = nil
}

/// The face and side controls share a centre line; the capsule defines the reading edge.
struct BotTopBar: View {
    let bot: Bot?
    let session: SessionControls?
    let waiting: Bool
    let working: Bool
    let edge: TranscriptHeaderEdge
    let mood: BotFaceView.Mood
    let onBrowser: (() -> Void)?
    let siteIcon: String?
    @Environment(\.botControls) private var controls
    static let faceSize: CGFloat = 64

    var body: some View {
        ZStack(alignment: .top) {
            if let bot {
                VStack(spacing: -10) {
                    BotFaceView(name: bot.name, face: bot.face, mood: mood, size: Self.faceSize, tracksScroll: false)
                    Text(bot.name)
                        .font(.headline)
                        .foregroundStyle(.primary)
                        .fadesWhenLong(wrapLines: 1)
                        .padding(.horizontal, 16).padding(.vertical, 6)
                        .background { HeaderCapsule(edge: edge) }
                }
                // One element named for the bot: the face and the capsule are its picture.
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(bot.name)
                .accessibilityValue([bot.face?.color, bot.face?.shape, bot.face?.material].compactMap { $0 }.joined(separator: ", "))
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
            } else if let session {
                let row = session.row
                let subtitle = [AgentLook.of(row.backend).name, row.model].compactMap { $0 }.joined(separator: " · ")
                VStack(spacing: -10) {
                    SessionShard(row: row, waiting: waiting, working: working, size: Self.faceSize)
                    SessionTitle(title: row.title ?? "Session", subtitle: subtitle)
                        .padding(.horizontal, 16).padding(.vertical, 6)
                        .background { HeaderCapsule(edge: edge) }
                }
                .padding(.horizontal, onBrowser == nil ? 52 : 100)
            }

            HStack(spacing: 8) {
                if let controls {
                    RoundButton(symbol: "chevron.backward.2", label: "Open the side panel", action: controls.open)
                        .accessibilityIdentifier("drawer-open")
                        .railBaseline("top")
                } else if let session {
                    RoundButton(symbol: "chevron.backward.2", label: "Open the side panel", action: session.open)
                        .accessibilityIdentifier("sidebar-open")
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
                } else if let session {
                    RoundButton(symbol: "square.and.pencil", label: "New session", action: session.create)
                        .accessibilityIdentifier("new-session")
                }
            }
            .padding(.top, (Self.faceSize - 44) / 2)
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 12)
        .padding(.top, -6).padding(.bottom, 14)
        // The element's frame is the bar itself (the inset the conversation keeps clear).
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(bot == nil ? "session-top" : "bot-top")
    }
}

/// Register the actual glass capsule, the lowest element of the header, with the transcript.
@MainActor
final class TranscriptHeaderEdge {
    let interaction = UIScrollEdgeElementContainerInteraction()
    init() { interaction.edge = .top }
}

private struct HeaderCapsule: UIViewRepresentable {
    let edge: TranscriptHeaderEdge

    func makeUIView(context: Context) -> UIView {
        let container = UIView()
        let capsule = UIVisualEffectView(effect: UIGlassEffect(style: .regular))
        capsule.cornerConfiguration = .capsule(maximumRadius: nil)
        capsule.frame = container.bounds
        capsule.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        container.addSubview(capsule)
        container.isUserInteractionEnabled = false
        container.addInteraction(edge.interaction)
        return container
    }

    func updateUIView(_ uiView: UIView, context: Context) {}
}

struct ChatHeader: View {
    @Environment(\.pageBounds) private var bounds
    @State private var topClearance: CGFloat = 0
    let bar: BotTopBar
    let reconnecting: Bool

    var body: some View {
        let safe = bounds
        VStack(spacing: 0) {
            bar
            if reconnecting { ReconnectingBar() }
        }
        .padding(.top, topClearance)
        .onGeometryChange(for: CGFloat.self, of: { geo in
            safe.isEmpty ? 0 : max(0, safe.minY - geo.frame(in: .global).minY)
        }) { topClearance = $0 }
    }
}
