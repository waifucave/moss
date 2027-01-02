import SwiftUI

/// A conversation cut into blocks that stay as they are while new messages come: only the block something changed in is drawn and
/// laid out again. A block keeps its first row, and with it its place in the view tree, when messages come after it or before it.
/// Only those near the screen are live (`BlockSight`), so a message costs the same however long the conversation is.
@MainActor
final class RowBlocks {
    static let size = 8
    /// The same for an earlier page, whose blocks come in one after the other (`BlockSight.comes`): each is a picture's work while the person may be reading on.
    static let early = 2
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
        /// What was answered to the questions asked in it, by call id: their cards show it.
        var given: [String: [QuestionAnswer]] = [:]
        /// The message each reply in it answers, in a line, over the reply (by its id).
        var quotes: [String: String] = [:]
        /// Another number whenever anything in it changed.
        var version = 0

        func says(_ b: Block) -> Bool { rows == b.rows && before == b.before && replies == b.replies && answered == b.answered && given == b.given && quotes == b.quotes }
    }
    private var made = 0
    private var starts: Set<String> = []
    private var seen: [ChatMessage] = []
    private var blocks: [Block] = []

    /// `whole`: one block after the first rows, however long it grows (a coding session, whose rows are drawn as they always were); a page that comes in before it is cut all the same.
    func of(_ all: [ChatMessage], whole: Bool) -> [Block] {
        if same(all, seen) { return blocks }
        seen = all
        let read = whole ? (messages: all, given: [:], links: [:], ups: [:]) : Self.read(all)
        let messages = read.messages, given = read.given
        let lines = read.links.isEmpty ? [:] : Dictionary(messages.map { ($0.id, $0) }, uniquingKeysWith: { _, b in b })
        let quotes = Dictionary(uniqueKeysWithValues: read.links.compactMap { id, to -> (String, String)? in
            // The bubble that was held; a message that was taken back has none.
            let held = lines[to]?.takenBack == true ? nil : lines[id]?.repliedOn?.line
            return (held ?? lines[to]?.inALine ?? lines[id]?.replied?.inALine).map { (id, $0) }
        })
        var cuts: [Int] = []
        for i in messages.indices where starts.contains(messages[i].rowID) { cuts.append(i) }
        if messages.isEmpty { cuts = [] } else if whole, cuts.isEmpty {
            // (Its first rows apart: what comes in before them changes how the first one begins, and all in its block are gone through for it.)
            cuts = messages.count > 2 * Self.size ? [0, Self.size] : [0]
        } else {
            // Before the first known block (earlier messages were loaded), and after the last one.
            let first = cuts.first ?? messages.count
            cuts.insert(contentsOf: Array(stride(from: 0, to: first, by: cuts.isEmpty ? Self.size : Self.early)), at: 0)
            while !whole, let last = cuts.last, messages.count - last > Self.size { cuts.append(last + Self.size) }
        }
        starts = Set(cuts.map { messages[$0].rowID })
        var questions: [String: String] = [:]
        for m in messages { if let q = m.question { questions[q.callId] = q.text } }
        var out: [Block] = [], next: String?
        let stood = Dictionary(blocks.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        for n in cuts.indices.reversed() {
            let range = cuts[n]..<(n + 1 < cuts.count ? cuts[n + 1] : messages.count)
            var replies: [String: String] = [:], answered: [String: String] = [:]
            for i in range.reversed() {
                let m = messages[i]
                if m.role == .user { next = m.text } else if m.role == .bot, let next { replies[m.id] = next }
                if let id = m.answersQuestion { answered[id] = questions[id] }
            }
            var block = Block(id: messages[range.lowerBound].rowID, rows: Array(messages[range]), before: range.lowerBound > 0 ? messages[range.lowerBound - 1] : nil,
                              replies: replies, answered: answered,
                              given: given.filter { id, _ in messages[range].contains { $0.question?.callId == id } }, quotes: quotes.filter { id, _ in messages[range].contains { $0.id == id } })
            if let was = stood[block.id], was.says(block) { block = was } else { made += 1; block.version = made }
            out.append(block)
        }
        blocks = out.reversed()
        return blocks
    }

    /// A bot's question keeps its card, which shows what was picked: that needs no bubble of the person's, and the bot's next message names
    /// it: it is a reply to that question. Own words are a bubble like any other. `links`: which message each reply answers; `ups`: the way to the first
    /// one of its thread, which the environment names (what is between may not be loaded).
    static func read(_ log: [ChatMessage]) -> (messages: [ChatMessage], given: [String: [QuestionAnswer]], links: [String: String], ups: [String: String]) {
        let all = PhotoRows.joined(log)
        var links: [String: String] = [:], threads: [String: String] = [:]
        for m in all { if let to = m.replyTo { links[m.id] = to; threads[m.id] = m.thread } }
        var ups: [String: String] { links.merging(threads) { _, thread in thread } }
        let asked = Dictionary(all.compactMap { m in m.question.map { ($0.callId, $0) } }, uniquingKeysWith: { _, b in b })
        if asked.isEmpty { return (all, [:], links, ups) }
        let cards = Dictionary(all.compactMap { m in m.question.map { ($0.callId, m.id) } }, uniquingKeysWith: { _, b in b })
        var out: [ChatMessage] = [], given: [String: [QuestionAnswer]] = [:], pick: String?
        for (id, q) in asked where q.given != nil { given[id] = q.given }
        for m in all {
            if m.role == .user, let id = m.answersQuestion, let q = asked[id] {
                let answers = m.answers ?? [.init(question: q.text, answer: m.text)]
                given[id] = answers
                let said = answers.map { a in (a.answer, q.parts.first { $0.text == a.question }?.picks(in: a.answer) ?? []) }
                if let own = said.first(where: { $0.1.isEmpty && $0.0 != "Skipped" }) {
                    var plain = m
                    plain.text = own.0; plain.answersQuestion = nil; plain.answers = nil
                    out.append(plain); pick = nil
                } else {
                    let labels = said.flatMap(\.1)
                    pick = labels.isEmpty ? nil : cards[id]
                }
                continue
            }
            if m.role == .user { pick = nil }
            if m.role == .bot, let card = pick { if links[m.id] == nil { links[m.id] = card }; pick = nil }
            out.append(m)
        }
        return (out, given, links, ups)
    }
    /// The first message of the thread a message is in.
    static func root(of id: String, in links: [String: String]) -> String {
        var at = id, seen: Set<String> = [id]
        while let up = links[at], seen.insert(up).inserted { at = up }
        return at
    }

    /// The very same array: nothing is compared, whatever its length.
    private func same(_ a: [ChatMessage], _ b: [ChatMessage]) -> Bool {
        a.count == b.count && a.withUnsafeBufferPointer { x in b.withUnsafeBufferPointer { y in x.baseAddress == y.baseAddress } } && !a.isEmpty
    }
}

