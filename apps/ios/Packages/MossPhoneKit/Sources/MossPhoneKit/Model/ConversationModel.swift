import Foundation
import Observation

/// One conversation: a bot's single one, or a coding session's, with its steps.
@MainActor @Observable
public final class ConversationModel {
    public enum Source: Hashable, Sendable {
        case bot(Bot)
        case session(SessionRow)
    }

    public let source: Source
    /// What the conversation shows: a message that waits stands over the box, not in it.
    public var messages: [ChatMessage] {
        let above = Set((box?.waiting ?? []).map { "\(sessionID)#\($0.seq)" })
        let rows = projected ?? held
        return above.isEmpty ? rows : rows.filter { !above.contains($0.id) }
    }
    /// What is held of a coding session as it is drawn: its quiet lines first, which go by every step, then its steps.
    private var projected: [ChatMessage]?
    private var drawnRows: [ChatMessage] { workRows(QuietLines.fold(held, coding: ownSession), style: transcriptStyle, agentCall: agentCall) }
    var agentCall: String? {
        didSet { if agentCall != oldValue { projected = drawnRows } }
    }
    var transcriptStyle = "standard" {
        didSet { if transcriptStyle != oldValue { projected = drawnRows } }
    }
    var workPanel: String?
    func noAnswerToCopy() { errorText = "No answer to copy." }
    var settingsRevision = 0
    /// The bot's record was told again: its character may be another, or gone.
    var characterRevision = 0
    var offersWork = false
    var offersTerminal = false
    var offersStartOver = false
    var offersRewind = false
    var offersPlugins = false
    func startOver(_ row: SessionRow) async {
        guard let backend = row.backend, let root = row.root, row.id == sessionID, !row.chat else { return }
        do {
            let request = StartRequest(backend: backend, computer: row.computer, root: root, model: offers?.model ?? row.model, effort: offers?.effort)
            let newID = try await client.startSession(request)
            opens = .version(newID, at: nil, unsent: nil)
        } catch let made as StartedElsewhere { errorText = made.words }
        catch is MayHaveReached { errorText = "Check your session list before trying again. The environment didn’t answer." }
        catch { errorText = (error as? EnvironmentRefused)?.words ?? "Couldn’t start a session in this folder." }
    }
    /// What its rows are handed to call, made once: what is handed down to every row and is another each time the screen is gone through has all that a row is
    /// made of looked through again.
    struct Doors {
        let gif: @MainActor (ChatReplyFile, ChatMessage) async -> URL?
        let page: (String) -> Void
    }
    @ObservationIgnored private(set) lazy var doors = Doors(gif: { [weak self] file, message in await self?.fetchReplyFile(file, in: message) },
        page: { [weak self] from in Task { @MainActor in await self?.sendPress(from.isEmpty ? "Show me that page again." : "Show me the page from \(from) again.") } })
    private var held: [ChatMessage] = [] {
        didSet { branchPlaces = nil; if kind != .bot { projected = drawnRows } }
    }
    /// From where a new session can go on, as long as nothing of what it hangs on changed.
    @ObservationIgnored private var branchPlaces: (session: String, running: Bool, from: BranchesFrom, ids: Set<String>)?
    /// What can be done with a message and hangs on the whole conversation, for its row: another only for the rows it changed for. Asked by each row
    /// itself, every row was gone through again for each message and each page that came.
    @MainActor @Observable final class RowMark {
        fileprivate(set) var branches = false
        fileprivate(set) var writesAnew = false
    }
    struct RowMarks: Equatable { var branches: Set<String> = [], writesAnew: Set<String> = [] }
    @ObservationIgnored private var rowMarks: [String: RowMark] = [:]
    @ObservationIgnored private var marked = RowMarks()
    /// As it is now; the screen asks for it once (`marks`).
    var rowMarksNow: RowMarks {
        switch kind {
        case .bot: RowMarks()
        default: RowMarks(branches: branchingPlaces, writesAnew: anewPlaces)
        }
    }
    func marks(_ now: RowMarks) {
        let was = marked
        marked = now
        for id in was.branches.symmetricDifference(now.branches) { rowMarks[id]?.branches = now.branches.contains(id) }
        for id in was.writesAnew.symmetricDifference(now.writesAnew) { rowMarks[id]?.writesAnew = now.writesAnew.contains(id) }
    }
    func mark(of id: String) -> RowMark {
        if let known = rowMarks[id] { return known }
        let new = RowMark()
        (new.branches, new.writesAnew) = (marked.branches.contains(id), marked.writesAnew.contains(id))
        rowMarks[id] = new
        return new
    }
    /// The newest message but for background tasks that ended after it: what a turn that failed can be tried again from.
    var newest: ChatMessage? { messages.last { !$0.isTasks } }
    /// The provider is asked again for the running turn; never read from a page.
    private(set) var retry: TurnRetry?
    @ObservationIgnored private var retryEnds: Task<Void, Never>?
    /// Tests don't wait as long.
    @ObservationIgnored var retryAnswers = TurnRetry.answers
    private func retries(_ now: TurnRetry?) {
        retryEnds?.cancel()
        if retry != now { retry = now }
        guard let now else { return }
        let holds = now.holds(retryAnswers)
        retryEnds = Task { [weak self] in
            await OwnQueue.link.pause(for: .milliseconds(holds))
            if !Task.isCancelled { self?.retries(nil) }
        }
    }
    /// When the running turn began, by the environment's clock; `nil`: that isn't among what is held.
    var turnBegan: Int64? { held.last { $0.quiet == .began }.flatMap { $0.at > 0 ? $0.at : nil } }
    /// A coding session of the person's, none that a bot or another agent began.
    private var ownSession: Bool { if case .session(let row) = source { return row.kind == "coding" }; return false }
    /// Counts the person's own messages as they are sent, one that waits over the box too: the conversation goes to its end for each, wherever
    /// they were reading.
    public private(set) var sentRevision = 0
    /// The same identity is used for drawing, VoiceOver and the real-engine receipt check.
    public var seenMessageID: String? {
        guard kind == .bot, let newest = held.last(where: { $0.role == .user && !$0.takenBack }),
              newest.delivery == .taken else { return nil }
        return newest.id
    }

