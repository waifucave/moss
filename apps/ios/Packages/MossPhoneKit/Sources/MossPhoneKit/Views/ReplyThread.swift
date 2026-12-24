import SwiftUI

/// What a message says in a line, for the reply that stands under it.
extension ChatMessage {
    var inALine: String {
        if takenBack { return "A message that was taken back" }
        if let question { return question.parts.first?.text ?? question.text }
        let said = Markdown.plainText(Markdown.cachedBlocks(text)).split(whereSeparator: \.isNewline).first.map(String.init) ?? ""
        return said.isEmpty ? file?.name ?? files.first?.name ?? "A message" : said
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
                Text(verbatim: words).fadesWhenLong(wrapLines: 1)
            }
            .font(.footnote.weight(.medium)).foregroundStyle(Theme.subtle)
            .padding(.horizontal, ChatRhythm.horizontal + 2).padding(.top, 10).padding(.bottom, 2)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Reply to: \(words)").accessibilityHint("Shows the whole thread")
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
        Text("\(who) took this message back").font(.subheadline).foregroundStyle(Theme.subtle)
            .padding(.horizontal, ChatRhythm.horizontal).padding(.vertical, ChatRhythm.vertical)
            .overlay { RoundedRectangle(cornerRadius: ChatRhythm.radius, style: .continuous).strokeBorder(BubbleRim.colour, lineWidth: 1) }
    }
}

/// One thread over the conversation, its messages back to back over the message box, which answers in it. A press beside them closes it.
struct ThreadOver: View {
    let messages: [ChatMessage]
    let given: [String: [QuestionAnswer]]
    let speaker: String
    let context: ReplyInterfaceContext
    let now: Int64?
    let close: () -> Void
    @State private var up = false
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        GeometryReader { g in
            ScrollView {
                VStack(alignment: .leading, spacing: ChatRhythm.sameSpeaker) {
                    if let first = messages.first {
                        Text(TimeText.chatDivider(at: first.at, now: now ?? Int64(Date().timeIntervalSince1970 * 1000))).font(.caption).foregroundStyle(Theme.subtle)
                            .frame(maxWidth: .infinity).padding(.top, 20).padding(.bottom, 12)
                    }
                    ForEach(messages.indices, id: \.self) { i in
                        let m = messages[i]
                        VStack(alignment: m.role == .user ? .trailing : .leading, spacing: 3) {
                            if m.takenBack { TakenBack(who: m.role == .user ? "You" : speaker) }
                            else if let q = m.question { AnsweredQuestionView(question: q, asker: speaker, answers: given[q.callId] ?? []) }
                            else { MessageRow(message: m, botName: speaker, mark: nil).equatable() }
                            if m.edited, !m.takenBack { EditedMark() }
                        }
                        .modifier(BubbleColumn(outgoing: m.role == .user))
                        .padding(.top, ChatRhythm.extra(after: i > 0 ? messages[i - 1].role : nil, before: m.role, followsSeen: false))
                    }
                }
                .padding(.horizontal, ReplyStyle.bubbles.sideMargin).padding(.bottom, ChatRhythm.endGap)
                .inReadingColumn()
                .frame(minHeight: g.size.height, alignment: .bottom)
                .background { Color.clear.contentShape(.rect).onTapGesture(perform: close) }
                .offset(y: up || still ? 0 : 18)
            }
            .defaultScrollAnchor(.bottom)
        }
        .environment(\.replyInterface, context).environment(\.replyStyle, .bubbles)
        .background { Rectangle().fill(.regularMaterial).overlay(Color(uiColor: .systemBackground).opacity(0.45)).ignoresSafeArea() }
        .onAppear { withAnimation(still ? nil : .smooth(duration: 0.3)) { up = true } }
        .accessibilityAddTraits(.isModal).accessibilityAction(.escape, close)
        .accessibilityIdentifier("reply-thread")
    }
}
