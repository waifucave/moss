import SwiftUI

/// A conversation cut into blocks that stay as they are while new messages come: only the block something changed in is drawn and
/// laid out again, so a message costs the same however long the conversation is. A block keeps its first row, and with it its place
/// in the view tree, when messages come after it or before it.
@MainActor
final class RowBlocks {
    static let size = 24
    struct Block: Identifiable, Equatable {
        /// Its first row.
        let id: String
        let rows: [ChatMessage]
        /// The message before its first.
        let before: ChatMessage?
        /// What the person said after each of the bot's messages in it: the option of a choice they took.
        let replies: [String: String]
        /// The questions its messages answer, by call id.
        let answered: [String: String]
    }
    private var starts: Set<String> = []
    private var seen: [ChatMessage] = []
    private var blocks: [Block] = []

    /// `whole`: one block (a coding session, whose rows are drawn as they always were).
    func of(_ messages: [ChatMessage], whole: Bool) -> [Block] {
        if same(messages, seen) { return blocks }
        seen = messages
        var cuts: [Int] = []
        for i in messages.indices where starts.contains(messages[i].rowID) { cuts.append(i) }
        if whole || messages.isEmpty { cuts = messages.isEmpty ? [] : [0] } else {
            // Before the first known block (earlier messages were loaded), and after the last one.
            let first = cuts.first ?? messages.count
            cuts.insert(contentsOf: Array(stride(from: 0, to: first, by: Self.size)), at: 0)
            while let last = cuts.last, messages.count - last > Self.size { cuts.append(last + Self.size) }
        }
        starts = Set(cuts.map { messages[$0].rowID })
        var questions: [String: String] = [:]
        for m in messages { if let q = m.question { questions[q.callId] = q.text } }
        var out: [Block] = [], next: String?
        for n in cuts.indices.reversed() {
            let range = cuts[n]..<(n + 1 < cuts.count ? cuts[n + 1] : messages.count)
            var replies: [String: String] = [:], answered: [String: String] = [:]
            for i in range.reversed() {
                let m = messages[i]
                if m.role == .user { next = m.text } else if m.role == .bot, let next { replies[m.id] = next }
                if let id = m.answersQuestion { answered[id] = questions[id] }
            }
            out.append(Block(id: messages[range.lowerBound].rowID, rows: Array(messages[range]), before: range.lowerBound > 0 ? messages[range.lowerBound - 1] : nil,
                             replies: replies, answered: answered))
        }
        blocks = out.reversed()
        return blocks
    }

    /// The very same array: nothing is compared, whatever its length.
    private func same(_ a: [ChatMessage], _ b: [ChatMessage]) -> Bool {
        a.count == b.count && a.withUnsafeBufferPointer { x in b.withUnsafeBufferPointer { y in x.baseAddress == y.baseAddress } } && !a.isEmpty
    }
}

/// The rows of one block.
struct ConversationRows: View, Equatable {
    let block: RowBlocks.Block
    let model: ConversationModel
    let speaker: String
    let room: ChatRoom?
    /// Where its bubbles in sight stand; empty for a block out of sight.
    let places: [String: (end: BubblePlace, top: BubblePlace)]
    /// The person's newest message that was seen, and the answer the actions stand under, if they are here.
    let seenID: String?
    let lastAnswer: String?
    /// The clock the times are told by, and its day: "Today" is over at midnight.
    let now: Int64?
    let day: Int
    let share: (ChatReplyFile, ChatMessage) -> Void

    nonisolated static func == (a: Self, b: Self) -> Bool {
        a.room != nil && a.room === b.room && a.model === b.model && a.speaker == b.speaker && a.seenID == b.seenID && a.lastAnswer == b.lastAnswer
            && a.now == b.now && a.day == b.day && a.places.count == b.places.count
            && a.places.allSatisfy { id, p in b.places[id].map { $0.end == p.end && $0.top == p.top } ?? false } && a.block == b.block
    }

    var body: some View {
        let chat = model.kind == .bot
        VStack(alignment: .leading, spacing: ChatRhythm.sameSpeaker) {
            ForEach(Array(block.rows.enumerated()), id: \.element.rowID) { i, m in
                let prev = i > 0 ? block.rows[i - 1] : block.before
                let divider = prev == nil || m.at - (prev?.at ?? 0) > 30 * 60_000
                let followsSeen = seenID != nil && prev?.id == seenID
                if divider {
                    let now = now ?? Int64(Date().timeIntervalSince1970 * 1000)
                    Text(chat ? TimeText.chatDivider(at: m.at, now: now) : TimeText.divider(at: m.at, now: now))
                        .font(chat ? .caption : .footnote).foregroundStyle(Theme.subtle).frame(maxWidth: .infinity)
                        .padding(.top, chat ? 20 : 6).padding(.bottom, chat ? 12 : 6)
                        .accessibilityAddTraits(.isHeader)
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { if chat { room?.measured("day/" + m.rowID, $0) } }
                        .modifier(MakesRoom(place: places[m.rowID]?.top ?? BubblePlace(), room: chat ? room : nil))
                }
                MessageRow(message: m, botName: speaker, place: places[m.rowID]?.end ?? BubblePlace(), room: room,
                           mark: m.delivery?.visible(in: model.kind, newest: m.id == seenID),
                           answered: block.answered, replied: block.replies[m.id], onOpenReplyFile: { share($0, m) })
                    .equatable()
                    .modifier(MessageActions(message: m, model: model))
                    .modifier(BubbleColumn(outgoing: m.role == .user))
                    .id(m.rowID)
                    #if DEBUG
                    .background {
                        if KeyboardTrace.shared.enabled && m.id == model.messages.last?.id { KeyboardMarker(composer: false) }
                    }
                    #endif
                    .padding(.top, divider ? 0 : ChatRhythm.extra(after: prev?.role, before: m.role, followsSeen: followsSeen))
                if m.id == lastAnswer, !m.text.isEmpty { CodeAnswerActions(message: m) }
            }
        }
    }
}