/// Which blocks are far from the screen. A far one stands as empty space of exactly the height it has, so nothing moves when it goes
/// or comes back; one whose height isn't known as it is now is always live. One that comes back keeps the height it had until what it
/// holds is there again (a picture that loads). Places are told from the conversation's end.
@MainActor @Observable
final class BlockSight {
    /// What the scroll view shows, in points above its content's end, and how wide it is.
    struct Shown: Equatable {
        var above: CGFloat, height: CGFloat, width: CGFloat
        /// Told only about every quarter of a screen.
        init(above: CGFloat, height: CGFloat, width: CGFloat) {
            let step = max(100, height / 4)
            self.above = (above / step).rounded() * step; self.height = height; self.width = width
        }
    }
    struct Measured: Equatable { let look: Look; let height: CGFloat }
    /// Everything a block's height hangs on: what its rows say, the marks under them, and the day its times are told by.
    struct Look: Equatable { let version: Int; var seen: String?; var last: String?; var day = 0 }
    /// A Debug build launched with `-allRows` keeps every row live, to compare with.
    static let isOn: Bool = {
        #if DEBUG
        !ProcessInfo.processInfo.arguments.contains("-allRows")
        #else
        true
        #endif
    }()

    private(set) var far: Set<String> = []
    @ObservationIgnored private var order: [String] = []
    @ObservationIgnored private var heights: [String: Measured] = [:]
    @ObservationIgnored private var shown: Shown?
    /// A block that must be there: the one that is scrolled to.
    @ObservationIgnored private var wanted: String?
    /// The ones that came back a moment ago: they keep the height they had.
    private(set) var back: Set<String> = []
    private static let loads = Duration.seconds(3)
    /// Something goes in above what is read, and the view is moved by as much: between the two its numbers say that it shows something else. What was in sight
    /// stays, and what is said meanwhile counts once it is over.
    @ObservationIgnored private var kept = false
    @ObservationIgnored private var said: Shown?
    func keeps(_ on: Bool) {
        kept = on
        guard !on, let now = said else { return }
        said = nil
        shows(now)
    }
    #if DEBUG
    /// How many blocks were taken down, and how many were drawn again.
    @ObservationIgnored private(set) var changes = (down: 0, again: 0)
    #endif

