import SwiftUI
import UIKit

struct BotControls {
    let bot: Bot
    let activity: String?
    let routines: () -> Void
    let settings: () -> Void
    /// The page with the bot's look and its name.
    let look: () -> Void
    let open: () -> Void
    let bell: () -> Void
    let notices: () -> Void
    let count: Int
    let hasNotices: Bool
    var side: (() -> Void)? = nil
    var search: (() -> Void)? = nil
    var appSettings: (() -> Void)? = nil
    /// Shows a file a reply sent in the strip beside the page.
    var showFile: ((ChatReplyFile, ChatMessage) -> Void)? = nil
}

struct SessionControls {
    let row: SessionRow
    let open: () -> Void
    let create: () -> Void
    let openSession: (SessionRow) -> Void
    /// The cards that wait, drawn in a side chat of this session.
    var cards: CardsModel?
    /// A panel a typed command opens.
    var opens: (ConversationModel.BoxPanel) -> Void = { _ in }
    /// Moves the session to another environment.
    var client: EngineClient?
}

extension EnvironmentValues {
    @Entry var sessionControls: SessionControls? = nil
    @Entry var botControls: BotControls? = nil
}

/// The face and side controls share a centre line; the capsule defines the reading edge.
struct BotTopBar: View {
    let bot: Bot?
    var portrait: FaceAnimator.Frame? = nil
    let session: SessionControls?
    let waiting: Bool
    let working: Bool
    let edge: TranscriptEdges
    let mood: BotFaceView.Mood
    /// Where the message box begins, on the screen.
    var messageBox: () -> CGFloat = { 0 }
    let onBrowser: (() -> Void)?
    let siteIcon: String?
    /// Goes on from the last answer in a new session, where the session's agent can.
    var branchOff: (() -> Void)?
    /// A side chat can be begun beside the session.
    var asksBeside = false
    @Environment(\.drawerCoversPage) private var panelOpen
    @Environment(\.drawerDocked) private var docked
    @Environment(\.windowControls) private var windowControls
    @Environment(\.botControls) private var controls
    static let faceSize: CGFloat = 64
    /// The free room under the name's capsule, part of the bar.
    static let foot: CGFloat = 14
    /// So far under the name the chat goes soft: enough that no sharp line is cut by its edge, and little enough that the first line under it reads.
    static let soft: CGFloat = 8
    /// The face starts this far above the safe area; the round buttons beside it are level with its middle.
    private static let lift: CGFloat = -6
    /// How far under the safe area those buttons start: the side panel's own top button stands at the same height.
    static let buttonTop: CGFloat = lift + (faceSize - 44) / 2
    /// In a window of its own on an iPad they stand level with the window's buttons instead, and as near its top as its side.
    static func raised(_ windowControls: CGSize) -> CGFloat { windowControls.width > 0 ? 4 : 0 }

    var body: some View {
        if let session {
            CodeSessionHeader(session: session, messageBox: messageBox, onBrowser: onBrowser, siteIcon: siteIcon, branchOff: branchOff, asksBeside: asksBeside)
        } else {
            botHeader
        }
    }

