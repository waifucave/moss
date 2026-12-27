import OpenUI
import SwiftUI

/// One `openui-lang` block of a reply, drawn natively by OpenUI's renderer with MOSS's library (the desktop's
/// Block.tsx). Phones receive whole messages, so a block is drawn whole (`isStreaming` is always false).
/// * A block that isn't a program this library can draw (no entry, a component it hasn't, a parse that failed, or
///   more than `VisualLibrary.maxBlock` units) shows as `fallback`, the plain code it is; the reply is never broken.
/// * `live`: the conversation's turn is running and this is its newest reply. Fields and buttons wait.
/// * `canSend`: a press may become the person's message (the conversation can take one now). `send` sends it and
///   says whether it went; a refused send lets the person press again.
/// * Links open through the system's `openURL`, http and https with a host or mailto (`VisualLinks.safe`), at most one per press.
struct VisualBlock<Fallback: View>: View {
    let code: String
    var live: Bool
    var canSend: Bool
    var send: (String) async -> Bool
    /// The colour a card in a bot's reply wears: one of the ten names, or nil (an agent's reply, or a face colour pinned as a hex).
    var accent: String? = nil
    var inset: CGFloat = 0
    @ViewBuilder var fallback: () -> Fallback

    @State private var gate = VisualPressGate()
    @State private var sent = false
    @State private var state = OpenUIState([:])
    @Environment(\.openURL) private var openURL

    @Environment(\.replyStyle) private var style
    @Environment(\.botControls) private var botControls

    var body: some View {
        if VisualLibrary.drawable(code, coding: style == .fullWidth) {
            let gate = self.gate
            let _ = configure(gate)
            let width = style == .fullWidth ? VisualWidth.of(code) : .fill
            switch width {
            case .fill:
                // A wide table can scroll into the side gutters. At rest
                // the first column lines up with the transcript text.
                let extra = style == .fullWidth ? max(0, style.sideMargin - 16) : 0
                drawn(gate, extra: extra).padding(.horizontal, -extra)
            case .readable: drawn(gate).frame(maxWidth: VisualWidth.readableMax, alignment: .leading).frame(maxWidth: .infinity, alignment: .leading)
            case .content: HugWidth(minimum: VisualWidth.contentMin) { drawn(gate) }.frame(maxWidth: .infinity, alignment: .leading)
            }
        } else {
            fallback().padding(.horizontal, inset)
        }
    }

    private func drawn(_ gate: VisualPressGate, extra: CGFloat = 0) -> some View {
        OpenUIView(code, isStreaming: false, state: $state)
            .openUILibrary(style == .fullWidth ? CodeLibrary.library : VisualLibrary.library)
            .onOpenUIAction { gate.handle($0) }
            .environment(\.visualAccent, CardPalette.customPin(botControls?.bot.face?.color) ?? accent)
            .environment(\.visualBlock, VisualBlockAPI(
                live: live || sent,
                canSend: canSend,
                canOpen: true,
                press: { text, run in gate.press(text, run) }))
            .disabled(style == .fullWidth && (live || sent))
            .onChange(of: live) { gate.turnChanged() }
            .environment(\.visualInset, inset + extra)
            .accessibilityElement(children: .contain)
            .accessibilityLabel(phoneText(style == .fullWidth ? "Interactive reply" : VisualStrings.region))
    }

    /// The gate's latest send and open (a redraw brings new closures), and how it tells this view a send went.
    private func configure(_ gate: VisualPressGate) {
        gate.send = send
        let open = openURL
        gate.open = { open($0) }
        let flag = $sent
        gate.changed = { flag.wrappedValue = gate.sent }
    }
}

/// What a conversation tells its replies' interfaces: which reply is the newest (its controls wait while the turn
/// runs), whether a press may send now, and the send itself. Without it (cards, questions, anything outside a
/// conversation) a reply's `openui-lang` blocks show as their code.
struct ReplyInterfaceContext {
    let turn: ReplyTurn
    @MainActor var newestReplyID: String? { turn.now.newestReplyID }
    @MainActor var running: Bool { turn.now.running }
    @MainActor var canPress: Bool { turn.now.canPress }
    var send: @MainActor (String) async -> Bool
    var openSession: (@MainActor (String) async -> Bool)? = nil
    /// The colour a card in this conversation's replies wears (a bot's face colour, one of the ten names); nil for neutral.
    var accent: String? = nil
}

/// Where the turn stands. Only a reply with something to press reads it: a turn that starts or ends draws no other row again.
@MainActor @Observable
final class ReplyTurn {
    struct Now: Equatable { var newestReplyID: String?, running = false, canPress = false }
    var now = Now()
}

/// The same while it is the same conversation: what it sends to is the one it stands in.
extension ReplyInterfaceContext: Equatable {
    static func == (a: Self, b: Self) -> Bool { a.turn === b.turn && a.accent == b.accent && (a.openSession == nil) == (b.openSession == nil) }
}

extension EnvironmentValues {
    @Entry var replyInterface: ReplyInterfaceContext? = nil
    @Entry var visualInset: CGFloat = 0
}

/// The drawn block for one `openui-lang` fence of the reply `messageID`, or its plain code.
@MainActor
func visualSlot(code: String, block: MarkdownBlock, messageID: String, context: ReplyInterfaceContext, inset: CGFloat = 0) -> some View {
    VisualBlock(code: code,
                live: context.running && context.newestReplyID == messageID,
                canSend: context.canPress,
                send: context.send,
                accent: context.accent, inset: inset) {
        MarkdownBlockView(block: block)
    }
    #if DEBUG
    .accessibilityIdentifier("visual-reply-\(messageID)")
    #endif
}


/// How wide an interactive block is drawn in MOSS Code's reading column (the desktop's rule): a block with a table or a chart
/// takes the whole column, one with a form keeps a readable width, any other is as wide as its content. In a bubble
/// (MOSS) every block fills the bubble's column.
enum VisualWidth: Equatable {
    case fill, readable, content
    static let readableMax: CGFloat = 560
    static let contentMin: CGFloat = 240

    /// Read from the program's own components (a table or chart wins over a form).
    static func of(_ code: String) -> VisualWidth {
        if uses(code, ["Table", "BarChart", "LineChart"] + CodeLibrary.wide) { return .fill }
        if uses(code, ["Form"]) { return .readable }
        return .content
    }
    /// A component is used where its name stands alone before an opening bracket (`t = Table(`, `[Table(`), not as part of a longer name.
    private static func uses(_ code: String, _ names: [String]) -> Bool {
        let chars = Array(code)
        for name in names {
            let n = Array(name + "(")
            guard chars.count >= n.count else { continue }
            for i in 0...(chars.count - n.count) where Array(chars[i..<i + n.count]) == n {
                if i == 0 || !(chars[i - 1].isLetter || chars[i - 1].isNumber || chars[i - 1] == "_") { return true }
            }
        }
        return false
    }
}

/// As wide as the content wants, never wider than offered, and not narrower than `minimum` (or what is offered): CSS's
/// `fit-content`.
struct HugWidth: Layout {
    var minimum: CGFloat = 0
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let v = subviews.first else { return .zero }
        let ideal = v.sizeThatFits(.unspecified).width
        let offered = proposal.width ?? ideal
        let w = min(offered, max(ideal, minimum))
        return v.sizeThatFits(ProposedViewSize(width: w, height: proposal.height))
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, anchor: .topLeading, proposal: ProposedViewSize(width: bounds.width, height: bounds.height))
    }
}
