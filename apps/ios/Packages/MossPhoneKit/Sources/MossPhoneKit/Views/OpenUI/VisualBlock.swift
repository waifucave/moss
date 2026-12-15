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
    @ViewBuilder var fallback: () -> Fallback

    @State private var gate = VisualPressGate()
    @State private var sent = false
    @State private var state = OpenUIState([:])
    @Environment(\.openURL) private var openURL

    var body: some View {
        if VisualLibrary.drawable(code) {
            let gate = self.gate
            let _ = configure(gate)
            OpenUIView(code, isStreaming: false, state: $state)
                .openUILibrary(VisualLibrary.library)
                .onOpenUIAction { gate.handle($0) }
                .environment(\.visualAccent, accent)
                .environment(\.visualBlock, VisualBlockAPI(
                    live: live || sent,
                    canSend: canSend,
                    canOpen: true,
                    press: { text, run in gate.press(text, run) }))
                .onChange(of: live) { gate.turnChanged() }
                .accessibilityElement(children: .contain)
                .accessibilityLabel(VisualStrings.region)
        } else {
            fallback()
        }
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
    var newestReplyID: String?
    var running: Bool
    var canPress: Bool
    var send: @MainActor (String) async -> Bool
    /// The colour a card in this conversation's replies wears (a bot's face colour, one of the ten names); nil for neutral.
    var accent: String? = nil
}

extension EnvironmentValues {
    @Entry var replyInterface: ReplyInterfaceContext? = nil
}

/// The drawn block for one `openui-lang` fence of the reply `messageID`, or its plain code.
@MainActor
func visualSlot(code: String, block: MarkdownBlock, messageID: String, context: ReplyInterfaceContext) -> some View {
    VisualBlock(code: code,
                live: context.running && context.newestReplyID == messageID,
                canSend: context.canPress,
                send: context.send,
                accent: context.accent) {
        MarkdownBlockView(block: block)
    }
}
