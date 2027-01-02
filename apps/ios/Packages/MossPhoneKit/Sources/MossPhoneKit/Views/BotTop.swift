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
    /// Shows the bot's screen in that strip.
    var showScreen: ((ScreenWork?) -> Void)? = nil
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
    var back: (() -> Void)? = nil
    var forward: (() -> Void)? = nil
}

extension EnvironmentValues {
    @Entry var closePrivateChat: (() -> Void)? = nil
    @Entry var sessionControls: SessionControls? = nil
    @Entry var openBotVoice: (() -> Void)? = nil
    @Entry var botVoiceOpen = false
    @Entry var botControls: BotControls? = nil
}

/// The face and side controls share a centre line; the capsule defines the reading edge.
struct BotTopBar: View {
    @Environment(\.closePrivateChat) private var closePrivate
    let bot: Bot?
    var portrait: FaceAnimator.Frame? = nil
    let session: SessionControls?
    let waiting: Bool
    let working: Bool
    let edge: TranscriptEdges
    let mood: BotFaceView.Mood
    /// The bot's character, where it has one.
    var figure: BotFigureModel? = nil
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
    @Environment(\.openBotVoice) private var openVoice
    @Environment(\.botControls) private var controls
    @Environment(\.colorScheme) private var scheme
    @Environment(\.dynamicTypeSize) private var letters
    static let faceSize: CGFloat = 64
    /// The free room under the name's capsule, part of the bar.
    static let foot: CGFloat = 14
    /// The face starts this far above the safe area; the round buttons beside it are level with its middle.
    private static let lift: CGFloat = -6
    /// How far under the safe area those buttons start: the side panel's own top button stands at the same height.
    static let buttonTop: CGFloat = lift + (faceSize - 44) / 2
    /// In a window of its own on an iPad they stand level with the window's buttons instead, and as near its top as its side.
    static func raised(_ windowControls: CGSize) -> CGFloat { windowControls.width > 0 ? 4 : 0 }

    var body: some View {
        if let closePrivate {
            HStack {
                Label(phoneText("Private chat"), moss: .lock).font(.headline)
                Spacer()
                Button("Close chat", action: closePrivate).frame(minHeight: 44)
            }.padding(.horizontal, 20).padding(.bottom, 8)
        } else if let session {
            CodeSessionHeader(session: session, messageBox: messageBox, onBrowser: onBrowser, siteIcon: siteIcon, branchOff: branchOff, asksBeside: asksBeside)
        } else {
            botHeader
        }
    }

    /// The shade on the glass of the name in the dark: the face's glow spreads behind its letters, and a message of the person's own lies under them, which
    /// wears the bot's colour. White is the brightest of both.
    private var nameShade: some View {
        let ink = Color.black.opacity(0.36)
        return Group {
            if letters.isAccessibilitySize { RoundedRectangle(cornerRadius: 24).fill(ink) }
            else { Capsule().fill(ink) }
        }.allowsHitTesting(false)
    }

    private var botHeader: some View {
        ZStack(alignment: .top) {
            if let bot {
                VStack(spacing: -10) {
                    BotHead(bot: bot, mood: mood, size: Self.faceSize, pose: portrait, figure: figure)
                    // The chevron says that a press opens something: the bot's look and its name.
                    HStack(spacing: 2) {
                        Text(bot.name)
                            .font(.body)
                            .foregroundStyle(.primary)
                            .modifier(ConversationTitle())
                        MossGlyph(.chevronRight, size: 14).foregroundStyle(Theme.subtle).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                    }
                        .padding(.leading, 16).padding(.trailing, 9).padding(.vertical, 6)
                        .background {
                            TranscriptGlass(interaction: edge.top, radius: letters.isAccessibilitySize ? 24 : nil)
                                .overlay { if scheme == .dark { nameShade } }
                        }
                }
                // One element named for the bot: the face and the capsule are its picture.
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(bot.name)
                .accessibilityValue(figure?.standing ?? [bot.face?.color, bot.face?.shape, bot.face?.material].compactMap { $0 }.joined(separator: ", "))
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
                // The capsule begins below the voice and browser buttons.
                // Give a large name the space beneath them on narrow phones.
                .padding(.horizontal, letters.isAccessibilitySize || (onBrowser == nil && openVoice == nil) ? 52 : 100)
            }

            HStack(spacing: 8) {
                if let controls, !docked {
                    RoundButton(icon: RailChevrons.icon(open: panelOpen), label: phoneText("Open the side panel"), size: RailChevrons.size, action: controls.open)
                        .accessibilityIdentifier("drawer-open")
                        // An iPad's window has its own buttons in this corner: ours stands beside them.
                        .padding(.leading, windowControls.width > 0 ? max(0, windowControls.width - 12 + 8) : 0)
                }
                if let openVoice, let bot {
                    Button(action: openVoice) {
                        MossGlyph(.voiceWave, size: 22).foregroundStyle(CardPalette.reply(bot.voiceAccent, .figure))
                            .dynamicTypeSize(...ComposerMetrics.iconCap)
                            .frame(width: 44, height: 44).contentShape(.circle)
                    }
                    .buttonStyle(.plain)
                    .glassEffect(.regular.interactive(), in: .circle)
                    .accessibilityLabel("Voice conversation")
                    .accessibilityIdentifier("bot-voice")
                }
                Spacer()
                if let onBrowser {
                    // The whole circle takes the finger: of a drawing in lines only the lines would.
                    Button(action: onBrowser) { SiteMark(icon: siteIcon).frame(width: 44, height: 44).contentShape(.circle) }
                        .buttonStyle(.plain)
                        .glassEffect(.regular.interactive(), in: .circle)
                        .accessibilityLabel("Browser")
                        .accessibilityIdentifier("browser-button")
                }
                if let controls {
                    RoundButton(icon: .bell, label: controls.count > 0 ? CountWords.needYou(controls.count) : phoneText("Notices"),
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

    final class Container: UIView {
        let glass = UIVisualEffectView(effect: nil)
    }

    func makeUIView(context: Context) -> Container {
        let container = Container()
        let effect = UIGlassEffect(style: .regular)
        effect.isInteractive = interaction.edge == .bottom
        container.glass.effect = effect
        container.glass.frame = container.bounds
        container.glass.autoresizingMask = [.flexibleWidth, .flexibleHeight]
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
    let bar: BotTopBar
    let reconnecting: Bool

    var body: some View {
        VStack(spacing: 0) {
            bar
            if reconnecting { ReconnectingBar() }
        }
    }
}

/// What stands at a page's top where the page goes up behind the clock: it begins under it.
struct UnderTheClock: ViewModifier {
    @Environment(\.pageBounds) private var bounds
    @State private var clearance: CGFloat = 0

    /// Never more than the clock's own room. Where the page holds more than it has room for, its top is pushed up over the screen's: room given for that too made the page higher still, which
    /// pushed it further up.
    nonisolated static func clearance(top: CGFloat, safe: CGRect) -> CGFloat { safe.isEmpty ? 0 : min(max(0, safe.minY), max(0, safe.minY - top)) }

    func body(content: Content) -> some View {
        let safe = bounds
        content.padding(.top, clearance)
            .onGeometryChange(for: CGFloat.self, of: { Self.clearance(top: $0.frame(in: .global).minY, safe: safe) }) { clearance.moves(to: $0) }
    }
}
