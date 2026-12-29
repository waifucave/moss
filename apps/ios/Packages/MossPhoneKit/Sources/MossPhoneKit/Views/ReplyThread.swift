import SwiftUI

/// What a message says in a line, for the reply that stands under it.
extension ChatMessage {
    var inALine: String {
        if takenBack { return phoneText("A message that was taken back") }
        if let question { return question.parts.first?.text ?? question.text }
        let said = Markdown.plainText(Markdown.cachedBlocks(text)).split(whereSeparator: \.isNewline).first.map(String.init) ?? ""
        return said.isEmpty ? file?.name ?? files.first?.name ?? phoneText("A message") : said
    }
}
extension HeldBubble {
    /// The line of a reply to this one bubble: its first line.
    var line: String? { words?.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.first { !$0.isEmpty } }
}
extension ReplyLink.Said {
    /// The same for one that isn't loaded here, as the environment says how it begins.
    var inALine: String {
        var m = ChatMessage(id: "", role: mine ? .user : .bot, text: text, at: 0)
        m.takenBack = takenBack
        return text.isEmpty && !takenBack ? files.first ?? m.inALine : m.inALine
    }
}

/// The line over a reply: the message it answers. A press opens their thread.
struct ReplyLine: View {
    let words: String
    let open: () -> Void
    var body: some View {
        Button(action: open) {
            HStack(spacing: 8) {
                ReplyArrow().stroke(style: .init(lineWidth: 1.6, lineCap: .round, lineJoin: .round)).frame(width: 14, height: 18)
                Text(verbatim: words).fadesWhenLong(alwaysFade: true)
            }
            .font(.footnote.weight(.medium)).foregroundStyle(Theme.subtle)
            .padding(.horizontal, ChatRhythm.horizontal + 2).padding(.top, 10).padding(.bottom, 2)
            // As far as the gap to the message on either side goes.
            .contentShape(.rect.inset(by: -ChatRhythm.sameSpeaker))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(phoneText("Reply to: {0}", words)).accessibilityHint("Shows the whole thread")
    }
}

/// Request focus only after the overlay has left and the original line is back in the accessibility tree.
struct ReturnToReplyLine: ViewModifier {
    let id: String
    let model: ConversationModel
    @AccessibilityFocusState private var focused: Bool

