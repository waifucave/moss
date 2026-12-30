import SwiftUI

extension EnvironmentValues {
    /// What is known of this environment's coding sessions, for a bot's blocks that point to them.
    @Entry var linkedSessions: SessionsListModel? = nil
    /// The messages round a started session's own block that leave it out, so that it doesn't stand twice at its start.
    @Entry var repeatedSessions: Set<RepeatedSession> = []
}

struct RepeatedSession: Hashable {
    let message: String, session: String
    /// So near its start (ms) a session the bot shows is the same one said twice.
    private static let sameStart: Int64 = 120_000
    /// Round each started session's block, up to a word of the person's and no further off than that: later the bot shows it again on
    /// purpose. The Mac's `repeatedSessions`.
    static func among(_ messages: [ChatMessage]) -> Set<RepeatedSession> {
        var out = Set<RepeatedSession>(), seen = Set<String>()
        for (i, start) in messages.enumerated() {
            guard let session = start.opened else { continue }
            // Its block is there already: one is enough.
            guard seen.insert(session).inserted else { out.insert(.init(message: start.id, session: session)); continue }
            for round in [Array(messages[..<i].reversed()), Array(messages[(i + 1)...])] {
                for m in round {
                    if m.role == .user || abs(m.at - start.at) > sameStart { break }
                    if m.opened == nil { out.insert(.init(message: m.id, session: session)) }
                }
            }
        }
        return out
    }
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
            .environment(\.repeatedSessions, RepeatedSession.among(model.messages))
            .task(id: points) { if points { model.linkedSessions?.start() } }
            .onDisappear { model.linkedSessions?.stopListening() }
    }
}

extension SessionRow {
    /// What the session is doing, in the lists' own words, and "Done" when it has finished; nothing where there is nothing to say.
    var word: String? {
        // Between two of its turns a task waits for something it started.
        if isTask, status == .stopped { return "Ended" }
        if isTask, status == .idle, badge == .none { return "Waiting" }
        return badge == .none ? (status == .idle ? "Done" : nil) : badge.rawValue
    }
}

/// The coding sessions a bot points to: each a block of its own, one under the other as bubbles are, all of one width and one height.
struct SessionBlocks: View {
    let sessions: [BasicPart.SessionRef]
    let open: (@MainActor (String) async -> Bool)?
    var body: some View { BlockColumn { ForEach(sessions, id: \.id) { SessionBlock(session: $0, open: open) } } }
}

/// Blocks one under the other, of one width: the Mac's in a wide window, on an iPhone as wide as a bubble of plain words gets.
struct BlockColumn<Content: View>: View {
    private var width: CGFloat { UIDevice.current.userInterfaceIdiom == .phone ? 280 : 340 }
    @ViewBuilder let content: Content
    @Environment(\.pageBounds) private var bounds
    var body: some View {
        VStack(spacing: ChatRhythm.sameSpeaker) { content }
            .frame(width: bounds.isEmpty ? width : min(width, bounds.width - 2 * ComposerMetrics.chatSide))
    }
}

/// A web page a bot points to, drawn as a session is: a globe, its title, and what the bot says of it, or the site where it says nothing.
struct LinkBlock: View {
    let title: String, caption: String?, url: URL
    @Environment(\.dynamicTypeSize) private var size
    @Environment(\.openURL) private var openURL
    private var line: String { caption ?? url.host ?? "" }
    /// The site's own sign where everybody knows it.
    @ViewBuilder private var globe: some View {
        if let known = KnownSite(url) { known.mark.resizable().scaledToFit().foregroundStyle(known.ink(own: false) ?? .primary).frame(width: 22, height: 22).frame(minWidth: 26) }
        else { MossGlyph(.globe, size: 22).foregroundStyle(Theme.subtle).frame(minWidth: 26) }
    }
    private var opens: some View { MossGlyph(.open, size: 17).foregroundStyle(Theme.subtle) }
    var body: some View {
        let large = size.isAccessibilitySize
        Button { openURL(url) } label: {
            HStack(alignment: large ? .top : .center, spacing: 12) {
                globe
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: title).font(.body.weight(.medium)).foregroundStyle(Color.primary).fadesWhenLong(wrapLines: large ? 2 : 1)
                    Text(verbatim: line).font(.footnote).foregroundStyle(Theme.subtle).fadesWhenLong(wrapLines: large ? 2 : 1)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                opens
            }
            .multilineTextAlignment(.leading)
            .padding(.horizontal, ChatRhythm.horizontal).padding(.vertical, 11)
            .frame(minHeight: 60)
        }
        .buttonStyle(SessionBlockStyle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([title, caption, url.host].compactMap { $0 }.joined(separator: ", "))
        .accessibilityAddTraits(.isLink)
        .accessibilityHint("Opens the website")
    }
}

