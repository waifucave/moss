import Foundation
import Observation

/// One conversation: a bot's single one, or a coding session's. A turn shows as ONE plain status line, never its tool calls.
@MainActor @Observable
public final class ConversationModel {
    public enum Source: Hashable, Sendable {
        case bot(Bot)
        case session(SessionRow)
    }

    public let source: Source
    public private(set) var messages: [ChatMessage] = []
    /// The same identity is used for drawing, VoiceOver and the real-engine receipt check.
    public var seenMessageID: String? {
        guard kind == .bot, let newest = messages.last(where: { $0.role == .user }),
              newest.delivery == .taken else { return nil }
        return newest.id
    }

    /// The turn's own line ("Alpha is thinking"), as the computer says it.
    public private(set) var turnLine: String?
    /// What the bot is doing, as the engine says it, until the turn ends: the words of its thinking bubble, and when they change.
    private var thinking = ThinkingLine()
    /// A step of this turn was heard: whatever comes now comes while the person is here.
    @ObservationIgnored private var heard = false
    @ObservationIgnored private var thinkingTask: Task<Void, Never>?
    /// The words of the bot's thinking bubble now; `nil`: there is none (it answered, or its last message only just came). A coding
    /// session has none.
    public var stepLine: String? { kind != .bot ? nil : heardAny ? thinking.shown : "Thinking" }
    /// Nothing of a turn was heard yet since the conversation opened: a bot at work says "Thinking".
    private var heardAny = false
    /// When something last moved here (seconds, the system's uptime): the bubbles make room for it.
    @ObservationIgnored private(set) var movedAt = -1.0
    /// The person's messages on their way from this phone.
    @ObservationIgnored private var sending = 0
    // Calls can overlap or nest. A completed inner call returns to the preceding live one.
    private var toolMarks: [(id: String, icon: MossIcon)] = []
    var activeTool: MossIcon? { toolMarks.last?.icon }
    /// The app's link (its root's): while the link comes back, the conversation stays as it was with a quiet line under it.
    @ObservationIgnored public var link: LinkKeeper?
    /// The link is coming back: the screen shows "Reconnecting…" in a fixed place under its top.
    public var reconnecting: Bool { link?.reconnecting == true }
    /// The one status line under the conversation: the turn's, or "Reconnecting…" while the link comes back.
    public var statusLine: String? { turnLine ?? (link?.reconnecting == true ? reconnectingText : nil) }
    public private(set) var hasEarlier = false
    public private(set) var errorText: String?
    /// A message that did not go: its words stay in the composer, and Retry sends it again under the same id (never twice).
    public private(set) var failedSend: (text: String, id: String)?
    var reply: MessageQuote?
    public var draft = "" {
        didSet {
            if draft != oldValue {
                draftStore?.setDraft(draft, host: hostID, session: draftSessionID)
            }
        }
    }
    /// What the composer's picker may offer here; `nil` until read.
    public private(set) var offers: ComposerOffers?
    /// The question waiting in this conversation: the composer's place is taken by it.
    public private(set) var question: AskQuestion?
    public private(set) var staged: [StagedImage] = []
    public private(set) var stagedFiles: [StagedFile] = []
    /// The person's reactions, by bubble. The design only: no engine keeps them yet.
    var reactions: [String: String] = [:]
    /// The replies sent from here: which message each answers. The thread that is open, by its first message, and the message that is
    /// being answered (none: the thread's last). The design only.
    private(set) var replies: [String: String] = [:]
    private(set) var openThread: String?
    private(set) var answering: String?
    /// Opens the thread a message is in; `answer`: to write a reply to that message.
    func open(threadOf id: String, answer: Bool = false, lifted: CGFloat = 0) {
        threadCloses = false
        flight.lifted = (id, lifted)
        openThread = RowBlocks.root(of: id, in: RowBlocks.read(messages, replies: replies).links)
        answering = answer ? id : nil
    }
    /// Asks it to close: its messages go back to their places first (`ThreadOver`), then it is gone.
    func closeThread() { if openThread != nil { threadCloses = true }; answering = nil }
    func threadGone() { openThread = nil; threadCloses = false; answering = nil; flight.inThread = []; flight.linesAway = [] }
    private(set) var threadCloses = false
    /// Where the chat's messages stand, and which of them are in the thread now.
    let flight = ThreadFlight()
    /// Whether the newest message is the bot's and stands beside the open thread: the chat goes on.
    var saidBeside: Bool {
        guard let openThread, let last = messages.last, last.role != .user else { return false }
        return RowBlocks.root(of: last.id, in: RowBlocks.read(messages, replies: replies).links) != openThread
    }
    /// The open thread's messages, in order, and what was picked in its questions.
    var thread: (messages: [ChatMessage], given: [String: [QuestionAnswer]]) {
        guard let openThread else { return ([], [:]) }
        let read = RowBlocks.read(messages, replies: replies)
        return (read.messages.filter { RowBlocks.root(of: $0.id, in: read.links) == openThread }, read.given)
    }
    /// What is attached, as it was picked here, by its staged path: a press on it shows it. Gone once it is sent or taken out.
    @ObservationIgnored private var copies: [String: URL] = [:]
    public func copy(of staged: String) -> URL? { copies[staged] }
    private func keepCopy(_ data: Data, named name: String, of staged: String) {
        let folder = FileManager.default.temporaryDirectory.appending(path: "attached-\(UUID().uuidString)")
        let url = folder.appending(path: (name as NSString).lastPathComponent)
        guard (try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)) != nil, (try? data.write(to: url)) != nil else { return }
        copies[staged] = url
    }
    private func dropCopy(_ staged: String) { if let url = copies.removeValue(forKey: staged) { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) } }
    public private(set) var isInterrupting = false
    /// The tab this conversation's bot or session has open on the computer, when there is one to watch: the Browser button.
    public private(set) var browserTab: ViewableTab?
    /// The first page has been read (or failed to be): the conversation is drawn only then, so it opens where it should.
    private static let unreachable = "Can't reach your environment."
    var initialLoadFailed: Bool { messages.isEmpty && errorText == Self.unreachable }
    public private(set) var loaded = false
    /// The person deleted this conversation (or its bot) on their computer: nothing more is sent to it.
    public private(set) var gone = false
    /// The session's approval level as the computer last said it (`session.list`), read only; `nil` until known.
    public private(set) var level: String?
    /// The computer that runs the session: with no level given, the session follows that computer's level.
    public private(set) var computerName: String?
    /// What a change of model or effort made during a turn says: when it takes effect. Cleared by the next one.
    public private(set) var changeNote: String?
    public var kind: ConversationKind { if case .bot = source { return .bot } else { return .codingSession } }

    @ObservationIgnored let client: EngineClient
    /// The computer it uses now, as pictures (`ComputerCard`).
    let computer = ComputerInUse()
    func screenNow() async -> BotScreenNow? {
        switch source {
        case .bot(let b): (try? await client.screenNow(bot: b.id)) ?? nil
        case .session(let s): (try? await client.screenNow(session: s.id)) ?? nil
        }
    }
    @ObservationIgnored private var sessionID: String
    @ObservationIgnored private let draftSessionID: String
    @ObservationIgnored private let hostID: String
    @ObservationIgnored private let draftStore: HostDraftStore?
    @ObservationIgnored private var listener: Task<Void, Never>?
    @ObservationIgnored private let makeID: () -> String
    @ObservationIgnored private let autoSend: String?
    /// Whether the status line last said a turn was running (the tabs are looked at again only when this changes).
    @ObservationIgnored private var turnRunning = false
    /// A read failed while the link was down: the conversation is read again when it is back.
    @ObservationIgnored private var readAgain = false

    public init(source: Source, client: EngineClient, makeID: @escaping () -> String = { UUID().uuidString }, autoSend: String? = nil, hostID: String = "default", draftStore: HostDraftStore? = nil) {
        self.autoSend = autoSend
        self.source = source; self.client = client; self.makeID = makeID
        self.hostID = hostID; self.draftStore = draftStore
        switch source {
        case .bot(let b): sessionID = b.mainSession
        case .session(let s): sessionID = s.id; level = s.level; computerName = s.computer
        }
        self.draftSessionID = sessionID
        if let saved = draftStore?.draft(host: hostID, session: draftSessionID), !saved.isEmpty {
            self.draft = saved
        }
    }

    public var title: String {
        switch source {
        case .bot(let b): return b.name
        case .session(let s): return s.title ?? "Session"
        }
    }
    public var isRunning: Bool { turnLine != nil }
    /// A press in a reply's interface is on its way.
    public private(set) var pressInFlight = false
    /// Whether a press in a reply's interface may send now: as the composer could (not gone, no turn running, no
    /// question in the composer's place) and no other press on its way.
    public var canPress: Bool { !gone && !isRunning && question == nil && !pressInFlight }
    /// What a press that didn't go says under the conversation.
    public static let pressNotSent = "Your choice wasn't sent."
    public var canSend: Bool { !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    public var placeholder: String {
        switch source {
        case .bot(let b): return "Message \(b.name)"
        case .session: return "Message"
        }
    }

    public func load() async {
        // What is heard while the page is on its way and isn't in it stays after it, as in a page read again.
        let first = !rereading
        if first { rereading = true; rereadAgain = false; heardWhileRereading = [] }
        do {
            defer { if first { heardWhileRereading = []; rereading = false; if rereadAgain { reread() } } }
            let page: MessagePage
            switch source {
            case .bot(let b): page = try await client.conversation(bot: b.id, before: nil, limit: 60)
            case .session(let s): page = try await client.history(session: s.id, before: nil, limit: 60)
            }
            sessionID = page.session
            messages = shown(withHeard(page.messages))
            hasEarlier = page.hasMore
            errorText = nil
        } catch {
            // What it already shows stays, with no error under it: it is read again when the link is back.
            if messages.isEmpty { errorText = Self.unreachable } else { readAgain = true }
            loaded = true
            return
        }
        if case .bot(let b) = source { try? await client.markRead(bot: b.id) }
        loaded = true
    }

    /// Fetches a file a reply listed, to a temp file for the share sheet: only a file an entry in this
    /// conversation lists (by the message's own `seq` and the entry's `n`); the computer checks it again.
    public func fetchReplyFile(_ file: ChatReplyFile, in message: ChatMessage) async -> URL? {
        await Self.fetch(file, in: message, session: sessionID, client: client)
    }
    static func fetch(_ file: ChatReplyFile, in message: ChatMessage, session: String, client: any EngineClient) async -> URL? {
        guard let seq = message.id.split(separator: "#").last.flatMap(String.init).flatMap(Int64.init) else { return nil }
        guard let data = try? await client.replyFile(session: session, seq: seq, n: file.n) else { return nil }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(file.name)
        do { try data.write(to: url, options: .atomic) } catch { return nil }
        return url
    }

    public func loadEarlier() async {
        guard let first = messages.first, hasEarlier else { return }
        do {
            let page: MessagePage
            switch source {
            case .bot(let b): page = try await client.conversation(bot: b.id, before: first.at, limit: 60)
            case .session(let s): page = try await client.history(session: s.id, before: first.at, limit: 60)
            }
            messages = shown(page.messages + messages)
            hasEarlier = page.hasMore
        } catch { errorText = Self.unreachable }
    }

    /// An owner (the tab bar) reads this conversation once and hands it the events: the screen showing it neither
    /// reads it again nor stops it. Set before the first `prepare()`.
    public var ownerDriven = false
    @ObservationIgnored private var prepared = false

    /// The first reading of an owner-driven conversation: its first page, the composer's offers and the tab. Once.
    public func prepare() async {
        guard !prepared else { return }
        prepared = true
        await load()
        await loadComposer()
        await refreshBrowser()
        if let t = autoSend { draft = t; await send() }
    }

    public func start() {
        if ownerDriven { Task { await self.prepare() }; return }
        guard listener == nil else { return }
        listener = Task { [weak self] in
            guard let self else { return }
            let stream = await client.events()
            await self.load()
            await self.loadComposer()
            await self.refreshBrowser()
            if let t = self.autoSend { self.draft = t; await self.send() }
            for await event in stream { self.hears(event) }
        }
    }
    public func stopListening() { if ownerDriven { return }; showAll(); listener?.cancel(); listener = nil }

    // MARK: One bubble after the other

    /// The person looks at the end of this conversation: only then a bubble waits for the one before it (`BubblePace`).
    @ObservationIgnored var watched = false { didSet { if !watched { showAll() } } }
    @ObservationIgnored private var pace = BubblePace<EngineEvent>()
    @ObservationIgnored private var paceTask: Task<Void, Never>?
    /// The answer as far as it was heard: some of it may still wait.
    @ObservationIgnored private var ahead = ""

    /// What the engine says, shown when its turn comes. What follows a bubble that waits stays after it.
    func hears(_ event: EngineEvent) {
        let now = Self.uptime() * 1000
        switch event {
        case .replyBubble(let subject, let text, let first) where subject == sessionID:
            // The first thing heard of a turn that ran already stands at once.
            let begins = !first || heard || !pace.isEmpty
            ahead = first ? text : ahead + text
            if !watched || !begins { showAll(); apply(event); return }
            for (i, part) in Pace.parts(text, count: Self.bubbles).enumerated() {
                pace.come(.replyBubble(subject: subject, text: part, first: first && i == 0), letters: part.count, at: now)
            }
        case .message(let subject, let m) where subject == sessionID && kind == .bot:
            let begun = ahead.trimmingCharacters(in: .whitespacesAndNewlines)
            ahead = ""
            if !watched || m.role == .user || messages.contains(where: { $0.id == m.id }) { showAll(); apply(event); return }
            guard m.role == .bot, !m.text.isEmpty, heard || !pace.isEmpty, m.text.hasPrefix(begun) else { pace.come(event, letters: m.text.count, at: now); break }
            let rest = String(m.text.dropFirst(begun.count).drop { $0.isWhitespace })
            let parts = Pace.parts(rest, count: Self.bubbles)
            for (i, part) in parts.dropLast().enumerated() {
                pace.come(.replyBubble(subject: subject, text: part, first: begun.isEmpty && i == 0), letters: part.count, at: now)
            }
            pace.come(event, letters: rest.isEmpty ? 0 : parts.last?.count ?? 0, at: now)
        case .statusLine(let subject, _) where subject == sessionID, .turnStep(let subject, _) where subject == sessionID,
             .toolActivity(let subject, _, _) where subject == sessionID, .delivered(let subject, _, _) where subject == sessionID,
             .questionChanged(let subject) where subject == sessionID, .questionResolved(let subject, _, _) where subject == sessionID:
            if pace.isEmpty { apply(event); return }
            pace.come(event, letters: 0, at: now)
        default:
            if case .eventsMissed = event { showAll() }
            apply(event)
            return
        }
        lookAtPace()
    }
    private static func bubbles(_ text: String) -> Int { Markdown.pieces(Markdown.cachedBlocks(text)).count }

    private func lookAtPace() {
        paceTask?.cancel()
        while true {
            let (show, wait) = pace.next(Self.uptime() * 1000)
            if let show { apply(show); continue }
            guard let wait else { return }
            paceTask = Task { [weak self] in
                try? await Task.sleep(for: .milliseconds(wait))
                if !Task.isCancelled { self?.lookAtPace() }
            }
            return
        }
    }
    /// Shows at once what still waits: the person writes, reads further up, or leaves.
    func showAll() {
        paceTask?.cancel()
        for event in pace.all() { apply(event) }
    }

    public func apply(_ event: EngineEvent) {
        switch event {
        case .message(let subject, let m) where subject == sessionID:
            if rereading { heardWhileRereading.append(m) }
            if m.role == .thinking, let newer = m.thinking, let i = messages.firstIndex(where: { $0.id == m.id }) {
                // A reasoning block's row, heard again (its title changed, or it closed): updated where it is.
                messages[i].thinking = messages[i].thinking.map { $0.merged(with: newer) } ?? newer
            } else if let held = messages.first(where: { $0.id == m.id }) {
                // Another record at a place this conversation holds: the computer's log was set back there (what it held
                // was set aside for the computer running it). The page is read again; what is shown stays until then.
                if held.at != m.at || held.device != m.device { reread() }
            } else if let seq = EarlierShown.seq(ofMessage: m.id), EarlierShown.isShown(seq) {
                // A record the computer shows as set aside, which this conversation never read: its page is read again.
                reread()
            } else {
                hear(m)
            }
        case .eventsMissed:
            toolMarks.removeAll()
            reread()
        case .connection(.connected) where readAgain || errorText == Self.unreachable:
            // Back after a failed read: read now what was missed.
            readAgain = false
            if messages.isEmpty { Task { await self.load() } } else { reread() }
        case .delivered(let subject, let id, let mark) where subject == sessionID:
            if let i = messages.firstIndex(where: { $0.id == id }) { messages[i].delivery = mark }
            if rereading, let i = heardWhileRereading.firstIndex(where: { $0.id == id }) {
                heardWhileRereading[i].delivery = mark
            }
        case .toolActivity(let subject, let callId, let icon) where subject == sessionID && turnLine != nil:
            toolMarks.removeAll { $0.id == callId }
            if let icon { toolMarks.append((callId, icon)) }
        case .statusLine(let subject, let line) where subject == sessionID:
            if line == nil || turnLine == nil { toolMarks.removeAll() }
            turnLine = line
            if line == nil { think { $0.step(nil, at: $1) }; heard = false; comingEnded = true }
            else if !heard { heard = true; think { $0.step("Thinking", at: $1) } }
            // A turn starting or ending is when a tab opens or closes: every other status line leaves the tabs alone.
            if (line != nil) != turnRunning {
                turnRunning = line != nil
                Task { await self.refreshBrowser() }
            }
        case .turnStep(let subject, let text) where subject == sessionID:
            heard = true
            think { $0.step(text, at: $1) }
        case .replyBubble(let subject, let text, let first) where subject == sessionID:
            // Bubbles of a turn that ended without its answer (it runs again): the new turn's begin anew.
            if first, comingEnded { messages.removeAll(where: \.coming) }
            comingEnded = false
            if let i = messages.lastIndex(where: \.coming) {
                var m = messages[i]
                m.text = first ? text : m.text + text
                if !first { came(&m, after: messages[i]) }
                messages[i] = m
            } else if first {
                var m = ChatMessage(id: "\(subject)#coming\(comings)", role: .bot, text: text, at: Int64(Date().timeIntervalSince1970 * 1000))
                comings += 1
                m.coming = true
                // The first thing heard of a turn that ran already: it was there before this phone came, so it stands.
                if heard { came(&m, after: nil) }
                messages.append(m)
            }
        case .questionChanged(let subject) where subject == sessionID:
            Task { await self.refreshQuestion() }
        case .questionResolved(let subject, let callId, let state) where subject == sessionID:
            if let i = messages.firstIndex(where: { $0.question?.callId == callId }) { messages[i].question?.state = state }
        case .sessionChanged(let row) where row.id == sessionID:
            // The computer's own answer for this session: the Mac and the phone show the same values.
            level = row.level; computerName = row.computer
            if let m = row.model, m != offers?.model { offers?.model = m; if let o = offers, let c = o.models.first(where: { $0.id == m }) { offers?.efforts = c.efforts } }
        case .sessionRemoved(let id) where id == sessionID:
            markGone()
        case .botRemoved(let id):
            if case .bot(let b) = source, b.id == id { markGone() }
        default: break
        }
    }

    @ObservationIgnored private var comings = 0
    @ObservationIgnored private var comingEnded = false
    /// Something in the chat is about to change its height: the bubbles go along as they do for a message.
    func makesRoom() { movedAt = Self.uptime() }
    private static func uptime() -> Double { ProcessInfo.processInfo.systemUptime }

    /// What the conversation shows. A bot's chat leaves out what only the bot is told; a started agent is there as its session's card.
    private func shown(_ all: [ChatMessage]) -> [ChatMessage] {
        if kind == .bot { return ChatMessage.settled(all.filter { !$0.forBot }) }
        // A coding session keeps its errors and warnings as lines.
        return AgentReport.named(all.map { m in guard m.error || m.warning != nil else { return m }; var line = m; line.error = false; line.warning = nil; return line })
    }

    /// A message that comes while the person is here: where its first bubbles stand already, it takes their place.
    private func hear(_ message: ChatMessage) {
        var m = message
        if kind == .bot, m.role == .user, m.device == nil, sending > 0 { m.sent = true; sending -= 1 }
        let i = m.role == .bot && !m.text.isEmpty ? messages.lastIndex(where: \.coming) : nil
        if kind == .bot {
            if m.role == .bot { came(&m, after: i.map { messages[$0] }) } else { m.cameAt = Self.uptime(); movedAt = Self.uptime() }
        }
        if let i { m.row = messages[i].rowID; messages[i] = m } else { messages.append(m) }
        messages = shown(messages)
        // The answer never waits for the bubble's words.
        if m.role == .bot, isRunning { think { $0.step(nil, at: $1) } }
    }

    /// The bubbles a message of the bot's gains now: the first of them is the thinking bubble, when there is one.
    private func came(_ m: inout ChatMessage, after before: ChatMessage?) {
        m.stood = before.map { Markdown.pieces(Markdown.cachedBlocks($0.text)).count } ?? 0
        // The answer is complete and says nothing new: what stands stays as it is.
        if let before, before.text.trimmingCharacters(in: .whitespacesAndNewlines) == m.text.trimmingCharacters(in: .whitespacesAndNewlines) {
            m.cameAt = before.cameAt; m.became = before.became; m.stood = before.stood
            return
        }
        m.became = stepLine
        m.cameAt = Self.uptime()
        think { $0.said(at: $1) }
    }

    /// Changes the thinking bubble's words, now or when they are due.
    private func think(_ change: (inout ThinkingLine, Double) -> Double?) {
        guard kind == .bot else { return }
        heardAny = true
        thinkingTask?.cancel()
        var line = thinking
        let next = change(&line, Self.uptime() * 1000)
        if (line.shown == nil) != (thinking.shown == nil) { movedAt = Self.uptime() }
        if line != thinking { thinking = line }
        guard let next else { return }
        thinkingTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(next + 1))
            if !Task.isCancelled { self?.think { $0.look($1) } }
        }
    }

    /// The bubbles of an answer being written are in no page: they stay after it, until the page holds the answer they begin.
    private func withComing(_ page: [ChatMessage]) -> [ChatMessage] {
        guard let coming = messages.last(where: \.coming) else { return page }
        guard let i = page.lastIndex(where: { $0.role == .bot && $0.text.hasPrefix(coming.text.trimmingCharacters(in: .whitespacesAndNewlines)) && $0.at >= coming.at - 600_000 }),
              page[(i + 1)...].allSatisfy({ $0.role != .user }) else { return page + [coming] }
        var out = page
        out[i].row = coming.rowID
        return out
    }

    // MARK: Reading the page again

    @ObservationIgnored private var rereading = false
    @ObservationIgnored private var rereadAgain = false
    @ObservationIgnored private var heardWhileRereading: [ChatMessage] = []
    /// The re-read on its way, if any (tests wait for it).
    @ObservationIgnored public private(set) var rereadTask: Task<Void, Never>?

    /// Reads the newest page again and puts it in place of what is shown, whole. Until it arrives (or when it fails) what is
    /// shown stays: the conversation is never blank. A message heard while it was on its way and not in it is kept after it.
    /// Asked again meanwhile: one more read after it.
    public func reread() {
        guard !gone else { return }
        showAll()
        if rereading { rereadAgain = true; return }
        rereading = true
        rereadTask = Task { [weak self] in await self?.rereadPages() }
    }

    /// A page read just now, and after it what was heard while it was on its way.
    private func withHeard(_ page: [ChatMessage]) -> [ChatMessage] {
        var fresh = page
        for m in heardWhileRereading where !fresh.contains(where: { $0.id == m.id }) {
            if let seq = EarlierShown.seq(ofMessage: m.id), EarlierShown.isShown(seq) { continue }
            fresh.append(m)
        }
        return fresh
    }

    private func rereadPages() async {
        repeat {
            rereadAgain = false
            heardWhileRereading = []
            do {
                let page: MessagePage
                switch source {
                case .bot(let b): page = try await client.conversation(bot: b.id, before: nil, limit: 60)
                case .session(let s): page = try await client.history(session: s.id, before: nil, limit: 60)
                }
                sessionID = page.session
                messages = shown(withComing(withHeard(page.messages)))
                hasEarlier = page.hasMore
            } catch {
                // Kept as it is; the next sign reads it again.
            }
        } while rereadAgain
        heardWhileRereading = []
        rereading = false
    }

    private func markGone() {
        gone = true
        question = nil
        turnLine = nil
        toolMarks.removeAll()
        errorText = kind == .bot ? "This bot was deleted on your environment." : "This conversation was deleted on your environment."
    }

    /// Sends the draft. The field clears only when the send was accepted: a refused prompt stays in it (and so does a picture).
    @discardableResult
    public func send() async -> Bool {
        let body = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !body.isEmpty, !gone else { return false }
        showAll()
        // What is written while a bot's question waits is its answer. Pictures, files and a quote can't go in one: they are a message.
        if kind == .bot, let asked = question, staged.isEmpty, stagedFiles.isEmpty, reply == nil, openThread == nil {
            let taken = draft
            // These words leave the field like any others.
            sending += 1
            guard await answerQuestion(QuestionRun.answers(to: asked, words: body), to: asked) else { sending = max(0, sending - 1); return false }
            if draft == taken { draft = "" } else if draft.hasPrefix(taken) { draft.removeFirst(taken.count) }
            return true
        }
        let sent = draft
        let quoted = reply
        let text = quoted?.attaching(to: body) ?? body
        let id = failedSend?.text == text ? failedSend!.id : makeID()
        let inThread = openThread != nil
        if inThread, let to = answering ?? thread.messages.last?.id { replies[id] = to }
        sending += 1
        do {
            try await client.send(session: sessionID, text: text, clientMessageId: id, images: staged.map(\.path), files: stagedFiles.map(\.path))
            if reply == quoted { reply = nil }
            answering = nil
            #if DEBUG
            // The sample's bots answer in a thread.
            if inThread, let sample = client as? FakeEngineClient { Task { [sessionID] in await sample.answerInThread(session: sessionID, to: id) } }
            #endif
            if draft.trimmingCharacters(in: .whitespacesAndNewlines) == body { draft = "" }
            // The keyboard stays up, so the next message may already have been begun behind this one: only its words are left.
            else if draft.hasPrefix(sent) { draft.removeFirst(sent.count) }
            (staged.map(\.path) + stagedFiles.map(\.path)).forEach(dropCopy)
            staged = []; stagedFiles = []
            errorText = nil
            failedSend = nil
            return true
        } catch {
            // The words stay in the composer so nothing is lost.
            sending = max(0, sending - 1)
            failedSend = (text, id)
            errorText = "Your message wasn't sent. It is still here."
            return false
        }
    }

    // MARK: Browser

    /// The tab this conversation drives on the computer, if the computer offers watching and there is one (a held tab
    /// is still watchable). Nothing to show, and no button, when it doesn't.
    public func refreshBrowser() async {
        guard !gone, let tabs = try? await client.watchableTabs() else { browserTab = nil; return }
        let mine = tabs.first { t in
            switch (source, t.owner) {
            case (.bot(let b), .bot(let id)): return id == b.id
            case (.session(let s), .session(let id)): return id == s.id
            default: return false
            }
        }
        if mine != browserTab { browserTab = mine }
    }

    /// The watching of the conversation's tab, for the Browser screen.
    public func watchModel() -> TabWatchModel? { browserTab.map { TabWatchModel(tab: $0, client: client) } }

    /// Sends a press in a reply's interface (a button's label, a form's lines) as the person's next message. The draft,
    /// the staged pictures and files and a failed send's words stay as they are; the person's bubble comes back from
    /// the engine like any message. A press that didn't go says so, and the control can be pressed again.
    /// The coding sessions of this environment as they are now: what a bot's block says of the ones it points to. Kept current while
    /// the conversation on the screen points to one (`KeepsSessions`).
    @ObservationIgnored private(set) lazy var linkedSessions: SessionsListModel? = kind == .bot ? SessionsListModel(client: client) : nil

    @discardableResult
    /// Resolve only a coding session returned by this paired environment.
    func linkedConversation(_ id: String) async -> ConversationModel? {
        guard kind == .bot, let rows = try? await client.sessions(),
              let row = rows.first(where: { $0.id == id && $0.kind == "coding" }), !Task.isCancelled else { return nil }
        return ConversationModel(source: .session(row), client: client, hostID: hostID, draftStore: draftStore)
    }

    public func sendPress(_ text: String) async -> Bool {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty, !gone, !pressInFlight else { return false }
        pressInFlight = true
        defer { pressInFlight = false }
        do {
            try await client.send(session: sessionID, text: words, clientMessageId: makeID(), images: [], files: [])
            if errorText == Self.pressNotSent { errorText = nil }
            return true
        } catch {
            errorText = Self.pressNotSent
            return false
        }
    }

    // MARK: Composer

    /// What the last approval-level change said: it applies when the running turn ends, or why it could not be made. Cleared by the next.
    public private(set) var permissionNote: String?

    /// The phone sets the session's approval level (`session.setLevel`). The computer's row comes back as `sessionChanged`; until it does
    /// the level is shown as chosen. An older engine says so plainly and nothing changes. `automatic` is confirmed by the sheet first
    /// (`confirmed`): without the confirmation it is not sent at all, and with it the call carries `confirmed: true`; no other level does.
    func setPermission(_ chosen: PermissionLevel, confirmed: Bool = false) async {
        permissionNote = nil
        if chosen.needsConfirmation && !confirmed { return }
        do {
            let result = try await client.setSessionLevel(session: sessionID, level: chosen.level, confirmed: chosen.needsConfirmation && confirmed)
            level = chosen.level
            if result.appliesWhenTurnEnds { permissionNote = "Applies when this turn ends." }
        } catch let e as LevelNotOffered {
            permissionNote = e.errorDescription
        } catch {
            permissionNote = "That didn't work."
        }
    }

    private func noteChange(_ duringTurn: Bool) { changeNote = duringTurn ? "Takes effect from the next message." : nil }

    public func loadComposer() async {
        offers = try? await client.composerOffers(session: sessionID, kind: kind)
        question = try? await client.pendingQuestion(session: sessionID)
    }
    public func setEffort(_ effort: String) async {
        let running = isRunning
        do { try await client.setModel(session: sessionID, model: nil, effort: effort); offers?.effort = effort; noteChange(running) }
        catch { errorText = "That didn't work." }
    }
    public func setMode(_ mode: ComposerMode) async {
        guard !mode.selected, offers?.modes.contains(mode) == true else { return }
        do {
            try await client.setMode(session: sessionID, option: mode.option, mode: mode.id)
            offers = try await client.composerOffers(session: sessionID, kind: kind)
        } catch { errorText = "Couldn't change the mode." }
    }
    public func setModel(_ choice: ModelChoice) async {
        let running = isRunning
        do {
            let effort = choice.efforts.contains(offers?.effort ?? "") ? offers?.effort : choice.efforts.first
            try await client.setModel(session: sessionID, model: choice.id, effort: effort)
            offers?.model = choice.id; offers?.efforts = choice.efforts; offers?.effort = effort
            noteChange(running)
        } catch { errorText = "That didn't work." }
    }
    public func run(_ command: PluginCommand) async {
        do { try await client.runCommand(session: sessionID, command: command.id) } catch { errorText = "That didn't work." }
    }
    /// A picture from the camera or the library, readied as the desktop readies one (`PicturePrep`) and staged.
    @discardableResult
    public func stagePicture(_ data: Data) async -> StagedImage? {
        do {
            let p = try PicturePrep.prepare(data)
            return await stage(p.data, thumbnail: p.thumbnail)
        } catch PicturePrep.Refusal.tooLarge {
            errorText = "That picture is too large to send."
        } catch {
            errorText = "That picture couldn't be added."
        }
        return nil
    }
    @discardableResult
    public func stage(_ data: Data, thumbnail: Data) async -> StagedImage? {
        do {
            let image = StagedImage(path: try await client.stageImage(session: sessionID, data: data), thumbnail: thumbnail)
            keepCopy(data, named: "Picture.jpg", of: image.path)
            staged.append(image)
            return image
        }
        catch { errorText = "That picture couldn't be added."; return nil }
    }
    /// A picked file: refused with a plain line when it is over the limit, before any of it is read or sent.
    public func stageFile(name: String, size: Int64, data: @autoclosure () -> Data?) async {
        if let limit = offers?.fileLimit, size > limit {
            errorText = "That file is too big. The limit is \(ByteCountFormatter.string(fromByteCount: limit, countStyle: .file))."
            return
        }
        let most = offers?.maxFiles ?? StagingLimits.maxFilesPerMessage
        if stagedFiles.count >= most { errorText = "A message can carry \(most) files."; return }
        guard let d = data() else { errorText = "That file couldn't be read."; return }
        if let limit = offers?.fileLimit, Int64(d.count) > limit {
            errorText = "That file is too big. The limit is \(ByteCountFormatter.string(fromByteCount: limit, countStyle: .file))."
            return
        }
        do {
            let file = try await client.stageFile(session: sessionID, name: name, data: d)
            keepCopy(d, named: name, of: file.path)
            stagedFiles.append(file); errorText = nil
        }
        catch let e as FileTooLarge { errorText = "That file is too big. The limit is \(ByteCountFormatter.string(fromByteCount: e.limit, countStyle: .file))." }
        catch let e as TooManyFiles { errorText = "A message can carry \(e.limit) files." }
        catch { errorText = "That file couldn't be added." }
    }
    public func unstageFile(_ file: StagedFile) { dropCopy(file.path); stagedFiles.removeAll { $0 == file } }
    public func unstage(_ image: StagedImage) { dropCopy(image.path); staged.removeAll { $0 == image } }
    /// Answers `asked`, the question the person saw. Refused when another question has taken its place (a press during the
    /// switch answers nothing): an answer only ever goes to the question it was chosen for.
    public func answerQuestion(_ answers: [String: String], to asked: AskQuestion) async -> Bool {
        guard let q = question, q.callId == asked.callId else { return replaced() }
        do { try await client.answerQuestion(session: sessionID, question: q, answers: answers); if question?.callId == q.callId { question = nil }; return true }
        catch { await failedOn(q); return false }
    }
    /// Skips `asked`, the question the person saw: the bot is told it was skipped, and the composer is back. Refused, like
    /// an answer, when another question has taken its place.
    @discardableResult
    public func skipQuestion(_ asked: AskQuestion) async -> Bool {
        guard let q = question, q.callId == asked.callId else { return replaced() }
        do { try await client.skipQuestion(session: sessionID, question: q); if question?.callId == q.callId { question = nil }; return true }
        catch { await failedOn(q); return false }
    }
    private func replaced() -> Bool {
        errorText = question == nil ? "That question was answered or skipped on another device."
                                    : "Another question took its place: nothing was sent. Read it, then answer."
        return false
    }
    /// An answer or skip that didn't go: if the question was closed elsewhere meanwhile, say so rather than "still waiting".
    private func failedOn(_ q: AskQuestion) async {
        await refreshQuestion()
        errorText = question?.callId == q.callId ? "That didn't work. The question is still waiting."
                                                 : "That question was answered or skipped on another device."
    }
    /// Re-reads the open question (asked, or closed here or elsewhere). A read that fails keeps what is shown.
    public func refreshQuestion() async {
        do { question = try await client.pendingQuestion(session: sessionID) } catch {}
    }

    /// Sends the message that failed again.
    public func retry() async { await send() }

    public func stop() async {
        isInterrupting = true
        defer { isInterrupting = false }
        do { try await client.stop(session: sessionID) } catch { errorText = "That didn't work." }
    }
}