    func body(content: Content) -> some View {
        content.accessibilityFocused($focused)
            .task(id: model.restoreReplyLine == id) {
                guard model.restoreReplyLine == id else { return }
                await FrameClock.presented()
                guard !Task.isCancelled, model.restoreReplyLine == id, model.openThread == nil else { return }
                focused = true
                model.restoreReplyLine = nil
            }
    }
}
/// Down, then to the right.
private struct ReplyArrow: Shape {
    func path(in r: CGRect) -> Path {
        Path { p in
            p.move(to: .init(x: 1.5, y: 4.5)); p.addLine(to: .init(x: 1.5, y: 8))
            p.addQuadCurve(to: .init(x: 4, y: 10.5), control: .init(x: 1.5, y: 10.5)); p.addLine(to: .init(x: 12.5, y: 10.5))
            p.move(to: .init(x: 9.5, y: 7.5)); p.addLine(to: .init(x: 12.5, y: 10.5)); p.addLine(to: .init(x: 9.5, y: 13.5))
        }
    }
}

/// Under a message its sender corrected.
struct EditedMark: View {
    var body: some View { Text("Edited").font(.caption2).foregroundStyle(Theme.subtle).padding(.horizontal, ChatRhythm.horizontal) }
}
/// In the place of a message its sender took back.
struct TakenBack: View {
    let who: String
    var body: some View {
        Text(phoneText("{0} took this message back", who)).font(.subheadline).foregroundStyle(Theme.subtle)
            .padding(.horizontal, ChatRhythm.horizontal).padding(.vertical, ChatRhythm.vertical)
            .overlay { RoundedRectangle(cornerRadius: ChatRhythm.radius, style: .continuous).strokeBorder(BubbleRim.colour, lineWidth: 1) }
    }
}

/// The chat's messages and the thread's are the same ones: where each stands in the chat, and which are in the thread now (their places in the
/// chat stay, empty).
@MainActor @Observable final class ThreadFlight {
    var inThread: Set<String> = []
    /// Whose lines are gone meanwhile: they fade as the thread comes, and come back while it goes.
    var linesAway: Set<String> = []
    @ObservationIgnored var places: [String: ViewPlace] = [:]
    /// The held message, and how far down it was moved.
    @ObservationIgnored var lifted: (id: String, by: CGFloat) = ("", 0)
    /// The message that is held: "Edited" under it goes meanwhile, as the menu stands there.
    var held: String?
    nonisolated init() {}
    /// The thread's messages stand over the chat's.
    static func ready() async { for _ in 0..<3 { await FrameClock.presented() } }
}
/// Tells where a message's bubble stands in the chat.
struct SeatOf: ViewModifier {
    let id: String
    let flight: ThreadFlight?
    @State private var place = ViewPlace()
    func body(content: Content) -> some View {
        content.opacity(flight?.inThread.contains(id) == true ? 0 : 1).background { if let flight { PlaceReader(place: place).onAppear { flight.places[id] = place } } }
    }
}
/// What stands with a message in the chat: the line over it, or the word under it, which the thread has too.
struct LeavesForThread: ViewModifier {
    let id: String
    let flight: ThreadFlight
    var line = false
    func body(content: Content) -> some View { content.opacity((line ? flight.linesAway : flight.inThread).contains(id) ? 0 : 1) }
}

private struct ThreadMessageKey: EnvironmentKey { static let defaultValue: String? = nil }
private struct AnsweredPiecesKey: EnvironmentKey { static let defaultValue: Set<String>? = nil }
extension EnvironmentValues {
    /// In the open thread: the message a bubble is of (its `id`), and the bubbles of this message that are answered there. They stand as they are, its others are paler.
    var threadMessage: String? { get { self[ThreadMessageKey.self] } set { self[ThreadMessageKey.self] = newValue } }
    var answeredPieces: Set<String>? { get { self[AnsweredPiecesKey.self] } set { self[AnsweredPiecesKey.self] = newValue } }
}

/// One thread over the conversation, its messages back to back over the message box, which answers in it. As in the system's Messages they come from
/// where they stand in the chat, the ones out of sight from beyond the edge, and go back there. A press beside them closes it, and so does a message
/// of the bot's that isn't in it.
struct ThreadOver: View {
    let messages: [ChatMessage]
    let given: [String: [QuestionAnswer]]
    let speaker: String
    let context: ReplyInterfaceContext
    let now: Int64?
    let model: ConversationModel
    /// What the bot does now, under them.
    let step: String?
    /// How far each still is from its place here.
    @State private var ways: [String: CGFloat] = [:]
    @State private var here = false
    @State private var ground = false
    /// Nothing moves: only then its own soft edges are there, which would lie over the chat's name and bell and go at once.
    @State private var settled = false
    @State private var seats = ThreadFlight()
    /// It was moved for the bubble that is answered.
    @State private var moved = false
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        let answered = model.answered
        GeometryReader { g in
            ScrollViewReader { page in
            ScrollView {
                VStack(alignment: .leading, spacing: ChatRhythm.sameSpeaker) {
                    if let first = messages.first {
                        Text(TimeText.chatDivider(at: first.at, now: now ?? Int64(Date().timeIntervalSince1970 * 1000))).font(.caption).foregroundStyle(Theme.subtle)
                            .frame(maxWidth: .infinity).padding(.top, Self.edge - 28).padding(.bottom, 12).opacity(ground ? 1 : 0)
                    }
                    ForEach(Array(messages.enumerated()), id: \.element.id) { i, m in
                        VStack(alignment: m.role == .user ? .trailing : .leading, spacing: 3) {
                            Group {
                                if m.takenBack { TakenBack(who: m.role == .user ? phoneText("You") : speaker) }
                                else if let q = m.question { AnsweredQuestionView(question: q, asker: speaker, answers: given[q.callId] ?? []) }
                                else { MessageRow(message: m, botName: speaker, mark: nil).equatable() }
                            }
                            .modifier(SeatOf(id: m.id, flight: seats))
                            .environment(\.answeredPieces, ground ? answered[m.id] : nil).environment(\.threadMessage, m.id)
                            if m.edited, !m.takenBack { EditedMark() }
                        }
                        // All its lines, whatever stands under it.
                        .fixedSize(horizontal: false, vertical: true)
                        .modifier(BubbleColumn(outgoing: m.role == .user))
                        .offset(y: ways[m.id] ?? 0)
                        .padding(.top, ChatRhythm.extra(after: i > 0 ? messages[i - 1].role : nil, before: m.role, followsSeen: false))
                        .transition(.offset(y: 28).combined(with: .opacity))
                    }
                    .opacity(here ? 1 : 0)
                    if let step {
                        ThinkingBubble(step: step).modifier(BubbleColumn(outgoing: false))
                            .padding(.top, ChatRhythm.extra(after: messages.last?.role, before: .bot, followsSeen: false))
                            .opacity(ground ? 1 : 0).transition(.opacity)
                    }
                }
                .padding(.horizontal, ReplyStyle.bubbles.sideMargin).padding(.bottom, ChatRhythm.endGap)
                .inReadingColumn()
                .frame(minHeight: g.size.height, alignment: .bottom)
                // Beside the messages a tap closes it; to VoiceOver, Voice Control and a switch the same place is a button with a name, after the
                // messages. Escape does it too (`AttachedKeyboard.threads`).
                .background {
                    Button { model.closeThread() } label: { Color.clear.contentShape(.rect) }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Close thread").accessibilitySortPriority(-1)
                }
                .animation(still ? nil : .smooth(duration: 0.32), value: messages.map(\.id))
                .animation(still ? nil : .smooth(duration: 0.32), value: step == nil)
            }
            .defaultScrollAnchor(.bottom)
            .scrollEdgeEffectHidden(!settled)
            .task { await open(page) }
            // The keys took a part of the page.
            .onChange(of: g.size.height) { if here { withAnimation(still ? nil : .smooth(duration: 0.25)) { sight(page) } } }
            .onChange(of: messages.last?.id) { _, last in
                guard moved, let last else { return }
                moved = false
                withAnimation(still ? nil : .smooth(duration: 0.32)) { page.scrollTo(last, anchor: .bottom) }
            }
            }
        }
        .environment(\.replyInterface, context).environment(\.replyStyle, .bubbles)
        .background { Rectangle().fill(.regularMaterial).overlay(Color(uiColor: .systemBackground).opacity(0.45)).ignoresSafeArea().opacity(ground ? 1 : 0) }
        .onChange(of: messages.map(\.id)) { _, ids in if here { model.flight.inThread = Set(ids); model.flight.linesAway = Set(ids) } }
        .onChange(of: model.saidBeside) { _, beside in if beside != nil { model.closeThread() } }
        .onChange(of: model.threadCloses) { _, closes in if closes { close() } }
        // The composer is a sibling. Keep both in reach, with the transcript hidden by ConversationScreen.
        .accessibilityElement(children: .contain).accessibilityLabel("Thread")
        .accessibilityAction(.escape) { model.closeThread() }
        .accessibilityIdentifier("reply-thread")
    }