    /// A block of an earlier page on its way in: until it is its turn nothing of it is drawn, and it takes no room.
    @MainActor @Observable final class Turn {
        fileprivate(set) var came = false
        @ObservationIgnored fileprivate let rows: Int
        init(rows: Int) { self.rows = rows }
    }
    @ObservationIgnored private var turns: [String: Turn] = [:]
    /// The blocks that wait for their turn, the nearest to what is read last.
    @ObservationIgnored private var ahead: [String] = []
    var someWait: Bool { !ahead.isEmpty }
    /// A page of earlier messages went in, and nothing of it is drawn yet. Its blocks come one after the other, the nearest first, each in a picture of its own: all
    /// its rows laid out in one picture held the screen for half a second.
    func comes(_ blocks: [RowBlocks.Block]) {
        let there = Set(order)
        guard !there.isEmpty else { return }
        let new = blocks.prefix { !there.contains($0.id) && turns[$0.id] == nil }
        for b in new { turns[b.id] = Turn(rows: b.rows.count) }
        ahead.insert(contentsOf: new.map(\.id), at: 0)
    }
    /// The next block comes in.
    func brings() {
        guard let next = ahead.popLast(), let turn = turns[next] else { return }
        turn.came = true
        #if DEBUG
        PageTimes.shared.comes(rows: turn.rows)
        #endif
    }
    func waits(_ id: String) -> Bool { turns[id].map { !$0.came } ?? false }

    /// The blocks there are now, in order.
    func holds(_ blocks: [RowBlocks.Block]) { order = blocks.map(\.id) }
    func measured(_ id: String, _ m: Measured) {
        if back.contains(id), let known = heights[id], known.look == m.look, m.height < known.height { return }
        heights[id] = m
        settle()
    }
    func shows(_ now: Shown) {
        if kept { said = now; return }
        // Another width sets the rows anew.
        if let shown, shown.width != now.width { heights = [:] }
        shown = now
        settle()
    }
    /// The text's size changed: every height is another.
    func forget() { heights = [:]; settle() }
    func want(_ id: String?) {
        // All that stands between it and what is read comes with it.
        if let id, ahead.contains(id) { while ahead.contains(id) { brings() } }
        wanted = id; settle()
    }

    /// The height of the empty space a block stands as; none: it is live.
    func space(for id: String, _ look: Look) -> CGFloat? {
        guard far.contains(id), let m = heights[id], m.look == look else { return nil }
        return m.height
    }
    /// The least height of a live block; none: as high as its rows are.
    func least(for id: String, _ look: Look) -> CGFloat? {
        guard back.contains(id), let m = heights[id], m.look == look else { return nil }
        return m.height
    }

