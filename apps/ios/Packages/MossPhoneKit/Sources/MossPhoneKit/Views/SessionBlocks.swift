import SwiftUI

extension EnvironmentValues {
    /// What is known of this environment's coding sessions, for a bot's blocks that point to them.
    @Entry var linkedSessions: SessionsListModel? = nil
}

/// Keeps what is known of the sessions current while the conversation on the screen points to one.
struct KeepsSessions: ViewModifier {
    let model: ConversationModel
    private var points: Bool {
        model.kind == .bot && model.messages.contains { $0.role == .bot && $0.text.contains("```moss-bot") && $0.text.contains("\"session\"") }
    }
    func body(content: Content) -> some View {
        content
            .environment(\.linkedSessions, model.linkedSessions)
            .task(id: points) { if points { model.linkedSessions?.start() } }
            .onDisappear { model.linkedSessions?.stopListening() }
    }
}

extension SessionRow {
    /// What the session is doing, in the lists' own words, and "Done" when it has finished; nothing where there is nothing to say.
    var word: String? { badge == .none ? (status == .idle ? "Done" : nil) : badge.rawValue }
}

/// The coding sessions a bot points to: each a block of its own, one under the other as bubbles are and all of one width.
struct SessionBlocks: View {
    let sessions: [BasicPart.SessionRef]
    let open: (@MainActor (String) async -> Bool)?
    @Environment(\.pageBounds) private var bounds
    var body: some View {
        VStack(spacing: ChatRhythm.sameSpeaker) {
            ForEach(sessions, id: \.id) { SessionBlock(session: $0, open: open) }
        }
        // As wide as a bubble of the bot's words may be.
        .frame(width: bounds.isEmpty ? 280 : bounds.width * 0.70)
    }
}

/// One session: the bubble's grey and corners with a thin rim, the agent's mark, its name, and where it runs and what it is doing as far as
/// that is known. The whole block opens it; its id is never shown.
struct SessionBlock: View {
    let session: BasicPart.SessionRef
    let open: (@MainActor (String) async -> Bool)?
    @Environment(\.linkedSessions) private var known
    @State private var opening = false
    @State private var failed = false

    /// How much of the text's colour the rim takes: a step darker than the block on light, lighter on dark.
    static let rim = 0.16

    static func line(_ row: SessionRow?, known: SessionsListModel?, failed: Bool) -> String? {
        if let known, known.loaded, row == nil { return known.loadFailed ? "Can’t be reached right now." : "This session can’t be found." }
        if failed { return "Couldn’t open it. Try again." }
        guard let row else { return nil }
        let said = [row.computer, row.word ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")
        return said.isEmpty ? nil : said
    }

    var body: some View {
        let row = known?.sessions.first { $0.id == session.id && $0.kind == "coding" }
        let missing = known?.loaded == true && row == nil
        let line = Self.line(row, known: known, failed: failed), name = row?.title ?? session.title
        Button {
            opening = true
            Task {
                failed = await open?(session.id) != true
                if failed { await known?.load() }
                opening = false
            }
        } label: {
            HStack(spacing: 12) {
                if let row { AgentMarkView(backend: row.backend, size: 26) }
                else { MossGlyph(.terminal, size: 22).foregroundStyle(Theme.subtle).opacity(missing ? 1 : 0).frame(width: 26) }
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: name).font(.body.weight(.medium)).foregroundStyle(missing ? Theme.subtle : Color.primary)
                    // Its place is kept while nothing is known yet, so the block doesn't grow.
                    Text(verbatim: line ?? " ").font(.footnote).foregroundStyle(Theme.subtle)
                }
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                if !missing { MossGlyph(.open, size: 17).foregroundStyle(Theme.subtle) }
            }
            .padding(.horizontal, ChatRhythm.horizontal).padding(.vertical, 11)
            .frame(minHeight: 60)
        }
        .buttonStyle(SessionBlockStyle())
        .disabled(opening || open == nil)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([name, row.map { AgentLook.of($0.backend).name }, line].compactMap { $0 }.joined(separator: ", "))
        .accessibilityAddTraits(.isButton)
        .accessibilityHint(missing ? "" : "Opens the session")
        .accessibilityIdentifier("session-block")
    }
}

extension View {
    /// The rim a coding session's block has, on any card in the conversation.
    func cardRim(_ radius: CGFloat) -> some View {
        overlay(RoundedRectangle(cornerRadius: radius, style: .continuous).strokeBorder(Color.primary.opacity(SessionBlock.rim), lineWidth: 1).allowsHitTesting(false))
    }
}

private struct SessionBlockStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: ChatRhythm.radius, style: .continuous)
        configuration.label
            .background(Color.primary.opacity(configuration.isPressed ? 0.1 : 0), in: shape)
            .background(Theme.botBubble, in: shape)
            .overlay(shape.strokeBorder(Color.primary.opacity(SessionBlock.rim), lineWidth: 1))
            .contentShape(shape)
    }
}