    /// From each message's place here to its place in the chat.
    private func waysBack() -> [String: CGFloat] {
        let all = model.messages.map(\.id), page = UIScreen.main.bounds.height, chat = model.flight.places
        let firstSeen = all.firstIndex { chat[$0]?.frame != nil } ?? all.endIndex
        return Dictionary(messages.compactMap { m in
            guard let to = seats.places[m.id]?.frame else { return nil }
            let above = -to.height - 24, below = page + 24
            // One the chat doesn't draw is far away: it comes from beyond the edge it is behind.
            let from = chat[m.id]?.frame?.minY ?? ((all.firstIndex(of: m.id) ?? 0) < firstSeen ? above : below)
            return (m.id, min(max(from, above), below) - to.minY)
        }, uniquingKeysWith: { a, _ in a })
    }
    /// How far down the page's soft edge reaches, from the top of the screen, where the scroll begins.
    static let edge: CGFloat = 142
    static func place(of piece: String, in message: String) -> String { message + "/" + piece }
    /// The bubble that is held to be answered stays in sight, however long its message is.
    private func sight(_ page: ScrollViewProxy) {
        guard let to = model.answering, let on = model.answeringOn else { return }
        page.scrollTo(Self.place(of: on.piece, in: to))
        moved = true
    }
    private func open(_ page: ScrollViewProxy) async {
        guard !here else { return }
        // Laid out, not yet seen.
        await FrameClock.presented()
        if model.answeringOn != nil { sight(page); await FrameClock.presented() }
        if !still { ways = waysBack(); if let way = ways[model.flight.lifted.id] { ways[model.flight.lifted.id] = way + model.flight.lifted.by } }
        model.flight.lifted = ("", 0)
        here = true
        model.flight.inThread = Set(messages.map(\.id))
        AccessibilityNotification.ScreenChanged().post()
        // One picture of them exactly over the chat's, and off they go.
        await FrameClock.presented()
        withAnimation(still ? nil : .easeOut(duration: 0.18)) { model.flight.linesAway = Set(messages.map(\.id)) }
        withAnimation(still ? nil : .spring(duration: 0.5, bounce: 0.12)) { ways = [:]; ground = true } completion: { if !model.threadCloses { settled = true } }
    }
    private func close() {
        guard !still, here else { model.threadGone(); return }
        settled = false
        withAnimation(.easeInOut(duration: 0.26).delay(0.14)) { model.flight.linesAway = [] }
        withAnimation(.smooth(duration: 0.38), completionCriteria: .logicallyComplete) { ways = waysBack(); ground = false } completion: { model.threadGone() }
    }
}