    #if DEBUG
    /// How much of the screen shows the empty space of a far block, in points, with the content's end `above` its bottom.
    func empty(above: CGFloat, height: CGFloat) -> CGFloat {
        var y: CGFloat = 0, empty: CGFloat = 0
        for id in order.reversed() {
            guard let h = heights[id]?.height else { break }
            if far.contains(id) { empty += max(0, min(y + h, above + height) - max(y, above)) }
            y += h + ChatRhythm.sameSpeaker
        }
        return empty
    }
    #endif

    private func settle() {
        var out: Set<String> = []
        if let shown {
            // A screen more on either side is there before it is seen.
            let from = shown.above - shown.height, to = shown.above + 2 * shown.height
            var y: CGFloat = 0
            for (n, id) in order.reversed().enumerated() {
                guard let height = heights[id]?.height else { y += shown.height; continue }
                if n > 0, id != wanted, y > to || y + height < from { out.insert(id) }
                y += height + ChatRhythm.sameSpeaker
            }
        }
        guard out != far else { return }
        let came = far.subtracting(out)
        #if DEBUG
        changes.down += out.subtracting(far).count
        changes.again += came.count
        #endif
        far = out
        if came.isEmpty { return }
        back.formUnion(came)
        Task { [weak self] in
            try? await Task.sleep(for: Self.loads)
            self?.back.subtract(came)
        }
    }
}

/// One block's place: its rows, or while it is far from the screen the space they take. It is asked anew only when something of it
/// changed, so a message that comes asks its own block and not every one there is.
struct BlockPlace<Rows: View & Equatable>: View, Equatable {
    let id: String
    let look: BlockSight.Look
    let sight: BlockSight?
    /// Who knows whether it waits for its turn to come in.
    let line: BlockSight?
    let rows: Rows
    nonisolated static func == (a: Self, b: Self) -> Bool { a.id == b.id && a.look == b.look && a.sight === b.sight && a.line === b.line && a.rows == b.rows }
    var body: some View {
        if line?.waits(id) == true {
            EmptyView()
        } else if let space = sight?.space(for: id, look) {
            Color.clear.frame(height: space)
        } else {
            let least = sight?.least(for: id, look)
            rows.equatable().onGeometryChange(for: BlockSight.Measured.self) { .init(look: look, height: $0.size.height) } action: { sight?.measured(id, $0) }
                .frame(minHeight: least, alignment: .top)
                // What it holds is there now: from here on it is as high as it is.
                .onGeometryChange(for: BlockSight.Measured?.self) { least == nil ? .init(look: look, height: $0.size.height) : nil } action: { if let now = $0 { sight?.measured(id, now) } }
        }
    }
}

/// The line that says the day. It stands in the middle, where the bot's name (a session's title) stands over the thread: it is gone before it would
/// come under it, so a conversation a little longer than the screen begins below the name, never with half a line behind it.
struct DayLine: View {
    let words: String
    @Environment(\.threadHead) private var head
    /// How much of it is seen with its top at `top`, under a name that ends at `head`.
    nonisolated static func seen(_ top: CGFloat, under head: CGFloat) -> CGFloat { min(1, max(0, (top - head) / 6)) }
    var body: some View {
        Text(words).visualEffect { [head] line, place in line.opacity(Self.seen(place.frame(in: .global).minY, under: head)) }
    }
}

extension EnvironmentValues {
    /// Where what stands over a conversation ends, on the screen.
    @Entry var threadHead: CGFloat = 0
}

/// The rows of one block.
struct ConversationRows: View, Equatable {
    @Environment(\.workBoard) private var board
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
    /// The bot's open question, when the row it was asked in is here: it is answered in that row's place.
    var open: AskQuestion? = nil
    var answering: (AskQuestion) -> AnyView = { _ in AnyView(EmptyView()) }
    let share: (ChatReplyFile, ChatMessage) -> Void
    @Environment(SessionsListModel.self) private var sessions: SessionsListModel?