    private var botHeader: some View {
        ZStack(alignment: .top) {
            if let bot {
                VStack(spacing: -10) {
                    BotFaceView(name: bot.name, face: bot.face, mood: mood, size: Self.faceSize, tracksScroll: false)
                        .prepared(portrait)
                    // The chevron says that a press opens something: the bot's look and its name.
                    HStack(spacing: 2) {
                        Text(bot.name)
                            .font(.body)
                            .foregroundStyle(.primary)
                            .fadesWhenLong(wrapLines: 1)
                        MossGlyph(.chevronRight, size: 14).foregroundStyle(Theme.subtle)
                    }
                        .padding(.leading, 16).padding(.trailing, 9).padding(.vertical, 6)
                        // A line of the chat is soft before it passes under the name's edge, so that the name is read alone.
                        .background { TranscriptGlass(interaction: edge.top, reach: Self.soft).padding(.bottom, -Self.soft) }
                }
                // One element named for the bot: the face and the capsule are its picture.
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(bot.name)
                .accessibilityValue([bot.face?.color, bot.face?.shape, bot.face?.material].compactMap { $0 }.joined(separator: ", "))
                .contentShape(Rectangle())
                .gesture(LongPressGesture(minimumDuration: 0.45).exclusively(before: TapGesture()).onEnded { action in
                    switch action {
                    case .first: controls?.settings()
                    case .second: controls?.look()
                    }
                })
                .accessibilityAddTraits([.isHeader, .isButton])
                .accessibilityHint("Tap to customize. Hold for bot settings.")
                .accessibilityAction { controls?.look() }
                .accessibilityAction(named: phoneText("Bot settings")) { controls?.settings() }
                .accessibilityIdentifier("bot-top-name")
                .padding(.horizontal, onBrowser == nil ? 52 : 100)
            }

            HStack(spacing: 8) {
                if let controls, !docked {
                    RoundButton(icon: RailChevrons.icon(open: panelOpen), label: phoneText("Open the side panel"), size: RailChevrons.size, action: controls.open)
                        .accessibilityIdentifier("drawer-open")
                        // An iPad's window has its own buttons in this corner: ours stands beside them.
                        .padding(.leading, windowControls.width > 0 ? max(0, windowControls.width - 12 + 8) : 0)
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
                    RoundButton(icon: .bell, label: controls.count > 0 ? phoneText("{0} need you", controls.count) : phoneText("Notices"),
                                dot: controls.count > 0, action: controls.bell)
                        .accessibilityIdentifier("bell")
                        .contextMenu { if controls.hasNotices { Button("Notices", action: controls.notices) } }
                    if docked, let side = controls.side {
                        RoundButton(icon: .panel, label: phoneText("Sidebar"), action: side).accessibilityIdentifier("side-open")
                    }
                }
            }
            .padding(.top, Self.buttonTop - Self.lift - Self.raised(windowControls))
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 12)
        .padding(.top, Self.lift).padding(.bottom, Self.foot)
        // The element's frame is the bar itself (the inset the conversation keeps clear).
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("bot-top")
    }
}

/// Register the actual glass surfaces with the scroll view underneath them.
@MainActor
final class TranscriptEdges {
    /// Where fingers come down on the conversation and lift.
    let top = UIScrollEdgeElementContainerInteraction()
    let bottom = UIScrollEdgeElementContainerInteraction()
    init() {
        top.edge = .top
        bottom.edge = .bottom
    }
}

extension EnvironmentValues {
    @Entry var transcriptEdges: TranscriptEdges? = nil
}

struct TranscriptGlass: UIViewRepresentable {
    let interaction: UIScrollEdgeElementContainerInteraction
    var radius: CGFloat? = nil
    /// So far under the glass the conversation goes soft as it does behind it.
    var reach: CGFloat = 0

    final class Container: UIView {
        let glass = UIVisualEffectView(effect: nil)
        var reach: CGFloat = 0
        /// The system's soft edge goes by the glass, the words and the pictures in this view, not by the view itself: an empty word stands under the glass.
        private let foot = UILabel()
        override func layoutSubviews() {
            super.layoutSubviews()
            glass.frame = CGRect(x: 0, y: 0, width: bounds.width, height: max(0, bounds.height - reach))
            guard reach > 0 else { return }
            if foot.superview == nil { foot.text = " "; foot.isAccessibilityElement = false; insertSubview(foot, belowSubview: glass) }
            foot.frame = CGRect(x: 0, y: glass.frame.maxY, width: bounds.width, height: reach)
        }
    }

    func makeUIView(context: Context) -> Container {
        let container = Container()
        let effect = UIGlassEffect(style: .regular)
        effect.isInteractive = interaction.edge == .bottom
        container.glass.effect = effect
        container.reach = reach
        container.addSubview(container.glass)
        container.isUserInteractionEnabled = false
        container.addInteraction(interaction)
        return container
    }

    func updateUIView(_ container: Container, context: Context) {
        container.glass.cornerConfiguration = .capsule(maximumRadius: radius.map { Double($0) })
    }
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