/// A secret the person has just given a bot: its name, on one line, in a block like a link's. The secret itself is never shown.
struct SavedSecretBlock: View {
    let name: String
    @Environment(\.dynamicTypeSize) private var size
    var body: some View {
        let large = size.isAccessibilitySize, shape = RoundedRectangle(cornerRadius: ChatRhythm.radius, style: .continuous)
        BlockColumn {
            HStack(alignment: large ? .top : .center, spacing: 12) {
                MossGlyph(.key, size: 22).foregroundStyle(Theme.subtle).frame(minWidth: 26)
                Text(verbatim: name).font(.body.weight(.medium)).foregroundStyle(Color.primary).fadesWhenLong(wrapLines: large ? 2 : 1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                MossGlyph(.checkCircle, size: 20).foregroundStyle(Theme.subtle)
            }
            .padding(.horizontal, ChatRhythm.horizontal).padding(.vertical, 11)
            .frame(minHeight: 46)
            .background(Theme.cardGround, in: shape)
            .bubbleRim()
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(phoneText("{0}, saved", name))
        .accessibilityIdentifier("private-entry-saved")
    }
}

/// One session: the bubble's grey and corners with a thin rim, the agent's mark, its name, and where it runs and what it is doing as far as
/// that is known. Both are one line, so every block is as high as the next; at the largest text sizes each has the room of two. The whole
/// block opens it; its id is never shown.
struct SessionBlock: View {
    let session: BasicPart.SessionRef
    /// What a page that read the sessions itself knows of this one.
    var given: SessionRow?
    /// The sidebar's own ground needs a lighter one.
    var ground = Theme.cardGround
    let open: (@MainActor (String) async -> Bool)?
    @Environment(\.linkedSessions) private var known
    @Environment(\.dynamicTypeSize) private var size
    @ScaledMetric(relativeTo: .body) private var marksHigh: CGFloat = 26
    @State private var opening = false
    @State private var failed = false

    static func line(_ row: SessionRow?, known: SessionsListModel?, failed: Bool) -> String? {
        if let known, known.loaded, row == nil { return known.loadFailed ? phoneText("Can’t be reached.") : phoneText("Can’t be found.") }
        if failed { return phoneText("Couldn’t open it.") }
        guard let row else { return nil }
        let said = [row.computer, row.word.map { phoneText($0) } ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")
        return said.isEmpty ? nil : said
    }

    var body: some View {
        let row = given ?? known?.sessions.first { $0.id == session.id && ($0.kind == "coding" || $0.isBots || $0.isTask) }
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
            Group {
                if size.isAccessibilitySize {
                    // The marks grow with the words: they stand above them, so a name has the whole width.
                    VStack(alignment: .leading, spacing: 4) {
                        HStack { mark(row, missing); Spacer(); if !missing, row?.isTask != true { opens } }.frame(height: marksHigh)
                        // Two lines are always kept for the name; a longer one fades at the end of the second.
                        ZStack(alignment: .topLeading) {
                            Text(verbatim: " ").lineLimit(2, reservesSpace: true).accessibilityHidden(true)
                            Text(verbatim: name).foregroundStyle(missing ? Theme.subtle : Color.primary).modifier(ConversationTitle())
                        }
                        .font(.body.weight(.medium))
                        Text(verbatim: line ?? " ").font(.footnote).foregroundStyle(Theme.subtle).lineLimit(2, reservesSpace: true)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    HStack(spacing: 12) {
                        mark(row, missing)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(verbatim: name).font(.body.weight(.medium)).foregroundStyle(missing ? Theme.subtle : Color.primary).fadesWhenLong()
                            // Its place is kept while nothing is known yet. What the session is doing is always read whole: a long environment's name gives way.
                            HStack(spacing: 0) {
                                if let row, !failed, let word = row.word {
                                    Text(verbatim: row.computer).fadesWhenLong()
                                    Text(verbatim: (row.computer.isEmpty ? "" : " · ") + phoneText(word)).lineLimit(1).fixedSize().layoutPriority(1)
                                } else { Text(verbatim: line ?? " ").fadesWhenLong() }
                            }
                            .font(.footnote).foregroundStyle(Theme.subtle)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        if !missing, row?.isTask != true { opens }
                    }
                }
            }
            .multilineTextAlignment(.leading)
            .padding(.horizontal, ChatRhythm.horizontal).padding(.vertical, 11)
            .frame(minHeight: 60)
        }
        .buttonStyle(SessionBlockStyle(ground: ground))
        .disabled(opening || open == nil || row?.isTask == true)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([name, row.flatMap { $0.isTask ? nil : AgentLook.of($0.backend).name }, line].compactMap { $0 }.joined(separator: ", "))
        .accessibilityAddTraits(.isButton)
        .accessibilityHint(missing || row?.isTask == true ? "" : phoneText("Opens the session"))
        .accessibilityIdentifier("session-block")
    }

    @ViewBuilder private func mark(_ row: SessionRow?, _ missing: Bool) -> some View {
        if row?.isTask == true { MossGlyph(.agent, size: 22).foregroundStyle(Theme.subtle).frame(minWidth: 26) }
        else if let row { AgentMarkView(backend: row.backend, size: 26) }
        else { MossGlyph(.terminal, size: 22).foregroundStyle(Theme.subtle).opacity(missing ? 1 : 0).frame(minWidth: 26) }
    }
    private var opens: some View { MossGlyph(.open, size: 17).foregroundStyle(Theme.subtle) }
}

private struct SessionBlockStyle: ButtonStyle {
    var ground = Theme.cardGround
    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: ChatRhythm.radius, style: .continuous)
        configuration.label
            .background(Color.primary.opacity(configuration.isPressed ? 0.1 : 0), in: shape)
            .background(ground, in: shape)
            .bubbleRim()
            .contentShape(shape)
    }
}