    /// The person's messages here that have versions.
    private var versions: [String: ChatVersions.Place] {
        guard model.isChat, !model.isSideChat, let sessions else { return [:] }
        return model.versions(ChatVersions.places(in: model.sessionID, sessions.sessions))
    }

    nonisolated static func == (a: Self, b: Self) -> Bool {
        a.room === b.room && a.model === b.model && a.speaker == b.speaker && a.seenID == b.seenID && a.lastAnswer == b.lastAnswer
            && a.open?.callId == b.open?.callId && a.now == b.now && a.day == b.day && a.places.count == b.places.count
            && a.places.allSatisfy { id, p in b.places[id].map { $0.end == p.end && $0.top == p.top } ?? false }
            && a.block.id == b.block.id && a.block.version == b.block.version
    }

    var body: some View {
        #if DEBUG
        let _ = CalmWatch.drew("block")
        #endif
        let chat = model.kind == .bot, versions = versions
        VStack(alignment: .leading, spacing: ChatRhythm.sameSpeaker) {
            ForEach(Array(block.rows.enumerated()), id: \.element.rowID) { i, m in
                let prev = i > 0 ? block.rows[i - 1] : block.before
                let divider = prev == nil || m.at - (prev?.at ?? 0) > 30 * 60_000
                let followsSeen = seenID != nil && prev?.id == seenID
                if divider {
                    let now = now ?? Int64(Date().timeIntervalSince1970 * 1000)
                    DayLine(words: chat ? TimeText.chatDivider(at: m.at, now: now) : TimeText.divider(at: m.at, now: now))
                        .font(chat ? .caption : .footnote).foregroundStyle(Theme.subtle).frame(maxWidth: .infinity)
                        .padding(.top, chat ? 20 : 6).padding(.bottom, chat ? 12 : 6)
                        .accessibilityAddTraits(.isHeader)
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { if chat { room?.measured("day/" + m.rowID, $0) } }
                        .modifier(MakesRoom(place: places[m.rowID]?.top ?? BubblePlace(), room: chat ? room : nil))
                }
                if !chat, model.fresh?.shown.line == m.rowID { NewLine().id(NewLine.id) }
                VStack(alignment: m.role == .user ? .trailing : .leading, spacing: ChatRhythm.sameSpeaker) {
                    if !chat, m.quiet != nil {
                        QuietLineView(message: m, model: model)
                    } else if !m.stepsTogether.isEmpty, let board {
                        CommandSummary(board: board, steps: m.stepsTogether)
                    } else if let step = m.step, let board {
                        WorkLine(board: board, step: step, seq: EarlierShown.seq(ofMessage: m.id), at: m.at)
                    } else if let proposal = m.proposal, let board {
                        ProposalLine(board: board, proposal: proposal)
                    } else if m.error || m.failedTurn {
                        TurnFailure(message: m, model: model, card: chat)
                            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { if chat { room?.measured(ChatRoom.piece(m.rowID, 0), $0) } }
                            .modifier(MakesRoom(place: places[m.rowID]?.end ?? BubblePlace(), room: chat ? room : nil))
                    } else if let name = m.savedSecret {
                        SavedSecretBlock(name: name)
                            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { room?.measured(ChatRoom.piece(m.rowID, 0), $0) }
                    } else if let warning = m.warning {
                        WarningCard(words: PhoneWords.current.told(m.told, m.text, warning.code), red: warning == .modelEnded)
                            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { room?.measured(ChatRoom.piece(m.rowID, 0), $0) }
                            .modifier(MakesRoom(place: places[m.rowID]?.end ?? BubblePlace(), room: room))
                    } else if chat, let q = m.question {
                        Group {
                            if let open, q.callId == open.callId { answering(open) } else {
                                AnsweredQuestionView(question: q, asker: speaker, answers: block.given[q.callId] ?? []).modifier(SeatOf(id: m.id, flight: model.flight))
                            }
                        }
                        .modifier(QuestionSeat(call: q.callId, place: places[m.rowID]?.end ?? BubblePlace(), room: room))
                    } else if let open, m.question?.callId == open.callId { answering(open) } else {
                        if let words = block.quotes[m.id] {
                            ReplyLine(words: words) { model.open(threadOf: m.id) }
                                .disabled(m.message == nil)
                                .modifier(ReturnToReplyLine(id: m.id, model: model))
                                .modifier(ShowsAsItRises(chat && room?.awake == true && m.role == .bot && MessageMotion.comes(m.cameAt)))
                                .modifier(LeavesForThread(id: m.id, flight: model.flight, line: true))
                                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { if chat { room?.measured(ChatRoom.quote(m.rowID), $0) } }
                                .modifier(MakesRoom(place: places[m.rowID]?.top ?? BubblePlace(), room: chat ? room : nil))
                        }
                        if m.takenBack { TakenBack(who: m.role == .user ? phoneText("You") : speaker).modifier(SeatOf(id: m.id, flight: model.flight)) } else {
                        MessageRow(message: m, botName: speaker, place: places[m.rowID]?.end ?? BubblePlace(), room: room,
                                   mark: m.delivery?.visible(in: model.kind, newest: m.id == seenID),
                                   answered: block.answered, replied: block.replies[m.id], onOpenReplyFile: { share($0, m) })
                            .equatable()
                            .modifier(SeatOf(id: m.id, flight: chat ? model.flight : nil))
                            .alignmentGuide(.bubbleMiddle) { $0[explicit: .bubbleMiddle] ?? $0[VerticalAlignment.center] }
                        if m.edited { EditedMark().padding(.top, -1).opacity(model.flight.held == m.id ? 0 : 1).modifier(LeavesForThread(id: m.id, flight: model.flight)) }
                        }
                    }
                }
                    .modifier(MessageActions(message: m, model: model))
                    .modifier(BubbleColumn(outgoing: m.role == .user))
                    .modifier(ComesIntoView(fresh: model.fresh, seq: EarlierShown.seq(ofMessage: m.id)))
                    .id(m.rowID)
                    #if DEBUG
                    .background {
                        if KeyboardTrace.shared.enabled && m.id == model.messages.last?.id { KeyboardMarker(composer: false) }
                    }
                    #endif
                    .padding(.top, divider ? 0 : chat ? ChatRhythm.extra(after: prev, before: m, seen: seenID) : ChatRhythm.extra(after: prev?.role, before: m.role, followsSeen: followsSeen))
                if let place = versions[m.id] { VersionsLine(place: place) { model.opens = .version($0, at: place.at, unsent: nil) } }
                if !chat, board != nil, m.agent != nil || m.reportSession != nil { ReportSourceLink(message: m) }
                if !chat, m.failedTurn, let board, board.canRetry(m) {
                    if board.retryFailed == m.id {
                        Text("The environment didn’t confirm the retry. Check the conversation before sending again.")
                            .font(.footnote).foregroundStyle(Theme.subtle)
                    } else if board.retried != m.id {
                        Button(phoneText("Try again"), moss: .refresh) { Task { await board.retry(m) } }
                            .buttonStyle(.plain).frame(minHeight: 44).disabled(board.retrying != nil).accessibilityIdentifier("retry-turn")
                    }
                }
                if m.role == .bot || m.role == .agent, !m.takenBack, let board, board.features.contains("terminals"), m.text.contains("~~~") || m.text.contains("\u{60}\u{60}\u{60}") {
                    CommandChoices(message: m, board: board)
                }
                if !m.changedCalls.isEmpty, let board, !board.features.isEmpty {
                    Button(phoneText("Changes in this turn"), moss: .fileDiff) { board.showing = .edits(m.changedCalls) }
                        .frame(minHeight: 44).buttonStyle(.plain)
                }
                if m.id == lastAnswer, !m.text.isEmpty { CodeAnswerActions(message: m, model: model) }
            }
        }
    }
}