    /// The turn's own line ("Alpha is thinking"), as the computer says it.
    public private(set) var turnLine: String?
    private(set) var turnClock: Int64?
    /// What the bot is doing, as the engine says it, until the turn ends: the words of its thinking bubble, and when they change.
    private var thinking = ThinkingLine()
    /// A step of this turn was heard: whatever comes now comes while the person is here.
    @ObservationIgnored private var heard = false
    @ObservationIgnored private var thinkingTask: Task<Void, Never>?
    /// The words of the bot's thinking bubble now; `nil`: there is none (it answered, or its last message only just came). A coding
    /// session has none.
    public var stepLine: String? { kind != .bot ? nil : heardAny ? thinking.shown : phoneText("Thinking") }
    /// Nothing of a turn was heard yet since the conversation opened: a bot at work says "Thinking".
    private var heardAny = false
    /// When something last moved here (seconds, the system's uptime): the bubbles make room for it.
    @ObservationIgnored private(set) var movedAt = -1.0
    /// The person's messages on their way from this phone.
    @ObservationIgnored private var sending = 0
    /// What is new to the person in this coding session; a bot's conversation has none, nor has an archived session.
    @ObservationIgnored private(set) lazy var fresh: SessionFresh? = {
        guard case .session(let row) = source, row.archived != true else { return nil }
        let client = self.client
        return SessionFresh(seen: row.seen) { try await client.markSeen(session: row.id, upTo: $0) }
    }()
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
    /// Where what is shown begins in the log, and up to where nothing of it is missing; `nil` where the client doesn't say.
    @ObservationIgnored private var low: Int64?
    @ObservationIgnored private var whole: Int64?
    /// Something may be missing after `whole`: it stands still until a page was read.
    @ObservationIgnored private var behind = false
    /// The log was set back at this place, or before it: what is shown from there on is read again.
    @ObservationIgnored private var setBack: Int64?
    public private(set) var errorText: String?
    /// A message that did not go: its words stay in the composer, and Retry sends it again under the same id (never twice).
    public var failedSend: (text: String, id: String, waits: Bool)? { failed.map { ($0.message.text, $0.id, $0.waits) } }
    // Two picture-only messages have the same words. A replacement attachment or another reply is a new message.
    private struct Submission: Equatable {
        let session, text: String
        let images, files: [String]
        let replyTo: String?
        let on: HeldBubble?
    }
    private var failed: (message: Submission, id: String, waits: Bool)?
    var reply: MessageQuote?
    /// The message the next one answers (its `id`), in a bot's conversation.
    public var answering: String? { didSet { answeringOn = nil } }
    /// And the bubble of it that was held.
    private(set) var answeringOn: HeldBubble?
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
    /// Those of `staged` that were picked in the keyboard's place (`PhotoPicks`).
    let photos = PhotoPicks()
    /// The environment keeps reactions to this message and what answers it. Without that neither is offered: a reply is a message with the words it answers.
    func keepsReplies(to id: String) -> Bool { client.keepsReplies && held.last { $0.id == id }?.message != nil }
    /// The thread that is open, by its first message, and what of it isn't loaded here (the message that is being answered: `answering`; none: the thread's last).
    private(set) var openThread: String?
    /// The tapped line belongs to the reply, which can be several messages after the thread's root.
    private var openedFromLine: String?
    var restoreReplyLine: String?
    private var elsewhere: [ChatMessage] = []
    /// Opens the thread a message is in; `answer`: to write a reply to that message, or to the one bubble `on` of it.
    func open(threadOf id: String, answer: Bool = false, lifted: CGFloat = 0, on: HeldBubble? = nil) {
        openedFromLine = answer ? nil : id
        restoreReplyLine = nil
        threadCloses = false
        flight.lifted = (id, lifted)
        let root = RowBlocks.root(of: id, in: RowBlocks.read(messages).ups)
        openThread = root; elsewhere = []
        answering = answer ? id : nil
        answeringOn = answer ? on : nil
        Task { if let all = await wholeThread(of: id), openThread == root { elsewhere = all } }
    }
    /// Asks it to close: its messages go back to their places first (`ThreadOver`), then it is gone.
    func closeThread() { if openThread != nil { threadCloses = true }; answering = nil }
    func threadGone() {
        openThread = nil; elsewhere = []; threadCloses = false; answering = nil; flight.inThread = []; flight.linesAway = []
        restoreReplyLine = openedFromLine
        openedFromLine = nil
    }
    private(set) var threadCloses = false
    /// Where the chat's messages stand, and which of them are in the thread now.
    let flight = ThreadFlight()
    /// The newest message, where it is the bot's and stands beside the open thread. Another one than when the thread was opened: the chat goes on. (A
    /// thread about an older message has one beside it from the start.)
    var saidBeside: String? {
        guard let openThread, let last = messages.last, last.role != .user else { return nil }
        return RowBlocks.root(of: last.id, in: RowBlocks.read(messages).ups) != openThread ? last.id : nil
    }
    /// The open thread's messages, in order, and what was picked in its questions.
    var thread: (messages: [ChatMessage], given: [String: [QuestionAnswer]]) {
        guard let openThread else { return ([], [:]) }
        let read = RowBlocks.read(messages), here = read.messages.filter { RowBlocks.root(of: $0.id, in: read.ups) == openThread }, known = Set(here.map(\.id))
        let more = elsewhere.filter { !known.contains($0.id) }
        return (more.isEmpty ? here : PhotoRows.joined((more + here).sorted { $0.at < $1.at }), read.given)
    }
    /// Which bubbles of the thread's messages are answered in it: the one that is being answered alone, else each one a reply names.
    var answered: [String: Set<String>] {
        let messages = thread.messages
        var all: [(to: String, piece: String)] = [], out: [String: Set<String>] = [:]
        if let answering, let answeringOn { all = [(answering, answeringOn.piece)] } else {
            for m in messages where !m.takenBack { if let to = m.replyTo, let on = m.repliedOn { all.append((to, on.piece)) } }
        }
        for (to, piece) in all {
            // The files sent with it stand beside it, as a row of their own.
            let named = messages.first { $0.id == to }?.message
            for m in messages where m.id == to || named != nil && m.message == named { out[m.id, default: []].insert(piece) }
        }
        return out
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
    /// The other environment that tab is on.
    @ObservationIgnored private var browserOn: String?
    /// The first page has been read (or failed to be): the conversation is drawn only then, so it opens where it should.
    private static let unreachable = "Can't reach your environment."
    var initialLoadFailed: Bool { held.isEmpty && errorText == Self.unreachable }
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
    /// The connectors' pages open in this conversation (`ConnectorPageView`).
    @ObservationIgnored private(set) lazy var pages = ConnectorPages(client: client, session: sessionID)
    @ObservationIgnored private(set) var sessionID: String
    @ObservationIgnored private let draftSessionID: String
    @ObservationIgnored private let hostID: String
    @ObservationIgnored let draftStore: HostDraftStore?
    /// What is picked and written on the question that waits here: with the drafts, else for as long as this conversation is held.
    @ObservationIgnored private let works: HostDraftStore
    @ObservationIgnored private var listener: Task<Void, Never>?
    @ObservationIgnored private let makeID: () -> String
    @ObservationIgnored private let autoSend: String?
    /// Whether the status line last said a turn was running (the tabs are looked at again only when this changes).
    @ObservationIgnored private var turnRunning = false
    /// A read failed while the link was down: the conversation is read again when it is back.
    @ObservationIgnored private var readAgain = false

    /// What the library says of the files in this conversation.
    @ObservationIgnored public let keptFiles: KeptFiles
    /// The bot's character for the top of its chat.
    func character(of bot: Bot) -> BotFigureModel { BotFigureModel(bot: bot, client: client) }

    /// The computer it uses now (`AroundScreen`).
    @ObservationIgnored let computer: ComputerInUse
    public init(source: Source, client: EngineClient, makeID: @escaping () -> String = { UUID().uuidString }, autoSend: String? = nil, hostID: String = "default", draftStore: HostDraftStore? = nil) {
        self.autoSend = autoSend
        self.source = source; self.client = client; self.makeID = makeID
        keptFiles = KeptFiles(client: client)
        let worker: ScreenWorker = switch source { case .bot(let b): .bot(b.id); case .session(let s): .session(s.id) }
        computer = ComputerInUse(worker: worker, client: client)
        self.hostID = hostID; self.draftStore = draftStore; works = draftStore ?? HostDraftStore()
        switch source {
        case .bot(let b): sessionID = b.mainSession
        case .session(let s): sessionID = s.id; level = s.level; computerName = s.computer
        }
        self.draftSessionID = sessionID
        if let saved = draftStore?.draft(host: hostID, session: draftSessionID), !saved.isEmpty {
            self.draft = saved
        }
        if kind == .bot { computer.changes = { [weak self] in self?.makesRoom() } }
    }

    public var title: String {
        switch source {
        case .bot(let b): return b.name
        case .session(let s): return s.title ?? (s.chat ? s.untitled : "Session")
        }
    }
    public var isRunning: Bool { turnLine != nil }
    /// A press in a reply's interface is on its way.
    public private(set) var pressInFlight = false
    /// Whether a press in a reply's interface may send now: as the composer could (not gone, no turn running, no
    /// question in the composer's place) and no other press on its way.
    public var canPress: Bool { !gone && !isRunning && question == nil && !pressInFlight }
    public private(set) var shortenedAfter: String?
    public func shortenChat(after id: String) async {
        guard canPress, shortenedAfter != id, let last = newest, last.id == id, last.shortenChat else { return }
        pressInFlight = true
        defer { pressInFlight = false }
        do {
            try await client.act(session: sessionID, .compact)
            shortenedAfter = id
            errorText = nil
            refreshBox()
        } catch {
            errorText = phoneText("MOSS couldn't shorten this chat. Send a shorter message or use a new chat.")
        }
    }
    /// What a press that didn't go says under the conversation.
    public static let pressNotSent = "Your choice wasn't sent."
    /// Words, or a picture or a file without any; nothing goes while a file from another app is on its way into the box. A message written anew has none of those, and a quote alone is no answer.
    public var canSend: Bool { !submitting && uploading.isEmpty && coming.isEmpty && hasSomething }
    private var hasSomething: Bool { hasWords || (anew == nil && reply == nil && (!staged.isEmpty || !stagedFiles.isEmpty)) }
    /// Nothing but photos on their way holds the message back: a press on Send counts, and it goes once they are in the box (`PhotoPicks`).
    var waitsForPhotos: Bool { !submitting && !uploading.isEmpty && coming.isEmpty && anew == nil && (hasSomething || reply == nil) && uploading.allSatisfy(photos.brings) }
    // The box stays editable while the environment answers. The echo counted by 'sending' can come before or after that answer.
    private var submitting = false
    private var hasWords: Bool { !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    public var placeholder: String {
        switch source {
        case .bot(let b): return "Message \(b.name)"
        case .session(let s): return s.chat ? "Reply" : "Message"
        }
    }

    public func load() async {
        // What is heard while the page is on its way and isn't in it stays after it, as in a page read again.
        let first = !rereading
        if first { rereading = true; rereadAgain = false; heardWhileRereading = [] }
        do {
            defer { if first { heardWhileRereading = []; rereading = false; if rereadAgain { reread() } } }
            let back = whole
            join(try await readPage(back: back), back: back, coming: false)
        } catch {
            // What it already shows stays, with no error under it: it is read again when the link is back.
            behind = true
            readAgain = true
            if held.isEmpty, failed == nil { errorText = Self.unreachable }
            loaded = true
            return
        }
        if case .bot(let b) = source { try? await client.markRead(bot: b.id) }
        loaded = true
        await fill()
    }

    /// A coding session that has worked long shows its newest reasoning first; the messages before it come in above, as far as 300 calls back.
    /// (A bot's page holds a message, or the conversation has none.)
    private func fill() async {
        for _ in 0..<2 where kind != .bot && hasEarlier && !held.contains(where: { [.user, .agent].contains($0.role) }) { await loadEarlier() }
    }

    /// Fetches a file of a message, to open it: one a reply listed (by the message's own `seq` and the entry's `n`), or one the person attached
    /// (by its id in the library); the computer checks it again. One the library keeps is got once.
    public func fetchReplyFile(_ file: ChatReplyFile, in message: ChatMessage) async -> URL? {
        await Self.fetch(file, in: message, session: sessionID, kept: keptFiles)
    }
    static func fetch(_ file: ChatReplyFile, in message: ChatMessage, session: String, kept: KeptFiles) async -> URL? {
        guard let seq = (file.of ?? message.id).split(separator: "#").last.flatMap(String.init).flatMap(Int64.init) else { return nil }
        let at: FileAt
        if file.state == "attached" {
            guard let id = file.file else { return nil }
            at = .attached(session: session, seq: seq, file: id)
        } else { at = .reply(session: session, seq: seq, n: file.n) }
        return await kept.fetch(KeptFiles.key(file, message), kept: file.file != nil, name: file.name, at: at)
    }

    @ObservationIgnored private var readingEarlier = false
    /// `arriving` is said right before the page goes in above what is shown: the screen keeps the reader where they are. `arrived` right after, before anything
    /// of it is drawn.
    public func loadEarlier(arriving: () -> Void = {}, arrived: () -> Void = {}) async {
        guard hasEarlier, !readingEarlier else { return }
        readingEarlier = true
        defer { readingEarlier = false }
        do {
            while hasEarlier {
                let from = low
                // (With nothing shown the place alone says where to go on.)
                let time = held.first?.at ?? .max
                let page = try await readPage(before: time, from: from, back: nil)
                // Read again meanwhile, it begins elsewhere now.
                if low != from { continue }
                if errorText == Self.unreachable { errorText = nil }
                arriving()
                // (The page may begin again above a page an intent read meanwhile: nothing is shown twice.)
                let known = Set(held.map(\.id)), earlier = shown(page.messages.filter { !known.contains($0.id) })
                held = shown(earlier + held)
                arrived()
                hasEarlier = page.hasMore
                if let begins = page.low { low = begins }
                if earlier.contains(where: { !$0.isSign }) || low == from { break }
            }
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
        Task { await computer.list() }
        await load()
        await loadComposer()
        await refreshBrowser()
        if let t = autoSend { draft = t; await send() }
    }

    public func start() {
        if ownerDriven { Task { await self.prepare() }; return }
        guard listener == nil else { return }
        listener = Task(executorPreference: OwnQueue.link) { @MainActor [weak self] in
            guard let self else { return }
            let stream = await client.events()
            Task { await self.computer.list() }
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
        case .replyBubble(let subject, let text, let first, let answers) where subject == sessionID:
            // The first thing heard of a turn that ran already stands at once.
            let begins = !first || heard || !pace.isEmpty
            ahead = first ? text : ahead + text
            if !watched || !begins { showAll(); apply(event); return }
            for (i, part) in Pace.parts(text, count: Self.bubbles).enumerated() {
                pace.come(.replyBubble(subject: subject, text: part, first: first && i == 0, answers: answers), letters: part.count, at: now)
            }
        case .message(let subject, let m) where subject == sessionID && kind == .bot:
            let begun = ahead.trimmingCharacters(in: .whitespacesAndNewlines)
            ahead = ""
            if !watched || m.role == .user || held.contains(where: { $0.id == m.id }) { showAll(); apply(event); return }
            guard m.role == .bot, !m.text.isEmpty, heard || !pace.isEmpty, m.text.hasPrefix(begun) else { pace.come(event, letters: m.text.count, at: now); break }
            let rest = String(m.text.dropFirst(begun.count).drop { $0.isWhitespace })
            let parts = Pace.parts(rest, count: Self.bubbles)
            for (i, part) in parts.dropLast().enumerated() {
                pace.come(.replyBubble(subject: subject, text: part, first: begun.isEmpty && i == 0, answers: m.replyTo.map { ReplyLink(id: $0, thread: m.thread ?? $0, said: m.replied) }), letters: part.count, at: now)
            }
            pace.come(event, letters: rest.isEmpty ? 0 : parts.last?.count ?? 0, at: now)
        case .statusLine(let subject, _) where subject == sessionID, .turnStep(let subject, _, _) where subject == sessionID,
             .toolActivity(let subject, _, _) where subject == sessionID, .delivered(let subject, _, _) where subject == sessionID,
             .corrected(let subject, _, _) where subject == sessionID, .reacted(let subject, _, _, _, _) where subject == sessionID,
             .questionChanged(let subject) where subject == sessionID, .questionResolved(let subject, _, _, _) where subject == sessionID:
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
                await OwnQueue.link.pause(for: .milliseconds(wait))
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
            let place = EarlierShown.seq(ofMessage: m.id).flatMap { EarlierShown.isShown($0) ? nil : $0 }
            if m.role == .user { boxHeard(m) }
            if m.role == .thinking, let newer = m.thinking, let i = held.firstIndex(where: { $0.id == m.id }) {
                // A reasoning block's row, heard again (its title changed, or it closed): updated where it is.
                held[i].thinking = held[i].thinking.map { $0.merged(with: newer) } ?? newer
            } else if let shown = held.first(where: { $0.id == m.id }) {
                // Another record at a place this conversation holds: the computer's log was set back there (what it held
                // was set aside for the computer running it). The page is read again; what is shown stays until then.
                if shown.at != m.at || shown.device != m.device {
                    if let place { setBack = min(setBack ?? place, place) }
                    reread()
                }
            } else if let seq = EarlierShown.seq(ofMessage: m.id), EarlierShown.isShown(seq) {
                // A record the computer shows as set aside, which this conversation never read: its page is read again, back over all that is shown,
                // for the place in the log it was set aside from isn't said.
                setBack = low ?? setBack
                reread()
            } else {
                if let place, let at = whole, place > at, !behind, !rereading { whole = place }
                hear(m)
                if m.role == .user { sentRevision += 1 }
            }
        case .retrying(let subject, let retry) where subject == sessionID:
            if ownSession, turnLine != nil || retry == nil { retries(retry) }
        case .connection(let state) where retry != nil && state != .connected:
            // Whether it still goes on isn't known then: the next one says.
            retries(nil)
        case .screenWorkChanged(let worker, let place, let now): computer.changed(worker, computer: place, now)
        case .eventsMissed:
            Task { await self.computer.list() }
            retries(nil)
            characterRevision += 1
            behind = true
            toolMarks.removeAll()
            reread()
            refreshBox(asking: true)
            if kind == .bot { Task { [rereadTask] in await rereadTask?.value; await self.refreshQuestion() } }
        case .connection(.connected) where !gone:
            // (What was told while this phone was away wasn't heard.)
            characterRevision += 1
            Task { await self.computer.list() }
            // Back after a failed read: read now what was missed.
            if readAgain || errorText == Self.unreachable {
                readAgain = false
                refreshBox(asking: true)
                if held.isEmpty { Task { await self.load() } } else { reread() }
            }
            // Neither attachment offers nor the currently open question come from the conversation page.
            if kind == .bot { Task { await self.loadComposer() } }
        case .delivered(let subject, let id, let mark) where subject == sessionID:
            boxHeard(id, now: mark)
            // "Seen" can come well after its message: what stands over it makes room as it does for a new one.
            if kind == .bot, mark != .takenBack { movedAt = Self.uptime() }
            change { rows in
                guard let i = rows.firstIndex(where: { $0.id == id }) else { return }
                if mark != .takenBack { rows[i].delivery = mark }
                // A retracted message keeps its place in a bot's chat. Its separate files go.
                else if rows[i].message == nil || rows[i].withMessage { rows.remove(at: i) }
                else { rows[i].takeBack() }
            }
        case .corrected(let subject, let id, let text) where subject == sessionID:
            change { rows in if let i = rows.firstIndex(where: { $0.id == id }) { rows[i].correct(text) } }
        case .reacted(let subject, let id, let mine, let piece, let emoji) where subject == sessionID: reacted(id, mine: mine, piece, emoji)
        case .toolActivity(let subject, let callId, let icon) where subject == sessionID && turnLine != nil:
            toolMarks.removeAll { $0.id == callId }
            if let icon { toolMarks.append((callId, icon)) }
        case .turnClock(let subject, let at) where subject == sessionID && isRunning && kind == .codingSession:
            turnClock = at > 0 ? at : nil
        case .statusLine(let subject, let line) where subject == sessionID:
            if line == nil { turnClock = nil }
            if line == nil || turnLine == nil { toolMarks.removeAll() }
            turnLine = line
            if line == nil { retries(nil) }
            if line == nil { think { $0.step(nil, at: $1) }; heard = false; comingEnded = true }
            else if !heard { heard = true; think { $0.step(phoneText("Thinking"), at: $1) } }
            // A turn starting or ending is when a tab opens or closes: every other status line leaves the tabs alone.
            if (line != nil) != turnRunning {
                turnRunning = line != nil
                Task { await self.refreshBrowser() }
                nextHint()
                refreshBox()
            }
        case .turnStep(let subject, let text, let told) where subject == sessionID:
            heard = true
            think { $0.step(text.map { PhoneWords.current.told(told, $0) }, at: $1) }
        case .replyBubble(let subject, let text, let first, let answers) where subject == sessionID:
            // Bubbles of a turn that ended without its answer (it runs again): the new turn's begin anew.
            if first, kind == .bot { held.removeAll(where: \.isCard) }
            if first, comingEnded { held.removeAll(where: \.coming) }
            comingEnded = false
            if let i = held.lastIndex(where: \.coming) {
                var m = held[i]
                m.text = first ? text : m.text + text
                if first { m.answers(answers) }
                if !first { came(&m, after: held[i]) }
                held[i] = m
            } else if first {
                var m = ChatMessage(id: "\(subject)#coming\(comings)", role: .bot, text: text, at: Int64(Date().timeIntervalSince1970 * 1000))
                comings += 1
                m.coming = true
                m.answers(answers)
                // The first thing heard of a turn that ran already: it was there before this phone came, so it stands.
                if heard { came(&m, after: nil) }
                held.append(m)
            }
        case .questionChanged(let subject) where subject == sessionID:
            Task { await self.refreshQuestion() }
        case .questionResolved(let subject, let callId, let state, let given) where subject == sessionID:
            if kind == .bot { makesRoom() }
            change { rows in
                if let i = rows.firstIndex(where: { $0.question?.callId == callId }) { rows[i].question?.state = state; if given != nil { rows[i].question?.given = given } }
            }
        case .sessionChanged(let row) where row.id == sessionID:
            // The computer's own answer for this session: the Mac and the phone show the same values.
            level = row.level; computerName = row.computer
            fresh?.saw(row.seen)
            if let m = row.model, m != offers?.model { offers?.model = m; if let o = offers, let c = o.models.first(where: { $0.id == m }) { offers?.efforts = c.efforts } }
        case .sessionRemoved(let id) where id == sessionID:
            markGone()
        case .settingsChanged: settingsRevision += 1
        case .botRecordChanged(let id):
            if case .bot(let b) = source, b.id == id { characterRevision += 1 }
        case .botRemoved(let id):
            if case .bot(let b) = source, b.id == id { markGone() }
        default: break
        }
    }

    // A page may already contain the message, but predate its edit. Keep changes just for the reads in flight.
    private typealias Change = (inout [ChatMessage]) -> Void
    @ObservationIgnored private var pageChanges: [UUID: [Change]] = [:]
    private func change(_ edit: @escaping Change) {
        edit(&held)
        if rereading { edit(&heardWhileRereading) }
        for read in pageChanges.keys { pageChanges[read]?.append(edit) }
    }
    private func reacted(_ id: String, mine: Bool, _ piece: String, _ emoji: String?) {
        change { rows in if let i = rows.firstIndex(where: { $0.id == id }) { rows[i].react(emoji, by: mine, on: piece) } }
    }

    /// The person reacts to one piece of a message (`ChatMessage.reactions`), or takes that back (`nil`). `words`: what the piece says, for the bot. It stands
    /// at once, and goes again when the environment didn't take it.
    public func react(_ emoji: String?, to id: String, piece: String, words: String) async {
        guard let m = held.first(where: { $0.id == id }), let message = m.message, m.reactions[piece] != emoji else { return }
        let was = m.reactions[piece]
        reacted(id, mine: true, piece, emoji)
        do { try await client.react(session: sessionID, message: message, piece: piece, emoji: emoji, words: words) } catch {
            if held.first(where: { $0.id == id })?.reactions[piece] == emoji { reacted(id, mine: true, piece, was) }
            errorText = error is RepliesNotOffered ? "Update MOSS on your environment to react to a message." : "Your reaction wasn't sent."
        }
    }
    /// The whole thread of replies a message is in, oldest first, also what isn't loaded here; `nil`: it can't be read now.
    public func wholeThread(of id: String) async -> [ChatMessage]? {
        guard let message = held.first(where: { $0.id == id })?.message else { return nil }
        return try? await client.thread(session: sessionID, message: message).messages
    }

    @ObservationIgnored private var comings = 0
    @ObservationIgnored private var comingEnded = false
    /// Something in the chat is about to change its height: the bubbles go along as they do for a message.
    func makesRoom() { movedAt = Self.uptime() }
    private static func uptime() -> Double { ProcessInfo.processInfo.systemUptime }

    /// What the conversation shows. A bot's chat leaves out what only the bot is told; a started agent is there as its session's card.
    private func shown(_ all: [ChatMessage]) -> [ChatMessage] {
        if kind == .bot { return ChatMessage.settled(all.filter { !$0.forBot }) }
        // A coding session keeps them as lines.
        return AgentReport.named(all.contains { $0.warning != nil } ? all.map { var m = $0; m.lineWarning = m.warning ?? m.lineWarning; m.warning = nil; return m } : all)
    }

    /// A message that comes while the person is here: where its first bubbles stand already, it takes their place.
    private func hear(_ message: ChatMessage) {
        var m = message
        if kind == .bot, m.role == .user, m.device == nil, sending > 0 { m.sent = true; sending -= 1 }
        let i = m.role == .bot && !m.text.isEmpty ? held.lastIndex(where: \.coming) : nil
        if kind == .bot {
            if m.role == .bot { came(&m, after: i.map { held[$0] }) } else { m.cameAt = Self.uptime(); movedAt = Self.uptime() }
        }
        if let i { m.row = held[i].rowID; held[i] = m } else { held.append(m) }
        held = shown(held)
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
            await OwnQueue.link.pause(for: .milliseconds(next + 1))
            if !Task.isCancelled { self?.think { $0.look($1) } }
        }
    }

    /// The bubbles of an answer being written are in no page: they stay after it, until the page holds the answer they begin.
    private func withComing(_ page: [ChatMessage]) -> [ChatMessage] {
        guard let coming = held.last(where: \.coming) else { return page }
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

    /// Reads the newest page again and joins it to what is shown (`join`). Until it arrives (or when it fails) what is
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

    /// An older page and a refresh can be on the way at once. Each takes only the changes since its own request.
    private func readPage(before: Int64? = nil, from: Int64? = nil, back: Int64?) async throws -> MessagePage {
        let read = UUID()
        pageChanges[read] = []
        defer { pageChanges[read] = nil }
        var page: MessagePage
        switch source {
        case .bot(let b): page = try await client.conversation(bot: b.id, before: before, limit: 60, from: from, back: back)
        case .session(let s): page = try await client.history(session: s.id, before: before, limit: 60, from: from, back: back)
        }
        // (Here, while what changes meanwhile is still written down for it.)
        if before != nil { await Markdown.reads(page.messages, bubbles: kind == .bot) }
        if page.session == sessionID { for edit in pageChanges[read] ?? [] { edit(&page.messages) } }
        return page
    }
    /// The newest page and what is shown before it. Within its stretch the page is right: what was changed, taken back or deleted there is so here
    /// as well. What lies before it stays, but only where the page reaches it (`back`): never two pieces with something missing between them (where
    /// too much was missed the page stands alone, and "Show earlier messages" goes on from it), and
    /// nothing of a log that is no longer that long. `coming`: the bubbles of an answer being written stay after it.
    private func join(_ page: MessagePage, back: Int64?, coming: Bool) {
        let heard = withHeard(page.messages), fresh = coming ? withComing(heard) : heard
        var before: [ChatMessage] = []
        if page.session == sessionID, page.hasMore {
            if let from = page.low, let to = page.high {
                if let back, from <= back + 1, to >= back {
                    // (A reasoning row names no place: it stays with the ones around it.)
                    let read = Set(fresh.map(\.id))
                    before = held.prefix { !$0.coming && (seq(of: $0.id).map { $0 < from } ?? true) }.filter { !read.contains($0.id) }
                }
            } else if let first = page.messages.first?.id, let i = held.firstIndex(where: { $0.id == first }) {
                before = Array(held[..<i])
            }
        }
        sessionID = page.session
        held = shown(before + fresh)
        readAgain = false
        if errorText == Self.unreachable { errorText = nil }
        if before.isEmpty { hasEarlier = page.hasMore; low = page.low }
        whole = page.high
        behind = rereadAgain
    }

    private func rereadPages() async {
        repeat {
            rereadAgain = false
            heardWhileRereading = []
            do {
                let place = setBack, back = place.map { min(whole ?? $0, $0 - 1) } ?? whole
                setBack = nil
                do { join(try await readPage(back: back), back: back, coming: true) } catch {
                    if let place { setBack = min(setBack ?? place, place) }
                    throw error
                }
            } catch {
                // Kept as it is: something is missing in it until it is read again, at the latest when the link is back.
                behind = true
                readAgain = true
            }
        } while rereadAgain
        heardWhileRereading = []
        rereading = false
        await fill()
    }

    private func markGone() {
        gone = true
        asks(nil)
        turnLine = nil
        retries(nil)
        turnClock = nil
        toolMarks.removeAll()
        errorText = kind == .bot ? "This bot was deleted on your environment." : "This conversation was deleted on your environment."
    }

    /// The side sheet can close during a send. Its live composer owns the result and all staged copies.
    var hasSideDraft: Bool {
        submitting || failed != nil || !draft.isEmpty || reply != nil || !staged.isEmpty || !stagedFiles.isEmpty || !uploading.isEmpty || !coming.isEmpty
    }

    /// The first question was sent directly, before this conversation had a composer.
    func restoreQuestion(_ question: SideAsk.Pending) {
        let message = Submission(session: sessionID, text: question.words, images: [], files: [], replyTo: nil, on: nil)
        failed = (message, question.id, false)
        putBack(question.words)
    }

    /// Sends the draft. The field clears only when the send was accepted: a refused prompt stays in it (and so does a picture).
    /// `queue`: it waits for the running turn's end, also where the agent would take it now.
    @discardableResult
    public func send(queue: Bool = false) async -> Bool {
        let body = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard canSend, !gone else { return false }
        if let anew { return await send(body, inPlaceOf: anew) }
        var waits = queue && isRunning && box != nil
        // An unchanged first question such as "/compact" was sent as text, even if it looks like a command.
        if reply == nil, failed?.message.text != body, let (command, rest) = SlashCommands.meant(body, in: commands) {
            switch command.does {
            // A command of the agent's own is only ever a message of its own.
            case .agent(let own): waits = waits || (own && isRunning)
            default: return await run(command, rest)
            }
        }
        submitting = true
        defer { submitting = false }
        showAll()
        let sent = draft
        let inThread = openThread != nil ? thread.messages : []
        let quoted = reply, on = answeringOn, to = answering ?? inThread.last { $0.message != nil && !$0.takenBack }?.id
        let text = quoted?.attaching(to: body) ?? body
        let images = staged.map(\.path), files = stagedFiles.map(\.path)
        let answered = to.flatMap { target in (held + inThread).first(where: { $0.id == target })?.message }
        let message = Submission(session: sessionID, text: text, images: images, files: files, replyTo: answered, on: on)
        let resend = failed.flatMap { $0.message == message ? $0.id : nil }
        // What is written while a bot's question waits is its answer. Pictures, files and a quote can't go in one: they are a message.
        // A message sent before that question appeared is still a message when retried.
        if resend == nil, kind == .bot, let asked = question, staged.isEmpty, stagedFiles.isEmpty, reply == nil, openThread == nil {
            // These words leave the field like any others.
            sending += 1
            guard await answerQuestion(QuestionRun.answers(to: asked, words: body), to: asked) else { sending = max(0, sending - 1); return false }
            if draft == sent { draft = "" } else if draft.hasPrefix(sent) { draft.removeFirst(sent.count) }
            return true
        }
        let id = resend ?? makeID()
        sending += 1
        do {
            if waits { try await client.sendWaiting(session: sessionID, text: text, clientMessageId: id, images: images, files: files) }
            else if let answered {
                try await client.send(session: sessionID, text: text, clientMessageId: id, images: images, files: files, replyTo: answered, on: on)
            } else { try await client.send(session: sessionID, text: text, clientMessageId: id, images: images, files: files) }
            if reply == quoted { reply = nil }
            if answering == to { answering = nil }
            #if DEBUG
            // The sample's bots answer in a thread.
            if !inThread.isEmpty, let sample = client as? FakeEngineClient { Task { [sessionID] in await sample.answerInThread(session: sessionID, to: id) } }
            #endif
            if draft.trimmingCharacters(in: .whitespacesAndNewlines) == body { draft = "" }
            // The keyboard stays up, so the next message may already have been begun behind this one: only its words are left.
            else if draft.hasPrefix(sent) { draft.removeFirst(sent.count) }
            // A picker or another app may already have put the next message's files here.
            (images + files).forEach(dropCopy)
            staged.removeAll { images.contains($0.path) }
            stagedFiles.removeAll { files.contains($0.path) }
            handedOver.removeAll { images.contains($0.path) || files.contains($0.path) }
            errorText = nil
            failed = nil
            nextHint()
            return true
        } catch {
            // The words stay in the composer so nothing is lost.
            sending = max(0, sending - 1)
            failed = (message, id, waits)
            errorText = (error as? EnvironmentRefused) == .archivedSession
                ? EnvironmentRefused.archivedSession.words : "Your message wasn't sent. It is still here."
            return false
        }
    }

    // MARK: A message written anew (a chat's)

    /// The person writes one of their messages anew: what is sent next goes in its place, in another version of the chat.
    struct Anew: Equatable {
        var seq: Int64
        /// What stood in the box before; it is back there afterwards.
        var kept: String
        let token = UUID()
    }
    private(set) var anew: Anew?
    /// The place in the log a version is opened at; the end otherwise.
    var startsAt: Int64?
    var pinnedTarget: String?
    /// The message that stands there, once it is read.
    var startsAtMessage: String? {
        guard let at = startsAt, loaded else { return nil }
        return messages.first { $0.role == .user && (seq(of: $0.id) ?? -1) >= at }?.id
    }

    /// In a chat at rest: the person's first message after an answer, and the chat's first.
    func canWriteAnew(_ m: ChatMessage) -> Bool { anewPlaces.contains(m.id) }
    private var anewPlaces: Set<String> {
        guard isChat, !isSideChat, !isRunning, !gone, box != nil, staged.isEmpty, stagedFiles.isEmpty else { return [] }
        // Where the chat goes on above what is read, nobody knows what stood before the first message here.
        var out: Set<String> = [], after = !hasEarlier
        for m in messages {
            if m.role == .user, after, m.answersQuestion == nil, seq(of: m.id) != nil, !MessageBox.words(of: m.text).isEmpty { out.insert(m.id) }
            if [.user, .bot, .agent].contains(m.role) { after = m.role != .user }
        }
        return out
    }
    /// The message of each place that has versions, as far as it is read.
    func versions(_ places: [ChatVersions.Place]) -> [String: ChatVersions.Place] {
        guard !places.isEmpty, let first = messages.lazy.compactMap({ self.seq(of: $0.id) }).first else { return [:] }
        let mine = messages.filter { $0.role == .user }
        return Dictionary(places.compactMap { p in
            guard !hasEarlier || first < p.at, let m = mine.first(where: { (seq(of: $0.id) ?? -1) >= p.at }) else { return nil }
            return (m.id, p)
        }, uniquingKeysWith: { a, _ in a })
    }
    func writeAnew(_ m: ChatMessage) {
        guard canWriteAnew(m), let seq = seq(of: m.id) else { return }
        anew = Anew(seq: seq, kept: anew?.kept ?? draft)
        reply = nil
        draft = MessageBox.words(of: m.text)
        errorText = nil
    }
    /// Words that didn't go when this version was begun: they are in its box.
    func putBack(_ words: String) { draft = words; errorText = "Your message wasn't sent. It is still here." }
    func leaveAnew() {
        guard let anew else { return }
        self.anew = nil
        draft = anew.kept
        errorText = nil
    }
    private func send(_ body: String, inPlaceOf at: Anew) async -> Bool {
        guard !isRunning else { errorText = "It can be sent when this turn ends."; return false }
        guard !sendingAnew else { return false }
        sendingAnew = true
        defer { sendingAnew = false }
        do {
            guard let id = try await client.act(session: sessionID, .anew(at.seq)) else { throw MessageBoxNotOffered() }
            // The version is there: words that didn't go wait in its own box.
            var unsent: String?
            do { try await client.send(session: id, text: body, clientMessageId: makeID(), images: [], files: []) } catch { unsent = body }
            if anew == at { leaveAnew() }
            opens = .version(id, at: nil, unsent: unsent)
            return true
        } catch is MessageBoxNotOffered {
            errorText = "Update MOSS on your environment to edit a message from here."
        } catch { errorText = "It could not be sent. Try again." }
        return false
    }
    @ObservationIgnored private var sendingAnew = false

    // MARK: The message box (a coding session's)

    /// What the box can do now; `nil` in a bot's conversation, and where the environment doesn't say (an older MOSS): nothing is offered then.
    public private(set) var box: MessageBox?
    /// The grey words of the empty box: one of the hints that are true now.
    private(set) var hint: BoxHint?
    @ObservationIgnored private var hintsSeen: [BoxHint] = []
    /// What a command opens: the composer's sheets, or a panel of the session's.
    /// `version`: another version of this chat, at the message with this place, and words that didn't go there.
    enum BoxPanel: Equatable { case model, permissions, changes, sideChat(String, unsent: SideAsk.Pending?), ask(about: String?), version(String, at: Int64?, unsent: String?) }
    var opens: BoxPanel?
    /// The read on its way, if any (tests wait for it).
    @ObservationIgnored private(set) var boxTask: Task<Void, Never>?
    @ObservationIgnored private var boxAgain = false

    /// The commands for what is typed after a `/`.
    var commandRows: [SlashCommand] { SlashCommands.found(draft, in: commands) }
    var commands: [SlashCommand] {
        guard let box else { return [] }
        return SlashCommands.all(box: box, offers: offers ?? ComposerOffers(), sideChat: isSideChat,
                                 agent: opensSessions && !gone ? agent : nil, work: offersWork && !isChat,
                                 terminal: offersTerminal, startOver: offersStartOver, rewind: offersRewind,
                                 memory: offersRewind && { if case .session(let row) = source { return row.backend == "moss-code" }; return false }(),
                                 plugins: offersPlugins)
            .filter { !isChat || $0.name != "diff" }
    }

    /// Reads it again: a turn began or ended, a message began or stopped waiting. One that said it has none is asked again only with `asking`.
    func refreshBox(asking: Bool = false) {
        guard kind == .codingSession, !gone, asking || box != nil else { return }
        if boxTask != nil { boxAgain = true; return }
        boxTask = Task { [weak self] in
            repeat { self?.boxAgain = false; await self?.readBox() } while self?.boxAgain == true
            self?.boxTask = nil
        }
    }
    private func readBox() async {
        let could = canHint
        do { box = try await client.messageBox(session: sessionID) }
        catch is MessageBoxNotOffered { box = nil }
        catch { return }
        let can = canHint
        if hint.map({ !can.contains($0) }) ?? true || (can.contains(.compact) && !could.contains(.compact)) { nextHint() }
        await readAgent()
    }

    // MARK: Going on from an answer in a new session

    /// The session's agent, as its own environment knows it: what it can do beside the session is that one's to say. `nil` until it is read.
    private(set) var agent: AgentBackend?
    /// Another session can be shown from where this conversation stands (the session's own screen; not where a bot's conversation shows it).
    var opensSessions = false
    /// The person asked for it: from the answer at `seq`, or from the last one.
    struct Branching: Equatable { var seq: Int64?; let token = UUID() }
    var branching: Branching?

    private func readAgent() async {
        guard agent == nil, box != nil, !isSideChat, case .session(let s) = source, let id = s.backend else { return }
        // Where that environment can't be asked, this one's own word: the same agent, and the new session's start says the rest.
        var known = try? await client.backends(on: s.computer)
        if known == nil { known = try? await client.backends(on: nil) }
        agent = known?.first { $0.id == id }
    }
    /// What this session's agent offers; `nil`: nothing.
    var branches: BranchesFrom? {
        guard opensSessions, !isSideChat, !gone, box != nil, case .session(let s) = source, s.kind == "coding" else { return nil }
        return agent?.branches
    }
    private var branchingPlaces: Set<String> {
        guard let from = branches else { return [] }
        let all = held, running = isRunning
        if let was = branchPlaces, was.session == sessionID, was.running == running, was.from == from { return was.ids }
        let ids = Branches.places(in: all, running: running, from: from) { seq(of: $0.id) }
        branchPlaces = (sessionID, running, from, ids)
        return ids
    }
    func canBranch(_ m: ChatMessage) -> Bool {
        branchingPlaces.contains(m.id)
    }
    /// A side chat can be begun beside this session, and shown from here.
    var asksBeside: Bool {
        guard opensSessions, !isSideChat, !gone, case .session(let s) = source, s.kind == "coding" else { return false }
        return box?.sideChats == true
    }
    func branch(from m: ChatMessage) { if canBranch(m), let at = seq(of: m.id) { branching = Branching(seq: at) } }

    private var canHint: [BoxHint] { BoxHint.can(box: box, commands: commands, running: isRunning, chat: isChat) }
    private func nextHint() {
        hint = BoxHint.next(canHint, seen: hintsSeen)
        if let hint { hintsSeen = hintsSeen.filter { $0 != hint } + [hint] }
    }

    /// A message of the person's came: one that waits stands over the box at once.
    private func boxHeard(_ m: ChatMessage) {
        guard box != nil else { return }
        if m.delivery == .queued, let seq = seq(of: m.id), box?.waiting.contains(where: { $0.seq == seq }) == false {
            box?.waiting.append(.init(seq: seq, text: m.text))
        }
        refreshBox()
    }
    private func boxHeard(_ id: String, now mark: Delivery?) {
        guard box != nil else { return }
        if mark != .queued, let seq = seq(of: id) { box?.waiting.removeAll { $0.seq == seq } }
        refreshBox()
    }
    private func seq(of id: String) -> Int64? { id.hasPrefix(sessionID + "#") ? Int64(id.dropFirst(sessionID.count + 1)) : nil }

    /// A waiting message leaves the line; its words are back in the box, before what is typed there.
    public func takeBack(_ m: MessageBox.Waiting) async {
        do {
            let words = MessageBox.words(of: try await client.act(session: sessionID, .takeBack(m.seq)) ?? m.text)
            box?.waiting.removeAll { $0 == m }
            held.removeAll { $0.id == "\(sessionID)#\(m.seq)" }
            draft = draft.isEmpty ? words : words + "\n" + draft
            errorText = m.images + m.files > 0 ? "Its words are back in the box. Add its files again." : nil
        } catch { errorText = Self.stillWaits(error) }
        refreshBox()
    }
    /// A waiting message goes now: into the running turn, or in its place where the agent takes none.
    public func sendNow(_ m: MessageBox.Waiting) async {
        do { try await client.act(session: sessionID, .sendNow(m.seq)); errorText = nil }
        catch { errorText = Self.stillWaits(error) }
        refreshBox()
    }
    /// That it isn't waiting any more is said only where the environment says so: without the link nobody knows.
    private static func stillWaits(_ error: any Error) -> String {
        error is MessageNotWaiting ? "That message isn't waiting any more." : (error as? EnvironmentRefused)?.words ?? "That didn't work."
    }

    /// One of MOSS's own commands, or a plugin's: it is no message. What is typed stays when it didn't work.
    private func run(_ command: SlashCommand, _ rest: String) async -> Bool {
        let typed = draft
        func done() { if draft == typed { draft = "" }; errorText = nil; nextHint() }
        if let off = command.off { errorText = off; return false }
        do {
            switch command.does {
            case .model: opens = .model
            case .permissions: opens = .permissions
            case .changes: opens = .changes
            case .work("plan"): await setPermission(.plan)
            case .work(let panel): workPanel = panel
            case .branch: branching = Branching(seq: nil)
            case .plugin(let id):
                guard await runPlugin(id, words: rest) else { return false }
            case .compact:
                guard !isRunning else { errorText = "It can be compacted when this turn ends."; return false }
                // It takes as long as a turn: the box is free meanwhile.
                done()
                try await client.act(session: sessionID, .compact)
                refreshBox()
                return true
            case .rename:
                guard !rest.isEmpty, rest.utf16.count <= 200 else { errorText = rest.isEmpty ? "Write the new name after /rename." : "That name is too long."; return false }
                try await client.organize(session: sessionID, edit: .title(rest))
            case .sideChat:
                let begun = try await SideAsk.begin(beside: sessionID, rest, client: client)
                done()
                opens = .sideChat(begun.chat, unsent: begun.unsent)
                return true
            case .agent: return false
            }
            done()
            return true
        } catch {
            errorText = (error as? EnvironmentRefused)?.words ?? "/\(command.name) didn't work."
            return false
        }
    }

    // MARK: Browser

    /// The tab this conversation drives on the computer, if the computer offers watching and there is one (a held tab
    /// is still watchable). Nothing to show, and no button, when it doesn't.
    public func refreshBrowser() async {
        guard !gone, let found = await Self.browserTab(of: source, client: client) else { browserTab = nil; return }
        browserOn = found.on
        if found.tab != browserTab { browserTab = found.tab }
    }
    /// The tab a conversation drives, and the environment it is asked through when that is another one.
    /// `at`: the environment it is known to be on, and no other is asked. `tab`: the one that is meant, where it has several.
    static func browserTab(of source: Source, at: String? = nil, tab: String? = nil, client: any EngineClient) async -> (tab: ViewableTab, on: String?)? {
        // What another environment runs has its pages there: they come through the one this phone is connected to.
        let its = switch source { case .bot(let b): b.computer; case .session(let s): s.computer }
        let place = at ?? its
        var on: String?
        if let place, !place.isEmpty, let here = await client.hosts().first(where: \.isActive)?.name, here.lowercased() != place.lowercased() { on = place }
        var listed = try? await client.watchableTabs(on: on)
        // (That one's MOSS, or this one's, is older: the session's page is shown if it is here after all.)
        if listed == nil, on != nil, at == nil { on = nil; listed = try? await client.watchableTabs(on: nil) }
        let mine = listed?.first { t in
            if let tab, t.id != tab { return false }
            switch (source, t.owner) {
            case (.bot(let b), .bot(let id)): return id == b.id
            case (.session(let s), .session(let id)): return id == s.id
            default: return false
            }
        }
        return mine.map { ($0, on) }
    }

    /// The watching of the conversation's tab, for the Browser screen.
    public func watchModel() -> TabWatchModel? { browserTab.map { watchModel(of: $0, on: browserOn) } }
    func watchModel(of tab: ViewableTab, on: String?) -> TabWatchModel {
        TabWatchModel(tab: tab, client: client, on: on) { [weak self] part in
            guard let self else { throw SessionPanelUnavailable() }
            return try await self.stagePointed(part)
        }
    }
    /// A part of a page the person pointed at: its picture and the page's words about it, both or neither. False: the message has no room for them.
    func stagePointed(_ part: PointedPart) async throws -> Bool {
        if let offers, !offers.pictures || !offers.files { throw PointedNotTaken() }
        guard picturesLeft > 0, stagedFiles.count < offers?.maxFiles ?? StagingLimits.maxFilesPerMessage else { return false }
        let said = errorText, pictures = staged
        await stagePicture(part.picture)
        guard let picture = staged.first(where: { new in !pictures.contains { $0.path == new.path } }) else { errorText = said; throw SessionPanelUnavailable() }
        let files = stagedFiles.count, words = Data(part.words.utf8)
        await stageFile(name: part.file, size: Int64(words.count), data: words)
        guard stagedFiles.count > files else { dropCopy(picture.path); staged.removeAll { $0.path == picture.path }; errorText = said; throw SessionPanelUnavailable() }
        return true
    }

    /// Sends a press in a reply's interface (a button's label, a form's lines) as the person's next message. The draft,
    /// the staged pictures and files and a failed send's words stay as they are; the person's bubble comes back from
    /// the engine like any message. A press that didn't go says so, and the control can be pressed again.
    /// The coding sessions of this environment as they are now: what a bot's block says of the ones it points to. Kept current while
    /// the conversation on the screen points to one (`KeepsSessions`).
    @ObservationIgnored private(set) lazy var linkedSessions: SessionsListModel? = kind == .bot ? SessionsListModel(client: client) : nil

    @discardableResult
    /// Resolve only a coding session returned by this paired environment.
    func linkedConversation(_ id: String) async -> ConversationModel? {
        guard kind == .bot else { return nil }
        return await Self.ofSession(id, client: client, hostID: hostID, draftStore: draftStore)
    }
    /// A coding session of this environment, to show beside what points to it.
    static func ofSession(_ id: String, client: EngineClient, hostID: String, draftStore: HostDraftStore?) async -> ConversationModel? {
        guard let rows = try? await client.sessions(), let row = rows.first(where: { $0.id == id && $0.kind == "coding" }), !Task.isCancelled else { return nil }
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

    public static let notPutAway = "Couldn’t put that away."
    /// The cross on the card an agent left as its turn ended. `false`: it still stands, and the line says so.
    public func putAway(_ card: ClosingCard) async -> Bool {
        do {
            try await client.putAway(sessionID, card: card.id)
            if errorText == Self.notPutAway { errorText = nil }
            return true
        } catch {
            errorText = Self.notPutAway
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
            // Planning, it goes on with the level it has now; the computer's row says so too.
            level = chosen == .plan ? ["plan", PermissionLevel.of(level: level).flatMap { $0 == .plan ? nil : $0.level }].compactMap { $0 }.joined(separator: ":") : chosen.level
            if result.appliesWhenTurnEnds { permissionNote = "Applies when this turn ends." }
        } catch let e as LevelNotOffered {
            permissionNote = e.errorDescription
        } catch {
            permissionNote = (error as? EnvironmentRefused)?.words ?? "That didn't work."
        }
    }

    /// The level a session that plans goes on with once its plan is started: said beside the plan, and changed there.
    func setPlanThen(_ chosen: PermissionLevel, confirmed: Bool = false) async {
        if chosen.needsConfirmation && !confirmed { return }
        do {
            _ = try await client.setSessionLevel(session: sessionID, level: "plan:\(chosen.level)", confirmed: chosen.needsConfirmation)
            level = "plan:\(chosen.level)"
        } catch let e as LevelNotOffered { errorText = e.errorDescription }
        catch { errorText = (error as? EnvironmentRefused)?.words ?? "That didn't work." }
    }

    private func noteChange(_ duringTurn: Bool) { changeNote = duringTurn ? "Takes effect from the next message." : nil }

    public func loadComposer() async {
        if let latest = try? await client.composerOffers(session: sessionID, kind: kind) { offers = latest }
        await refreshQuestion()
        refreshBox(asking: true)
    }
    public func setEffort(_ effort: String) async {
        let running = isRunning
        do { try await client.setModel(session: sessionID, model: nil, effort: effort); offers?.effort = effort; noteChange(running) }
        catch { errorText = (error as? EnvironmentRefused)?.words ?? "That didn't work." }
    }
    public func setMode(_ mode: ComposerMode) async {
        guard !mode.selected, offers?.modes.contains(mode) == true else { return }
        do {
            try await client.setMode(session: sessionID, option: mode.option, mode: mode.id)
            offers = try await client.composerOffers(session: sessionID, kind: kind)
        } catch { errorText = (error as? EnvironmentRefused)?.words ?? "Couldn't change the mode." }
    }
    public func setModel(_ choice: ModelChoice) async {
        let running = isRunning
        do {
            let effort = choice.efforts.contains(offers?.effort ?? "") ? offers?.effort : choice.efforts.first
            try await client.setModel(session: sessionID, model: choice.id, effort: effort)
            offers?.model = choice.id; offers?.efforts = choice.efforts; offers?.effort = effort
            noteChange(running)
        } catch { errorText = (error as? EnvironmentRefused)?.words ?? "That didn't work." }
    }
    var commandPrompt: CodeCommandForm?
    var commandResult: String?
    private(set) var runningPlugin = false
    private(set) var commandProblem: String?

    /// Only the command goes to the plugin. A choice from the plus menu has its own
    /// field, so neither the request nor its reply replaces a message in progress.
    @discardableResult
    func runPlugin(_ name: String, words: String?) async -> Bool {
        guard !runningPlugin, !gone, offers?.commands.contains(where: { $0.id == name }) == true else { return false }
        runningPlugin = true; commandProblem = nil; commandResult = nil
        defer { runningPlugin = false }
        do {
            let host = await client.pairedComputer?.id
            let form = try await client.host(CodeCommandForm.read(name))
            guard !Task.isCancelled, !gone, host == (await client.pairedComputer?.id) else { return false }
            if words == nil, form.type != nil { commandPrompt = form; return false }
            commandResult = try await client.host(form.request(words ?? ""))
            commandPrompt = nil
            return true
        } catch let invalid as CodeCommandForm.Invalid { commandProblem = invalid.hint }
        catch { commandProblem = phoneText("The environment didn’t confirm the command.") }
        if commandPrompt == nil { errorText = commandProblem }
        return false
    }

    public func run(_ command: PluginCommand) async {
        if kind == .codingSession { await runPlugin(command.id, words: nil); return }
        do { try await client.runCommand(session: sessionID, command: command.id) } catch { errorText = (error as? EnvironmentRefused)?.words ?? "That didn't work." }
    }
    /// The picker can close while Photos is still fetching the chosen picture from iCloud.
    func pickPicture(_ load: () async -> Data?) async {
        guard takesPicture() else { return }
        await onItsWay(Self.pictureOnItsWay) { await stagePicture(ofLibrary: await load()) }
    }
    /// Nil: the library couldn't give it, such as one that is only in iCloud while the phone is offline.
    func stagePicture(ofLibrary data: Data?) async -> String? {
        if let data { return await stagePicture(data) }
        errorText = "That picture couldn't be added."
        return nil
    }
    /// A file picked on this phone.
    func pickFile(at url: URL) async {
        await onItsWay(url.lastPathComponent) { await stageFile(at: url) }
    }
    /// Those picked here that are still on their way to the environment: each stands in the box as a file from another app does, with a cross.
    private(set) var uploading: [IncomingFile] = []
    /// What `add` puts into the box, unless its cross was pressed while it went.
    private func onItsWay(_ name: String, _ add: @MainActor () async -> String?) async {
        let file = IncomingFile(named: name)
        uploading.append(file)
        await arrives(file, add)
    }
    @discardableResult
    private func arrives(_ file: IncomingFile, _ add: @MainActor () async -> String?) async -> String? {
        let path = await add()
        let wanted = uploading.contains(file)
        uploading.removeAll { $0 == file }
        guard !wanted, let path else { return path }
        dropCopy(path); stagedFiles.removeAll { $0.path == path }; staged.removeAll { $0.path == path }
        return nil
    }
    private static var pictureOnItsWay: String { phoneText("Picture") }
    /// A photo picked in the keyboard's place: on its way from the press on. `came` hears where it stands in the box; nil: it didn't come, or isn't wanted any more.
    func bringPhoto(_ add: @escaping @MainActor (IncomingFile) async -> String?, came: @escaping @MainActor (IncomingFile, String?) -> Void) -> IncomingFile {
        let file = IncomingFile(named: Self.pictureOnItsWay)
        uploading.append(file)
        Task { came(file, await arrives(file) { await add(file) }) }
        return file
    }
    /// Puts these pictures in this order, in the places they have among the others.
    func arrange(_ paths: [String]) {
        let places = staged.indices.filter { paths.contains(staged[$0].path) }, sorted = paths.compactMap { path in staged.first { $0.path == path } }
        guard places.count == sorted.count, places.map({ staged[$0] }) != sorted else { return }
        for (place, image) in zip(places, sorted) { staged[place] = image }
    }
    /// How many more pictures the message can carry, with those on their way into it.
    var picturesLeft: Int { max(0, StagingLimits.maxPicturesPerMessage - staged.count - uploading.count { $0.name == Self.pictureOnItsWay }) }
    /// Whether one more goes in; said in words where none does.
    func takesPicture() -> Bool {
        if picturesLeft > 0 { return true }
        errorText = phoneText("A message can carry {0} pictures.", StagingLimits.maxPicturesPerMessage)
        return false
    }

    /// A picture from the camera or the library, readied as the desktop readies one (`PicturePrep`) and staged.
    @discardableResult
    public func stagePicture(_ data: Data) async -> String? {
        do {
            let p = try await PicturePrep.ready(data)
            return await stage(p.data, thumbnail: p.thumbnail)
        } catch PicturePrep.Refusal.tooLarge {
            errorText = "That picture is too large to send."
        } catch {
            errorText = "That picture couldn't be added."
        }
        return nil
    }
    @discardableResult
    public func stage(_ data: Data, thumbnail: Data) async -> String? {
        do {
            let image = StagedImage(path: try await client.stageImage(session: sessionID, data: data), thumbnail: thumbnail)
            keepCopy(data, named: "Picture.jpg", of: image.path)
            staged.append(image)
            return image.path
        }
        catch { errorText = "That picture couldn't be added."; return nil }
    }
    /// A picked file: refused with a plain line when it is over the limit, before any of it is read or sent.
    @discardableResult
    public func stageFile(name: String, size: Int64, data: @autoclosure () -> Data?) async -> String? {
        if let limit = offers?.fileLimit, size > limit {
            errorText = "That file is too big. The limit is \(ByteCountFormatter.string(fromByteCount: limit, countStyle: .file))."
            return nil
        }
        let most = offers?.maxFiles ?? StagingLimits.maxFilesPerMessage
        if stagedFiles.count >= most { errorText = phoneText("A message can carry {0} files.", most); return nil }
        guard let d = data() else { errorText = "That file couldn't be read."; return nil }
        if d.isEmpty { errorText = "That file is empty."; return nil }
        if let limit = offers?.fileLimit, Int64(d.count) > limit {
            errorText = "That file is too big. The limit is \(ByteCountFormatter.string(fromByteCount: limit, countStyle: .file))."
            return nil
        }
        do {
            let file = try await client.stageFile(session: sessionID, name: name, data: d)
            keepCopy(d, named: name, of: file.path)
            stagedFiles.append(file); errorText = nil
            return file.path
        }
        catch let e as FileTooLarge { errorText = "That file is too big. The limit is \(ByteCountFormatter.string(fromByteCount: e.limit, countStyle: .file))." }
        catch let e as TooManyFiles { errorText = phoneText("A message can carry {0} files.", e.limit) }
        catch { errorText = "That file couldn't be added." }
        return nil
    }
    /// A file on this phone. Its size is asked first: over the limit it is refused before a byte is read.
    @discardableResult
    func stageFile(at url: URL) async -> String? {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let limit = offers?.fileLimit ?? StagingLimits.maxFileBytes
        if let known = (try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize {
            return await stageFile(name: url.lastPathComponent, size: Int64(known), data: Self.read(url, upTo: limit))
        } else {
            // The size isn't known: read with a running count and stop one byte past the limit, never the whole file.
            let data = Self.read(url, upTo: limit)
            return await stageFile(name: url.lastPathComponent, size: data.map { Int64($0.count) } ?? 0, data: data)
        }
    }

    /// At most `limit + 1` bytes of the file, in chunks (one more than the limit says it is over it).
    static func read(_ url: URL, upTo limit: Int64) -> Data? {
        guard let h = try? FileHandle(forReadingFrom: url) else { return nil }
        defer { try? h.close() }
        return read(upTo: limit) { try h.read(upToCount: $0) }
    }

    /// An error partway through a file from a provider isn't the end of the file.
    static func read(upTo limit: Int64, chunk: (Int) throws -> Data?) -> Data? {
        var out = Data()
        do {
            while Int64(out.count) <= limit {
                let remaining = limit - Int64(out.count)
                let count = min(StagingLimits.chunkSize - 1, Int(clamping: remaining)) + 1
                guard let part = try chunk(count), !part.isEmpty else { break }
                out.append(part)
            }
        } catch { return nil }
        return out
    }

    // MARK: Files from other apps

    /// What the doors know this conversation by.
    var subject: String {
        switch source {
        case .bot(let b): b.id
        case .session(let s): s.id
        }
    }
    private var handedOver: [(file: IncomingFile, path: String)] = []
    /// Files from other apps on their way into the box: shown with a cross, and nothing is sent without them.
    private(set) var coming: [IncomingFile] = []
    /// The files other apps handed over that are for this box: they are not sent yet, and may still go to another one.
    var handed: [IncomingFile] {
        let there = Set(stagedFiles.map(\.path) + staged.map(\.path))
        return handedOver.filter { there.contains($0.path) }.map(\.file) + coming
    }
    /// Puts files another app handed over into the box as they come: a picture as a picture where the box takes them, anything else as a file.
    /// They are not sent. One that doesn't come, or that the box doesn't take, says so in one line.
    func land(_ files: [IncomingFile], from doors: PhoneDoors = .shared) async {
        coming += files
        for file in files {
            let came = await doors.came(file)
            // Stopped, or sent on to another box meanwhile.
            guard coming.contains(file) else { continue }
            guard came else { coming.removeAll { $0 == file }; errorText = "\(file.name) didn't come. Try to open it again."; continue }
            if offers == nil { offers = try? await client.composerOffers(session: sessionID, kind: kind) }
            let before = Set(stagedFiles.map(\.path) + staged.map(\.path))
            if file.isPicture, offers?.pictures == true, let data = Self.read(file.url, upTo: StagingLimits.maxFileBytes),
               Int64(data.count) <= StagingLimits.maxFileBytes, let ready = try? await PicturePrep.ready(data) {
                if takesPicture() { await stage(ready.data, thumbnail: ready.thumbnail) }
            } else {
                await stageFile(at: file.url)
            }
            let wanted = coming.contains(file)
            coming.removeAll { $0 == file }
            guard let path = (stagedFiles.map(\.path) + staged.map(\.path)).first(where: { !before.contains($0) }) else { continue }
            handedOver.append((file, path))
            if !wanted { letGo([file]) }
        }
    }
    /// The cross on one that is still coming.
    func stopComing(_ file: IncomingFile, doors: PhoneDoors = .shared) {
        coming.removeAll { $0 == file }
        uploading.removeAll { $0 == file }
        photos.stop(file)
        doors.stop(file)
    }
    /// They go to another box.
    func letGo(_ files: [IncomingFile]) {
        coming.removeAll { files.contains($0) }
        let paths = Set(handedOver.filter { files.contains($0.file) }.map(\.path))
        handedOver.removeAll { paths.contains($0.path) }
        paths.forEach(dropCopy)
        stagedFiles.removeAll { paths.contains($0.path) }
        staged.removeAll { paths.contains($0.path) }
    }

    public func unstageFile(_ file: StagedFile) { dropCopy(file.path); stagedFiles.removeAll { $0 == file } }
    public func unstage(_ image: StagedImage) { dropCopy(image.path); staged.removeAll { $0 == image } }
    /// Answers `asked`, the question the person saw. Refused when another question has taken its place (a press during the
    /// switch answers nothing): an answer only ever goes to the question it was chosen for.
    public func answerQuestion(_ answers: [String: String], to asked: AskQuestion) async -> Bool {
        guard let q = question, q.callId == asked.callId else { return replaced() }
        picks(QuestionAnswer.shown(asked: q.questions.map(\.text), given: answers.map { .init(question: $0.key, answer: $0.value) }, skipped: false), in: q)
        do {
            try await client.answerQuestion(session: sessionID, question: q, answers: answers)
            if question?.callId == q.callId { asks(nil) }
            errorText = nil
            return true
        }
        catch { picks(nil, in: q); await failedOn(q, error); return false }
    }
    /// What was picked in a bot's question stands on its card from the press on: the answer comes back as a message, a moment after the question is over.
    private func picks(_ given: [QuestionAnswer]?, in q: AskQuestion) {
        guard kind == .bot else { return }
        change { rows in if let i = rows.firstIndex(where: { $0.question?.callId == q.callId }) { rows[i].question?.given = given } }
    }
    /// Whether the open question can be skipped: a bot's always (it holds nobody), an agent's where its environment takes a skip.
    var canSkipQuestion: Bool { kind == .bot || question?.canSkip == true }
    /// Skips `asked`, the question the person saw: whoever asked is told it was skipped, and the composer is back. Refused, like
    /// an answer, when another question has taken its place.
    @discardableResult
    public func skipQuestion(_ asked: AskQuestion) async -> Bool {
        guard let q = question, q.callId == asked.callId else { return replaced() }
        guard canSkipQuestion else { return false }
        do {
            try await client.skipQuestion(session: sessionID, question: q)
            if question?.callId == q.callId { asks(nil) }
            errorText = nil
            return true
        } catch { await failedOn(q, error); return false }
    }
    private func replaced() -> Bool {
        errorText = question == nil ? "That question was answered or skipped on another device."
                                    : "Another question took its place: nothing was sent. Read it, then answer."
        return false
    }
    /// An answer or skip that didn't go: if the question was closed elsewhere meanwhile, say so rather than "still waiting".
    private func failedOn(_ q: AskQuestion, _ error: Error) async {
        await refreshQuestion()
        errorText = question?.callId == q.callId
            ? (error as? EnvironmentRefused)?.words ?? "That didn't work. The question is still waiting."
            : "That question was answered or skipped on another device."
    }
    /// Re-reads the open question (asked, or closed here or elsewhere). A read that fails keeps what is shown.
    public func refreshQuestion() async {
        guard !gone else { return }
        questionRead += 1
        let read = questionRead
        do {
            let latest = try await client.pendingQuestion(session: sessionID)
            if read == questionRead { asks(latest) }
        } catch {}
    }
    @ObservationIgnored private var questionRead = 0
    /// The question that waits here now, as the environment says it. What was picked on another one, or on one that is over, goes.
    private func asks(_ q: AskQuestion?) {
        questionRead += 1
        // A bot's question stands in its chat: the bubbles make room as it comes or goes.
        if kind == .bot, q?.callId != question?.callId { makesRoom() }
        question = q
        if works.work(host: hostID, session: draftSessionID).map({ $0.callId != q?.callId }) == true { works.setWork(nil, host: hostID, session: draftSessionID) }
    }
    /// What the person has picked and written on `q` so far: its card goes on from there when they come back to this conversation.
    func work(on q: AskQuestion) -> QuestionWork? {
        works.work(host: hostID, session: draftSessionID).flatMap { $0.callId == q.callId && $0.draft.question.questions == q.questions ? $0 : nil }
    }
    func keep(_ work: QuestionWork) {
        guard question?.callId == work.callId else { return }
        works.setWork(work, host: hostID, session: draftSessionID)
    }
    /// The words written on a finished plan.
    func keep(words: String, on q: AskQuestion) {
        var draft = QuestionDraft(q)
        draft.other[0] = words
        keep(QuestionWork(draft: draft))
    }

    /// Sends the message that failed again.
    public func retry() async { await send(queue: failedSend?.waits == true) }

    public func stop() async {
        isInterrupting = true
        defer { isInterrupting = false }
        do { try await client.stop(session: sessionID) } catch { errorText = (error as? EnvironmentRefused)?.words ?? "That didn't work." }
    }
}
