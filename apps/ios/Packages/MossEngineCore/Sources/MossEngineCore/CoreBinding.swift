import CoreGraphics
import Foundation
import MossEngineClient
import MossPhoneCore
import MossPhoneKit

// The core's Swift binding behind `CoreLink`: one to one, no logic of its own. Names both modules define
// (`PairedComputer`, `PhoneApp`, `CardView`, `StagedFile`, `LinkState`) are written with their module.

/// The core's items in the Keychain, as the core's `SecretStorage`. Each host uses its own prefix (`""` for an
/// upgraded single pairing, `"host:<id>:"` for added hosts) in the exact same Keychain service and protection class.
final class KeychainSecretStorage: SecretStorage, @unchecked Sendable {
    let items: KeychainItems
    let prefix: String
    init(_ items: KeychainItems, prefix: String = "") { self.items = items; self.prefix = prefix }
    private func mapped<T>(_ f: () throws -> T) throws -> T {
        do { return try f() } catch KeychainItems.Failure.notAvailable(let r) {
            throw StorageError.NotAvailable(reason: r)
        } catch KeychainItems.Failure.failed(let r) {
            throw StorageError.Failed(reason: r)
        }
    }
    func load(name: String) throws -> Data? { try mapped { try items.load(prefix + name) } }
    func save(name: String, value: Data) throws { try mapped { try items.save(prefix + name, value) } }
    func delete(name: String) throws { try mapped { try items.delete(prefix + name) } }
}

private func mappedKeychain<T>(_ f: () throws -> T) throws -> T {
    do { return try f() }
    catch KeychainItems.Failure.notAvailable(let r) { throw LinkError.storageNotAvailable(r) }
    catch KeychainItems.Failure.failed(let r) { throw LinkError.storage(r) }
}

func linkError(_ e: Error) -> Error {
    guard let c = e as? CoreError else { return e }
    switch c {
    case .Storage(let r): return r.contains("not available now") ? LinkError.storageNotAvailable(r) : LinkError.storage(r)
    case .Invalid(let r): return LinkError.invalid(r)
    case .Refused(let r): return LinkError.refused(r)
    case .Offline(let r): return LinkError.offline(r)
    case .Timeout(let r): return LinkError.timeout(r)
    case .Rpc(let code, let words, let data): return LinkError.rpc(code: code, words: words, dataJSON: data)
    case .Revoked(let r): return LinkError.revoked(r)
    case .Closed(let r): return LinkError.closed(r)
    case .TamperedCard(let r): return LinkError.tamperedCard(r)
    default: return LinkError.protocolError(String(describing: c))
    }
}
func mapped<T>(_ f: () async throws -> T) async throws -> T {
    do { return try await own(f) } catch { throw linkError(error) }
}
/// What the core answers is taken in the link's own queue: every call goes through here.
func own<T>(_ f: () async throws -> T) async rethrows -> T {
    try await withTaskExecutorPreference(OwnQueue.link) { try await f() }
}

extension MossPhoneCore.PairedComputer {
    var link: LinkComputer { LinkComputer(id: id, name: name, app: app == .moss ? .moss : .code, pairedAt: pairedAt) }
}

final class CoreLinkImpl: CoreLink, @unchecked Sendable {
    let core: PhoneCore
    private let incoming: KeychainItems?
    private let outgoing: KeychainItems?
    init(_ core: PhoneCore, incoming: KeychainItems? = nil, outgoing: KeychainItems? = nil) {
        self.core = core
        self.incoming = incoming
        self.outgoing = outgoing
    }
    func sharePhonePairing(_ id: String) throws {
        guard let outgoing else { return }
        try core.sharePhonePairing(computerId: id, shared: KeychainSecretStorage(outgoing, prefix: "host:\(id):"))
    }
    func sharePhonePairingAgain(_ id: String, replaces: String) throws {
        guard let outgoing else { return }
        do { try core.sharePhonePairingAgain(computerId: id, replaces: replaces, shared: KeychainSecretStorage(outgoing, prefix: "host:\(id):")) } catch { throw linkError(error) }
    }
    func joinPhonePairing(_ id: String, app: LinkApp) async throws -> LinkComputer {
        guard let incoming else { throw PairingError.unreachable }
        let storage = KeychainSecretStorage(incoming, prefix: "host:\(id):")
        return try await mapped { try await core.joinPhonePairing(computerId: id, app: app == .moss ? .moss : .code, shared: storage).link }
    }
    var deviceName: String { core.identity().name }
    var deviceID: String { core.identity().deviceId }
    func samePhone(computerId: String, first: String) throws -> LinkSamePhone {
        do { let s = try core.samePhone(computerId: computerId, first: first); return LinkSamePhone(publicKey: s.publicKey, sig: s.sig) } catch { throw linkError(error) }
    }
    func replacedBy(computerId: String, new: String) throws -> LinkSamePhone {
        do { let s = try core.replacedBy(computerId: computerId, new: new); return LinkSamePhone(publicKey: s.publicKey, sig: s.sig) } catch { throw linkError(error) }
    }
    func keepReplaced(computerId: String, _ said: LinkSamePhone) throws {
        do { try core.keepReplaced(computerId: computerId, said: SamePhone(publicKey: said.publicKey, sig: said.sig)) } catch { throw linkError(error) }
    }
    func pairedComputers() throws -> [LinkComputer] {
        do { return try core.pairedComputers().map(\.link) } catch { throw linkError(error) }
    }
    func beginPairing(qr: String, app: LinkApp) async throws -> PairingLink {
        try await mapped { PairingImpl(try await core.beginPairing(qr: qr, app: app == .moss ? .moss : .code)) }
    }
    func pairAgain(qr: String, app: LinkApp) async throws -> PairingLink {
        try await mapped { PairingImpl(try await core.pairAgain(qr: qr, app: app == .moss ? .moss : .code)) }
    }
    func connect(computerId: String, clientName: String, areas: [String]) async throws -> ConnectionLink {
        try await mapped { ConnectionImpl(try await core.connect(computerId: computerId, options: ConnectOptions(clientName: clientName, areas: areas, callTimeoutMs: 30_000))) }
    }
    func pairedByCode(_ qr: String) throws -> LinkComputer? {
        do { return try core.pairedByCode(qr: qr).map(\.link) } catch { throw linkError(error) }
    }
    func forgetComputer(_ id: String) throws {
        do { try core.forgetComputer(id: id) } catch { throw linkError(error) }
    }
    func shutdown() async { await own { await core.shutdown() } }
}

final class PairingImpl: PairingLink, @unchecked Sendable {
    let p: Pairing
    init(_ p: Pairing) { self.p = p }
    var words: [String] { p.words() }
    var computerName: String { p.computerName() }
    func confirm() async throws -> LinkComputer { try await mapped { try await p.confirm().link } }
    func reject() async { await own { await p.reject() } }
}

// MARK: The core's records onto the screens' models (field for field; an unknown kind keeps its own word or a neutral one)

enum Records {
    static func bot(_ b: MossPhoneCore.Bot) -> MossPhoneKit.Bot {
        let state: MossPhoneKit.BotState? = b.state.map {
            switch $0 {
            case .idle: return .idle
            case .thinking: return .thinking
            case .asleep: return .asleep
            case .paused: return .paused
            case .other: return .idle
            }
        }
        let face = b.face.map { BotFaceSpec(shape: $0.shape, color: $0.color, eyes: $0.eyes, temper: $0.temper, seed: $0.seed, material: $0.material) }
        return MossPhoneKit.Bot(id: b.id, name: b.name, model: b.model, effort: b.effort, face: face, state: state, computer: b.computer, mainSession: b.mainSession, portrait: b.portrait)
    }
    static func worker(_ w: MossPhoneCore.ScreenWorker) -> MossPhoneKit.ScreenWorker { switch w { case .bot(let id): .bot(id); case .session(let id): .session(id) } }
    static func worker(_ w: MossPhoneKit.ScreenWorker) -> MossPhoneCore.ScreenWorker { switch w { case .bot(let id): .bot(id: id); case .session(let id): .session(id: id) } }
    static func work(_ w: MossPhoneCore.ScreenWork) -> MossPhoneKit.ScreenWork {
        let on: MossPhoneKit.ScreenWork.On = switch w.on { case .app: .app; case .screen: .screen; case .browser: .browser }
        var at: CGPoint?
        if let x = w.pointerX, let y = w.pointerY { at = CGPoint(x: x, y: y) }
        return MossPhoneKit.ScreenWork(worker: worker(w.worker), computer: w.computer, on: on, app: w.app, doing: w.doing, picture: w.picture, pointer: at, tab: w.tab, taken: w.taken.map { .init(mine: $0.mine, by: $0.by) })
    }
    static func order(_ o: MossPhoneCore.BotOrder) -> MossPhoneKit.BotOrder { MossPhoneKit.BotOrder(pinned: o.pinned, others: o.others) }
    static func summary(_ s: MossPhoneCore.BotSummary) -> MossPhoneKit.BotSummary {
        let last = s.last.map { l -> MossPhoneKit.BotSummary.Last in
            let from: MossPhoneKit.BotSummary.Last.From
            switch l.from { case .user: from = .user; case .bot: from = .bot; case .note, .other: from = .note }
            return .init(text: l.text, from: from, at: l.at)
        }
        return MossPhoneKit.BotSummary(id: s.id, last: last, unread: s.unread)
    }
    static func session(_ r: MossPhoneCore.SessionRow) -> MossPhoneKit.SessionRow {
        let kind: String
        switch r.kind { case .bot: kind = "bot"; case .sideThread: kind = "side-thread"; case .agent: kind = "agent"; case .coding: kind = "coding"; case .other(let v): kind = v }
        let status: MossPhoneKit.SessionStatus
        switch r.status {
        case .starting: status = .starting
        case .ready: status = .ready
        case .prompting: status = .prompting
        case .cancelling: status = .cancelling
        case .idle, .other: status = .idle
        case .stopped: status = .stopped
        case .failed: status = .failed
        }
        var row = MossPhoneKit.SessionRow(id: r.id, kind: kind, bot: r.bot, parent: r.parent, computer: r.computer, title: r.title, status: status,
                                       startedAt: r.startedAt, updatedAt: r.updatedAt, backend: r.backend, model: r.model, root: r.root, branch: r.branch,
                                       changes: r.changes.map { Int($0) }, needsYou: r.needsYou.map { MossPhoneKit.NeedsYou(cards: Int($0.cards), questions: Int($0.questions)) },
                                       waiting: r.waiting.map { SessionWaiting(tasks: Int($0.tasks), children: Int($0.children), app: $0.app) }, archived: r.archived, pinned: r.pinned,
                                       icon: r.icon, level: r.level,
                                       codingProject: r.projectId.flatMap { id in r.projectName.map { CodingProject(id: id, name: $0) } },
                                       failure: r.failure, sideOf: r.sideOf, placed: r.placed ? true : nil, under: r.under, seen: r.seen, chat: r.chat,
                                       version: r.version.map { ChatVersion(root: $0.root, from: $0.from, at: $0.at, files: $0.files) },
                                       branchOf: r.branchOf, startedBy: r.startedBy,
                                       inputQuestion: r.inputQuestion.map { MossPhoneKit.InputQuestion(seq: $0.seq, start: $0.start, end: $0.end) })
        row.closing = r.closing.map { MossPhoneKit.ClosingCard(id: $0.id, recap: $0.recap, ask: $0.ask, actions: $0.actions) }
        row.label = r.label; row.transcript = r.transcript; row.unread = r.unread ? true : nil
        row.turnTokens = r.turnTokens; row.pinsAt = r.pinsAt
        row.repository = r.repository
        row.pulls = r.pulls?.map { SessionPullLine(number: $0.number, repo: $0.repo, state: $0.state, checks: $0.checks) }
        row.shows = r.shows.map { SessionRequest(n: $0.n, what: $0.what, path: $0.path, url: $0.url, tab: $0.tab) }
        row.many = r.manyAgents.map { AgentGroup(call: $0.call, running: $0.running, finished: $0.finished, tokens: $0.tokens) }
        row.terminals = r.terminals?.map { SessionTab(id: $0.id, title: $0.title, running: $0.running, away: $0.away) }
        return row
    }
    /// A log item as the conversation draws it: its id is the session and its place (the same in a page and live).
    static func item(_ i: MossPhoneCore.SessionItem) -> LinkItem {
        guard case .message(var m) = kind(i), let n = i.note else { return kind(i) }
        m.message = n.message; m.withMessage = n.withMessage
        m.answers(n.replyTo.map { link($0, i.session) })
        m.reaction = n.bot; m.reactions = Dictionary(n.person.map { ($0.piece, $0.emoji) }, uniquingKeysWith: { _, b in b })
        m.edited = n.edited != nil
        return .message(m)
    }
    /// The answered message by the id it has here: the place in its own id is where it was written.
    static func link(_ r: MossPhoneCore.ReplyNote, _ session: String) -> ReplyLink {
        func here(_ id: String) -> String { "\(session)#\(id.dropFirst().prefix { $0 != "-" })" }
        return ReplyLink(id: here(r.message), thread: here(r.thread), said: r.said.map { .init(mine: $0.byPerson, text: $0.text, files: $0.files, takenBack: $0.takenBack) }, on: r.on.map { .init(piece: $0.piece, words: $0.words) })
    }
    private static func kind(_ i: MossPhoneCore.SessionItem) -> LinkItem {
        if let action = i.action {
            let mark: WorkStep.Mark?
            switch action.work {
            case .longLabel: mark = .longLabel
            case .starting: mark = .starting
            case .started(let session): mark = .started(session)
            case .stopped: mark = .stopped
            case .unsent: mark = .unsent
            case nil: mark = nil
            }
            let step = WorkStep(call: action.callId, name: action.name, failed: action.failed, mark: mark, edited: action.edited, sends: action.sends, summary: action.summary)
            if action.page {
                var m = ChatMessage(id: i.id, role: .agent, text: "", at: i.at)
                m.page = MossPhoneKit.SentPage(call: action.callId, from: "")
                m.step = step
                return .drew(m)
            }
            var row = ChatMessage(id: i.id, role: .note, text: "", at: i.at)
            row.step = step
            return .toolActivity(callId: action.callId, icon: action.name.map { MossIcon.tool(named: $0) }, row: row)
        }
        func m(_ role: MessageRole, _ text: String) -> LinkItem {
            text.isEmpty ? .other : .message(ChatMessage(id: i.id, role: role, text: text, at: i.at))
        }
        switch i.kind {
        case .sessionProposal(let proposal, let state, let title, let task, let root, let worktree, let session, let conversation):
            var row = ChatMessage(id: i.id, role: .note, text: "", at: i.at)
            row.proposal = WorkProposal(id: proposal, state: state, title: title, task: task, root: root, session: session, worktree: worktree, conversation: conversation)
            return .message(row)
        case .user(let text, _, let answers, let disposition, let files):
            guard !text.isEmpty || !files.isEmpty else { return .other }
            // A message that arrived `queued` waits for the next turn; later events change that (the client's `DeliveryTracker`).
            return .message(ChatMessage(id: i.id, role: .user, text: text, at: i.at, answersQuestion: answers, delivery: disposition == .queued ? .queued : nil, files: files.map(replyFile)))
        case .assistant(let text, let files, let page):
            let mapped = files.map(replyFile)
            if text.isEmpty && mapped.isEmpty && page == nil { return .other }
            var message = ChatMessage(id: i.id, role: .agent, text: text, at: i.at, files: mapped)
            message.page = page.map { MossPhoneKit.SentPage(call: $0.call, from: $0.from) }
            return .message(message)
        case .replyFiles(let files, let caption):
            let mapped = files.map(replyFile)
            guard !mapped.isEmpty else { return .other }
            return .message(ChatMessage(id: i.id, role: .agent, text: "", at: i.at, files: mapped, replyCaption: caption))
        // An agent's message names the agent (its backend isn't in the event: the plain name); its end says how it ended.
        case .agent(let agent, let text): return AgentReport.message(id: i.id, backend: nil, text: text, at: i.at, agent: agent).map { .message($0) } ?? .other
        case .agentFinished(let agent, let backend, let end, let text): return .message(AgentReport.finished(id: i.id, backend: backend, end: agentEnd(end), text: text, at: i.at, agent: agent))
        case .fromBot(let bot, let text):
            return .message(.report(id: i.id, title: bot.map { "From bot \($0)" } ?? "From another bot", text: text, at: i.at))
        case .fromSession(let session, let text):
            return .message(.report(id: i.id, title: session.map { "From session \($0)" } ?? "From another session", text: text, at: i.at, session: session))
        case .fromPlugin(let text): return text.isEmpty ? .other : .message(.fromPlugin(id: i.id, text: text, at: i.at))
        case .turnError(let text, let shorten, let details, let code):
            var note = ChatMessage.turnError(id: i.id, text: text, at: i.at)
            note.shortenChat = shorten
            note.failureDetails = details
            note.failureCode = code
            return .message(note)
        case .warning(let warning, let text, let told):
            var note = ChatMessage.warning(Self.warning(warning), id: i.id, text: text, at: i.at)
            note.told = told.map(Self.told)
            return .message(note)
        // A command that waited for the person carries its outcome: the conversation says it in the person's words; the words stay for a note it can't read.
        case .savedSecret(let name): return .message(ChatMessage.receipt(id: i.id, name: name, at: i.at))
        case .note(let label, let text, let approval, let told):
            guard let a = approval else {
                guard !text.isEmpty else { return .other }
                var note = ChatMessage.note(id: i.id, label: label, text: text, at: i.at)
                note.reportOf = i.reportOf
                note.told = told.map(Self.told)
                return .message(note)
            }
            return .message(ChatMessage(id: i.id, role: .note, text: text, at: i.at, approval: Self.approval(a)))
        case .turnEnded(let reason):
            if reason == "error" {
                var note = ChatMessage(id: i.id, role: .note, text: "The turn ended with an error.", at: i.at)
                note.failedTurn = true
                return .turnFailed(note)
            }
            // Ended by the person's Stop: the "Interrupted" note.
            return reason == "aborted" ? .turnAborted(.interrupted(id: i.id, at: i.at)) : .turnEnded
        case .turnStarted(let messages, let tellsSent): return .turnStarted(messages: messages, at: i.at, tellsSent: tellsSent)
        // A coding session's quiet lines, and what they go by (`QuietLines`).
        case .connectionProblem: return .message(.quiet(.connection, id: i.id, at: i.at))
        case .compacted(let tokens): return .message(.quiet(.compacted(tokens: tokens.flatMap { Int64(exactly: $0) }), id: i.id, at: i.at))
        case .taskEnded(let task, let title, let end):
            let how: FinishedTask.End
            switch end { case .completed: how = .completed; case .failed: how = .failed; case .stopped: how = .stopped }
            return .message(.quiet(.ended(FinishedTask(title: title, end: how), task: task), id: i.id, at: i.at))
        case .retrying(let attempt, let most, let wait): return .retrying(TurnRetry(attempt: Int(attempt), most: Int(most), wait: Int64(clamping: wait)))
        case .turnStep(let text, let told): return .turnStep(text, told: told.map(Records.told))
        case .replyBubble(let text, let first, let to): return .replyBubble(text, first: first, answers: to.map { link($0, i.session) })
        case .messageDelivery(let messages, let state, let why):
            let change: DeliveryChange
            switch state { case .taken: change = .taken; case .waiting: change = .waiting; case .notDelivered: change = .notDelivered; case .takenBack: change = .takenBack }
            return .delivery(messages: messages, change: change, why: why)
        case .agentOpened(let agent, let backend, _, let title): return .message(AgentReport.opened(id: i.id, session: agent, backend: backend, title: title, at: i.at))
        // A bot's agent start the engine refused: one line, naming the backend as the phone names agents.
        case .agentStartRefused(let backend, let reason): return .message(AgentReport.notStarted(id: i.id, backend: backend, reason: reason, at: i.at))
        case .questionAsked(let q):
            // Where it was asked, as asked: every question of the call.
            guard let first = q.questions.first else { return .other }
            // (Only drawn, never sent back: a hidden character reads as its escape. The answer's own key stays as it came, `question(_:)`.)
            return .message(ChatMessage(id: i.id, role: .question, text: Sealed.visible(first.question), at: i.at,
                                        question: AskedQuestion(callId: q.callId, parts: q.questions.map {
                                            AskedQuestion.Part(header: $0.header, text: Sealed.visible($0.question), options: $0.options.map(\.label), multi: $0.multiSelect, plan: $0.plan)
                                        })))
        case .questionResolved(let callId, _, _, _, _, let end, let answers):
            // How it closed is the core's decision (`QuestionEnd`), the same for every app.
            let state: AskedQuestion.State
            switch end {
            case .answered: state = .answered
            case .answeredByPlugin(let plugin): state = .answeredByPlugin(plugin)
            case .skipped: state = .skipped
            case .ended: state = .withdrawn
            case .engineStopped: state = .engineStopped
            case .closed: state = .closed
            }
            // Its question reads as where it was asked (above), so its answer is found under it.
            return .questionResolved(callId: callId, state: state, answers: answers.map { a in .init(question: Sealed.visible(a.question), answer: [a.answer, a.note].compactMap { $0 }.joined(separator: "\n")) })
        // A reasoning block: one row by its block id, live and closed alike (a live event's seq is not its own place).
        case .thinking(let blockId, let live, let title, let text, let hidden, let truncated, let durationMs):
            return .message(ChatMessage(id: ThinkingBlock.messageID(session: i.session, block: blockId), role: .thinking, text: "", at: i.at,
                                        thinking: ThinkingBlock(blockId: blockId, live: live, title: title, text: text, hidden: hidden, truncated: truncated, durationMs: durationMs)))
        case .messageChanged(_, let of, let text): return .corrected(of: of, text: text)
        case .messageReaction(_, let of, let byPerson, let piece, let emoji): return .reacted(of: of, mine: byPerson, piece: piece, emoji: emoji)
        case .messageGone(let byPerson):
            var m = ChatMessage(id: i.id, role: byPerson ? .user : .agent, text: "", at: i.at)
            m.takeBack()
            return .message(m)
        case .other(let name): return name == "assistant_delta" ? .answering : .other
        }
    }
    /// One file a reply showed, as the phone draws it: no path ever crosses.
    static func replyFile(_ f: MossPhoneCore.ReplyFile) -> MossPhoneKit.ChatReplyFile {
        MossPhoneKit.ChatReplyFile(n: Int(f.n), name: f.name, picture: f.picture, state: f.state, size: f.size.map { Int64(clamping: $0) }, preview: f.preview, file: f.file, shown: f.width.flatMap { w in f.height.map { CGSize(width: Double(w), height: Double($0)) } }, title: f.title, caption: f.caption)
    }
    static func told(_ t: MossPhoneCore.Told) -> MossPhoneKit.Told {
        MossPhoneKit.Told(key: t.key, names: Dictionary(t.names.map { ($0.name, $0.value) }, uniquingKeysWith: { first, _ in first }))
    }
    static func notice(_ n: MossPhoneCore.Notice) -> MossPhoneKit.EngineNotice {
        var notice = MossPhoneKit.EngineNotice(id: n.id, text: n.text, names: n.names, more: n.more.map { Int(clamping: $0) }, first: n.first, at: n.at, count: Int(clamping: n.count), seen: n.seen)
        notice.warning = n.warning.map(warning)
        notice.said = n.said
        notice.told = n.told.map(told)
        notice.toldSaid = n.toldSaid.map(told)
        return notice
    }
    static func settingValue(_ v: MossPhoneCore.SettingValue) -> MossPhoneKit.SettingValue {
        switch v {
        case .bool(let value): return .bool(value)
        case .number(let value): return .number(value)
        case .text(let value): return .text(value)
        case .null: return .null
        }
    }
    static func coreSettingValue(_ v: MossPhoneKit.SettingValue) -> MossPhoneCore.SettingValue {
        switch v {
        case .bool(let value): return .bool(value: value)
        case .number(let value): return .number(value: value)
        case .text(let value): return .text(value: value)
        case .null: return .null
        }
    }
    static func settingChoice(_ c: MossPhoneCore.SettingChoice) -> MossPhoneKit.SettingChoice {
        MossPhoneKit.SettingChoice(value: settingValue(c.value), title: c.title, confirm: c.confirm, detail: c.detail, off: c.off)
    }
    static func settingsEntry(_ e: MossPhoneCore.SettingsEntry) -> MossPhoneKit.SettingsEntry {
        let change: MossPhoneKit.SettingChange
        switch e.change {
        case .yes: change = .yes
        case .confirm: change = .confirm
        case .here: change = .here
        case .no: change = .no
        }
        let belongs: MossPhoneKit.SettingBelongs
        switch e.belongs {
        case .computer: belongs = .computer
        case .person: belongs = .person
        case .bot(let id): belongs = .bot(id)
        }
        return MossPhoneKit.SettingsEntry(
            id: e.id,
            section: e.section,
            title: e.title,
            help: e.help,
            apps: e.apps,
            kind: e.kind,
            choices: e.choices?.map(settingChoice),
            choicesFrom: e.choicesFrom,
            min: e.min,
            max: e.max,
            value: e.value.map(settingValue),
            set: e.set,
            belongs: belongs,
            hereLine: e.hereLine,
            change: change,
            asOf: e.asOf, downloadBytes: e.downloadBytes
        )
    }
    static func settingsComputer(_ l: MossPhoneCore.SettingsComputerList) -> MossPhoneKit.SettingsComputerList {
        MossPhoneKit.SettingsComputerList(
            computer: l.computer,
            device: l.device,
            isSelf: l.isSelf,
            online: l.online,
            older: l.older,
            asOf: l.asOf,
            entries: l.entries.map(settingsEntry)
        )
    }
    static func page(_ p: MossPhoneCore.MessagePage) -> LinkPage { LinkPage(session: p.session, items: p.items.map { ($0.seq, item($0)) }, hasMore: p.hasMore) }
    static func approval(_ a: MossPhoneCore.CommandApproval) -> MossPhoneKit.CommandApproval {
        let outcome: MossPhoneKit.CommandApproval.Outcome
        switch a.outcome {
        case .allowed: outcome = .allowed
        case .declined: outcome = .declined
        case .running: outcome = .running
        case .finished: outcome = .finished
        case .stopped: outcome = .stopped
        case .timedOut: outcome = .timedOut
        case .cutOff: outcome = .cutOff
        case .notRun: outcome = .notRun
        case .lapsed: outcome = .lapsed
        case .other(let value): outcome = .other(value)
        }
        return MossPhoneKit.CommandApproval(outcome: outcome, exitCode: a.exitCode.map { Int($0) }, stoppedBy: a.stoppedBy, command: a.command)
    }
    static func warning(_ w: MossPhoneCore.WarningKind) -> ChatMessage.Warning {
        switch w {
        case .waitingForInternet: return .internet
        case .localModel: return .localModel
        case .waitingForAllowance: return .allowance
        case .plan: return .plan
        case .modelEnded: return .modelEnded
        }
    }

    static func agentEnd(_ e: MossPhoneCore.AgentEnd) -> MossPhoneKit.AgentEnd {
        switch e {
        case .endTurn: return .finished
        case .stopped, .cancelled: return .stopped
        case .refusal: return .declined
        case .stalled: return .stalled
        case .signIn: return .signIn
        case .crashed: return .crashed
        case .error: return .failed
        case .other: return .ended
        }
    }
    static func variant(_ v: MossPhoneCore.VariantOf?) -> ModelVariant? { v.map { ModelVariant(model: $0.model, label: $0.label) } }
    static func choice(_ m: MossPhoneCore.ModelOption) -> ModelChoice { ModelChoice(id: m.id, name: m.name, efforts: m.efforts, variantOf: variant(m.variantOf), shortName: m.shortName, usual: m.usual, endsOn: m.endsOn) }
    static func offers(_ o: MossPhoneCore.ComposerOffers) -> MossPhoneKit.ComposerOffers {
        var offers = MossPhoneKit.ComposerOffers(pictures: o.pictures, commands: o.commands.map { MossPhoneKit.PluginCommand(id: $0.name, title: $0.description) },
                                    efforts: o.efforts, effort: o.effort, models: o.models.map(choice), model: o.model,
                                    files: o.files != nil, fileLimit: o.files?.maxBytes, maxFiles: o.files.map { Int($0.perMessage) },
                                    modes: o.modes.map { MossPhoneKit.ComposerMode(option: $0.option, id: $0.id, name: $0.name, selected: $0.selected) })
        offers.plans = o.plans
        offers.levelNotes = Dictionary(o.levelNotes.map { ($0.level, $0.note) }, uniquingKeysWith: { a, _ in a })
        return offers
    }
    /// A card as the screens draw it, read from its JSON exactly as the core checked it (`CardView.card_json`), every string through
    /// the core's visible-text rule: a field of any shape, an answer of any kind (`Card.read`). Whose it is, as the core read it.
    static func card(_ v: MossPhoneCore.CardView) -> MossPhoneKit.Card? {
        guard var card = MossPhoneKit.Card.read(json: v.cardJson(), hash: v.hash(), clean: { visibleText(text: $0, name: false) }) else { return nil }
        card.bot = v.bot(); card.session = v.session()
        return card
    }
    static func question(_ q: MossPhoneCore.AskQuestion) -> MossPhoneKit.AskQuestion? {
        // Every question of the call, as the desktop's card draws them: they are answered together.
        guard !q.questions.isEmpty else { return nil }
        return MossPhoneKit.AskQuestion(callId: q.callId, questions: q.questions.map { part in
            .init(header: part.header, text: part.question,
                  options: part.options.map { .init(label: $0.label, detail: $0.description, preview: $0.preview) }, multiSelect: part.multiSelect, plan: part.plan)
        }, canSkip: q.canSkip)
    }
}

final class ConnectionImpl: ConnectionLink, @unchecked Sendable {
    let c: Connection
    init(_ c: Connection) { self.c = c }

    static func shown(_ v: MossPhoneCore.CardView) -> ShownCard {
        ShownCard(id: v.id(), hash: v.hash(), card: Records.card(v), bot: v.bot(), session: v.session(), handle: v)
    }

    func attach(session: String, since: UInt64?) async throws -> UInt64 { try await mapped { try await c.attach(session: session, since: since) } }
    func detach(session: String) async throws { try await mapped { try await c.detach(session: session) } }
    func pendingCardIDs() async throws -> [String] { try await mapped { try await c.pendingCardIds() } }
    func cardOutcome(id: String) async throws -> LinkCardOutcome {
        try await mapped { let o = try await c.cardOutcome(id: id); return LinkCardOutcome(outcome: o.outcome, option: o.option) }
    }

    func nextEvent() async -> LinkEvent? {
        guard let e = await c.nextEvent() else { return nil }
        switch e {
        case .connecting: return .connecting
        case .up: return .up
        case .pendingCards(let cards): return .pendingCards(cards.map(Self.shown))
        case .cardRequested(let card): return .cardRequested(Self.shown(card))
        case .cardResolved(let id, let outcome): return .cardResolved(id: id, outcome: outcome)
        case .botChanged(let bot): return .botChanged(Records.bot(bot))
        case .botOrderChanged(let order): return .botOrderChanged(Records.order(order))
        case .botScreenChanged(let bot, _): return .botScreenChanged(bot: bot)
        case .screenWorkChanged(let change): return .screenWorkChanged(Records.worker(change.worker), computer: change.computer, change.now.map(Records.work))
        case .botSummaryChanged(let summary): return .botSummaryChanged(Records.summary(summary))
        case .botRemoved(let id): return .botRemoved(id: id)
        case .sessionChanged(let session): return .sessionChanged(Records.session(session))
        case .sessionRemoved(let id): return .sessionRemoved(id: id)
        case .sessionEvent(let item): return .sessionItem(session: item.session, seq: item.seq, item: Records.item(item))
        case .noticeChanged(let notices, let gone): return .noticeChanged(notices.map(Records.notice), gone: gone)
        case .settingsChanged(let computer, let ids): return .settingsChanged(computer: computer, ids: ids)
        case .tamperedCard: return .tamperedCard
        case .messageDropped: return .messageDropped
        case .notification(let method, let json):
            if method == "core.event", json == #"{"type":"secret_prompts_changed"}"# { return .secretPromptsChanged }
            if method == "core.event", let change = try? JSONDecoder().decode(ActivityChange.self, from: Data(json.utf8)),
               change.type == "activity_changed" { return .activity(change.activity) }
            return .notification(method: method, paramsJSON: json)
        case .down(let reason): return .down(reason: reason)
        case .unpaired: return .unpaired
        case .revoked: return .revoked
        case .lagged: return .lagged
        case .closed: return .closed
        }
    }

    func fetchCard(_ id: String) async throws -> ShownCard { try await mapped { Self.shown(try await c.fetchCard(id: id)) } }

    func answer(_ card: ShownCard, option: String, children: [String]) async throws -> (accepted: Bool, reason: String?) {
        // The core's own object, exactly as it issued it: the client never makes one.
        guard let view = card.handle as? MossPhoneCore.CardView else { throw LinkError.tamperedCard("not a card the core issued") }
        return try await mapped {
            let r = try await c.answerCard(card: view, option: option, children: children)
            return (r.accepted, r.computersReason)
        }
    }

    func sendMessage(session: String, text: String, clientMessageId: String, images: [String], files: [String], wait: Bool) async throws -> UInt64 {
        try await mapped {
            wait ? try await c.sendWaitingMessage(session: session, text: text, clientMessageId: clientMessageId, images: images, files: files)
                : try await c.sendMessage(session: session, text: text, clientMessageId: clientMessageId, images: images, files: files)
        }
    }
    func sendReply(session: String, text: String, clientMessageId: String, images: [String], files: [String], to message: String, on: MossPhoneKit.HeldBubble?) async throws -> UInt64 {
        try await mapped { try await c.sendReply(session: session, text: text, clientMessageId: clientMessageId, images: images, files: files, replyTo: message, on: on.map { .init(piece: $0.piece, words: $0.words) }) }
    }
    func react(session: String, message: String, piece: String, emoji: String?, words: String) async throws {
        try await mapped { try await c.react(session: session, message: message, piece: piece, emoji: emoji, words: words) }
    }
    func openPage(session: String, call: String) async throws -> ConnectorPage {
        try await mapped { let p = try await c.openPage(session: session, call: call); return ConnectorPage(html: p.html, csp: p.csp, maxHeight: CGFloat(p.maxHeight), from: p.from, modes: p.modes) }
    }
    func pageMessage(session: String, call: String, message: String, pressed: Bool) async throws -> ConnectorPageReply {
        try await mapped { let r = try await c.pageMessage(session: session, call: call, message: message, pressed: pressed); return ConnectorPageReply(messages: r.messages, height: r.height.map { CGFloat($0) }, openLink: r.openLink.flatMap(URL.init(string:))) }
    }
    func thread(session: String, message: String) async throws -> LinkPage { try await mapped { Records.page(try await c.thread(session: session, message: message)) } }
    func stageFile(session: String, name: String, data: Data) async throws -> (name: String, path: String) {
        try await mapped { let f = try await c.stageFile(session: session, name: name, data: data); return (f.computersName, f.path) }
    }
    func stageImage(session: String, mediaType: String, data: Data) async throws -> String {
        try await mapped { try await c.stageImage(session: session, mediaType: mediaType, data: data) }
    }
    func filePiece(_ at: FileAt, offset: Int64) async throws -> MossPhoneKit.FilePiece {
        try await mapped {
            let from = UInt64(clamping: offset), p: MossPhoneCore.FilePiece
            switch at {
            case .reply(let session, let seq, let n): p = try await c.replyFilePiece(session: session, seq: UInt64(clamping: seq), n: UInt32(clamping: n), offset: from)
            case .attached(let session, let seq, let file): p = try await c.attachedFilePiece(session: session, seq: UInt64(clamping: seq), file: file, offset: from)
            case .library(let id): p = try await c.libraryPiece(id: id, offset: from)
            }
            return MossPhoneKit.FilePiece(size: Int64(clamping: p.size), bytes: p.bytes, next: p.next.map { Int64(clamping: $0) })
        }
    }
    func library(_ ask: MossPhoneKit.LibraryAsk, cursor: String?) async throws -> MossPhoneKit.LibraryPage {
        try await mapped {
            let page = try await c.libraryList(ask: .init(words: ask.words, kinds: ask.kinds, by: ask.by?.rawValue, bot: ask.bot, sort: ask.sort == .newest ? nil : ask.sort.rawValue,
                                                         session: ask.session, computer: ask.computer, origin: ask.origin), cursor: cursor)
            return Self.libraryPage(page)
        }
    }
    private static func libraryPage(_ page: MossPhoneCore.LibraryPage) -> MossPhoneKit.LibraryPage {
        MossPhoneKit.LibraryPage(items: page.items.map { i in
            MossPhoneKit.LibraryItem(id: i.id, name: i.name, kind: i.kind, at: i.at, size: i.size.map { Int64(clamping: $0) }, on: i.on, off: i.off, of: i.of, session: i.session, chat: i.chat, bot: i.bot, attached: i.attached, own: i.own, kept: i.kept)
        }, next: page.next, asking: page.asking)
    }
    func librarySpace() async throws -> MossPhoneKit.LibrarySpace {
        try await mapped { let s = try await c.librarySpace(); return MossPhoneKit.LibrarySpace(on: s.on, bytes: Int64(clamping: s.bytes), waiting: Int(clamping: s.waiting)) }
    }
    func removeFromLibrary(_ files: [String]) async throws { try await mapped { try await c.libraryRemove(files: files) } }
    func libraryPreview(_ id: String) async throws -> Data? { try await mapped { try await c.libraryPreview(id: id).flatMap { Data(base64Encoded: $0) } } }
    func libraryFiles(_ ids: [String]) async throws -> [MossPhoneKit.KeptFile] {
        try await mapped { try await c.libraryFiles(ids: ids).map { MossPhoneKit.KeptFile(id: $0.id, state: .init(rawValue: $0.state) ?? .none, on: $0.on, size: $0.size.map { Int64(clamping: $0) }) } }
    }

    private struct ActivityChange: Decodable { let type: String; let activity: PhoneActivity }
    private struct ActivityList: Decodable { let activity: [PhoneActivity] }

    private struct MemoryList: Decodable { struct Entry: Decodable { let path: String; let modifiedAt: Double }; let entries: [Entry] }
    private struct MemoryText: Decodable { let text: String }
    /// What a bot remembers, read only.
    func memory(bot: String) async throws -> [BotMemoryFile] {
        let params = String(decoding: try JSONEncoder().encode(["bot": bot]), as: UTF8.self)
        let json = try await mapped { try await c.call(method: "memory.list", paramsJson: params) }
        return try JSONDecoder().decode(MemoryList.self, from: Data(json.utf8)).entries.prefix(500).map { BotMemoryFile(path: $0.path, at: Int64($0.modifiedAt)) }
    }
    func memoryText(bot: String, path: String) async throws -> String {
        let params = String(decoding: try JSONEncoder().encode(["bot": bot, "path": path]), as: UTF8.self)
        let json = try await mapped { try await c.call(method: "memory.read", paramsJson: params) }
        return String(try JSONDecoder().decode(MemoryText.self, from: Data(json.utf8)).text.prefix(100_000))
    }

    // These read-only methods use the core's existing remote call transport.
    func activities(kind: String) async throws -> [PhoneActivity] {
        // Subscribe separately on every connection. Older hosts may reject this
        // area without interrupting the mandatory card and conversation streams.
        _ = try await mapped { try await c.call(method: "events.subscribe", paramsJson: #"{"areas":["activity"]}"#) }
        let params = String(decoding: try JSONEncoder().encode(["kind": kind]), as: UTF8.self)
        let json = try await mapped { try await c.call(method: "activity.list", paramsJson: params) }
        return try JSONDecoder().decode(ActivityList.self, from: Data(json.utf8)).activity
    }

    func routines(bot: String) async throws -> RoutineListing {
        let params = String(decoding: try JSONEncoder().encode(["bot": bot]), as: UTF8.self)
        let json = try await mapped { try await c.call(method: "routine.list", paramsJson: params) }
        return try JSONDecoder().decode(RoutineListing.self, from: Data(json.utf8))
    }

    func bots() async throws -> [MossPhoneKit.Bot] { try await mapped { try await c.bots().map(Records.bot) } }
    func botSummaries() async throws -> [MossPhoneKit.BotSummary] { try await mapped { try await c.botSummaries().map(Records.summary) } }
    func conversation(bot: String, beforeSeq: Int64?, limit: UInt32) async throws -> LinkPage {
        try await mapped { Records.page(try await c.conversation(bot: bot, before: beforeSeq, limit: limit)) }
    }
    func botOrder() async throws -> MossPhoneKit.BotOrder? { try await mapped { try await c.botOrder().map(Records.order) } }
    func setBotOrder(_ order: MossPhoneKit.BotOrder) async throws -> MossPhoneKit.BotOrder? {
        try await mapped { try await c.setBotOrder(order: .init(pinned: order.pinned, others: order.others)).map(Records.order) }
    }
    func markRead(bot: String, at: Int64) async throws { try await mapped { try await c.markRead(bot: bot, at: at) } }
    func markSeen(session: String, upTo: Int64) async throws { try await mapped { try await c.sessionSeen(session: session, upTo: upTo) } }
    func notices() async throws -> [MossPhoneKit.EngineNotice] { try await mapped { try await c.notices().notices.map(Records.notice) } }
    func noticesSeen(id: String?) async throws { try await mapped { _ = try await c.noticesSeen(id: id) } }
    func noticesDismiss(id: String?) async throws { try await mapped { _ = try await c.noticesDismiss(id: id) } }
    func features() -> [String] { c.features() }
    func secretPending() async throws -> [PrivatePrompt] {
        try await mapped {
            try await c.secretPending().map {
                PrivatePrompt(request: $0.request, bot: $0.bot, name: $0.name, purpose: $0.purpose, replacing: $0.replacing)
            }
        }
    }
    func secretRefuse(request: String) async throws -> Bool {
        do { return try await own { try await c.secretRefuse(request: request) } }
        catch { throw PrivateEntryUnavailable() }
    }
    func secretSubmit(request: String, value: String) async throws -> Bool {
        do { return try await own { try await c.secretSubmit(request: request, value: value) } }
        catch { throw PrivateEntryUnavailable() }
    }
    func unlockAbout(card: String) async throws -> MossPhoneKit.UnlockAbout? {
        try await mapped { try await c.unlockAbout(card: card).map { .init(computer: $0.computer, field: $0.field, kept: $0.kept, ask: $0.ask, key: $0.key) } }
    }
    func unlockEnter(card: String, about: MossPhoneKit.UnlockAbout, password: String) async throws -> String? {
        do {
            // An engine from before "Always allow" asks whether it is kept: never, without that answer.
            let r = try await own { try await c.unlockEnter(card: card, about: .init(computer: about.computer, field: about.field, kept: about.kept, ask: about.ask, key: about.key), password: password, keep: false) }
            return r.ok ? nil : r.say ?? "The password wasn’t taken. Try again."
        } catch { throw PrivateEntryUnavailable() }
    }
    func settingsList(computer: String?) async throws -> [MossPhoneKit.SettingsComputerList] {
        try await mapped { try await c.settingsList(computer: computer).map(Records.settingsComputer) }
    }
    func settingsLook() async throws -> [MossPhoneKit.SettingsComputerList] {
        try await mapped { try await c.settingsLook().map(Records.settingsComputer) }
    }
    func settingsChoices(computer: String, list: String) async throws -> MossPhoneKit.SettingChoices {
        try await mapped { let l = try await c.settingsChoices(computer: computer, list: list); return MossPhoneKit.SettingChoices(l.choices.map(Records.settingChoice), more: l.more) }
    }
    func settingsSet(computer: String, id: String, value: MossPhoneKit.SettingValue, confirmed: Bool) async throws -> MossPhoneKit.SettingsEntry {
        try await mapped { Records.settingsEntry(try await c.settingsSet(computer: computer, id: id, value: Records.coreSettingValue(value), confirmed: confirmed)) }
    }
    func hostCall(method: String, params: String) async throws -> String { try await mapped { try await c.call(method: method, paramsJson: params) } }
    func secretSave(name: String, purpose: String, value: String) async throws {
        do { try await own { try await c.secretSave(name: name, purpose: purpose, value: value) } } catch { throw NotSaved() }
    }
    func settingsSecret(computer: String, id: String, value: String?) async throws -> MossPhoneKit.SettingsEntry {
        do { return Records.settingsEntry(try await own { try await c.settingsSecret(computer: computer, id: id, value: value) }) } catch { throw NotSaved() }
    }
    func providerKey(plugin: String, index: Int, key: String) async throws -> Bool {
        do { return try await own { try await c.providerKey(plugin: plugin, index: UInt32(index), key: key) } } catch { throw NotSaved() }
    }
    func providerBrowser(plugin: String, index: Int) async throws -> String? {
        guard let n = UInt32(exactly: index), n < 32 else { throw NotSaved() }
        do { return try await own { try await c.providerBrowser(plugin: plugin, index: n) } } catch { throw NotSaved() }
    }
    func createBot(name: String, model: String?, instructions: String?) async throws -> MossPhoneKit.Bot { try await mapped { Records.bot(try await c.createBot(name: name, model: model, instructions: instructions)) } }
    private struct Links: Decodable { let pairs: [SessionConnection] }
    private struct Computers: Decodable { let computers: [CodeEnvironment] }
    func sessionConnections() async throws -> [SessionConnection] {
        let json = try await mapped { try await c.call(method: "session.links", paramsJson: "{}") }
        return try JSONDecoder().decode(Links.self, from: Data(json.utf8)).pairs
    }
    func readEnvironments() async throws -> LinkGroup {
        try await mapped { let g = try await c.readEnvironments(); return LinkGroup(environments: g.environments.map(\.link), selfOut: g.selfOut, otherApp: g.otherApp) }
    }
    func saySamePhone(_ other: LinkSamePhone) async throws -> Bool {
        try await mapped { try await c.saySamePhone(other: SamePhone(publicKey: other.publicKey, sig: other.sig)) }
    }
    func sayReplaced() async throws { try await mapped { try await c.sayReplaced() } }
    func environmentStates() async throws -> [CodeEnvironment] {
        let json = try await mapped { try await c.call(method: "computer.list", paramsJson: "{}") }
        return try JSONDecoder().decode(Computers.self, from: Data(json.utf8)).computers
    }
    func changes(session: String) async throws -> SessionChanges {
        let params = String(decoding: try JSONEncoder().encode(["id": session]), as: UTF8.self)
        let json = try await mapped { try await c.call(method: "session.diff", paramsJson: params) }
        return try JSONDecoder().decode(SessionChanges.self, from: Data(json.utf8))
    }
    func findFiles(session: String, query: String, mode: String, cursor: String?) async throws -> FolderMatches {
        let result = try await mapped { try await c.findFiles(session: session, query: query, mode: mode, cursor: cursor) }
        let hits = result.hits.map { FolderMatches.Hit(path: $0.path, folder: $0.folder, line: $0.line, text: $0.text) }
        return FolderMatches(hits: hits, next: result.next, cut: result.cut)
    }
    func createFile(name: String, format: String) async throws -> CreatedFile {
        let made = try await mapped { try await c.createLibraryFile(name: name, extension: format) }
        return CreatedFile(id: made.id, name: made.name)
    }
    func files(session: String, path: String, offset: Int) async throws -> SessionFilePage {
        struct Request: Encodable { let id: String; let path: String; let offset: Int }
        let params = String(decoding: try JSONEncoder().encode(Request(id: session, path: path, offset: offset)), as: UTF8.self)
        let json = try await mapped { try await c.call(method: "session.files", paramsJson: params) }
        return try JSONDecoder().decode(SessionFilePage.self, from: Data(json.utf8))
    }
    func options(session: String) async throws -> SessionOptions {
        struct Shown: Decodable { struct View: Decodable { let awake: Bool? }; let session: View }
        struct Name: Decodable {
            let text: String
            init(from decoder: Decoder) throws {
                let c = try decoder.singleValueContainer()
                if let name = try? c.decode(String.self) { text = name }
                else { text = try c.decode([String: String].self)["en"] ?? "" }
            }
        }
        struct Connectors: Decodable {
            struct Page: Decodable { let id, name: String }
            struct Item: Decodable { let plugin: String; let name: Name; let off, needSignIn, canSignIn: Bool?; let pages: [Page]? }
            let items: [Item]?
        }
        let params = String(decoding: try JSONEncoder().encode(["id": session]), as: UTF8.self)
        let shown = try await mapped { try await c.call(method: "session.get", paramsJson: params) }
        let connectors = try await mapped { try await c.call(method: "session.connectors", paramsJson: params) }
        let items = try JSONDecoder().decode(Connectors.self, from: Data(connectors.utf8)).items ?? []
        return SessionOptions(awake: try JSONDecoder().decode(Shown.self, from: Data(shown.utf8)).session.awake == true,
                              connectors: items.map { .init(id: $0.plugin, name: MossPhoneKit.Sealed.visible($0.name.text), on: $0.off != true,
                                                           needsSignIn: $0.needSignIn == true, canSignIn: $0.canSignIn == true,
                                                           pages: ($0.pages ?? []).map { .init(id: $0.id, name: MossPhoneKit.Sealed.visible($0.name)) }) })
    }
    func setOption(session: String, _ change: SessionOption) async throws {
        struct Awake: Encodable { let id: String; let on: Bool }
        struct Plugin: Encodable { let id: String; let plugin: String; let on: Bool }
        let method: String, body: Data
        switch change {
        case .awake(let on): (method, body) = ("session.keepAwake", try JSONEncoder().encode(Awake(id: session, on: on)))
        case .connector(let plugin, let on): (method, body) = ("session.setPlugin", try JSONEncoder().encode(Plugin(id: session, plugin: plugin, on: on)))
        }
        _ = try await mapped { try await c.call(method: method, paramsJson: String(decoding: body, as: UTF8.self)) }
    }
    func deleteCodingSession(_ id: String, confirmed: Bool) async throws -> [String] {
        try await mapped { try await c.deleteCodingSession(session: id, confirmed: confirmed) }
    }
    func organize(session: String, edit: SessionEdit) async throws {
        struct Request: Encodable { let id: String; let edit: SessionEdit }
        let params = String(decoding: try JSONEncoder().encode(Request(id: session, edit: edit)), as: UTF8.self)
        _ = try await mapped { try await c.call(method: "session.organize", paramsJson: params) }
    }
    func sessions() async throws -> [MossPhoneKit.SessionRow] { try await mapped { try await c.sessions().map(Records.session) } }
    func history(session: String, beforeSeq: Int64?, limit: UInt32) async throws -> LinkPage {
        try await mapped { Records.page(try await c.history(session: session, before: beforeSeq, limit: limit)) }
    }
    func stop(session: String) async throws { try await mapped { try await c.stop(session: session) } }
    func setMode(session: String, option: String, mode: String) async throws { try await mapped { try await c.setMode(session: session, option: option, mode: mode) } }
    func setModel(session: String, model: String, effort: String?) async throws { try await mapped { try await c.setModel(session: session, model: model, effort: effort) } }
    func setSessionIcon(session: String, icon: String?) async throws { try await mapped { try await c.setSessionIcon(session: session, icon: icon) } }
    func setSessionLevel(session: String, level: String, confirmed: Bool) async throws -> Bool {
        try await mapped { try await c.setSessionLevel(session: session, level: level, confirmed: confirmed).appliesWhenTurnEnds }
    }
    func composerOffers(session: String) async throws -> MossPhoneKit.ComposerOffers { try await mapped { Records.offers(try await c.composerOffers(session: session)) } }
    func pendingQuestion(session: String) async throws -> MossPhoneKit.AskQuestion? {
        // The questions open in the session, in the order asked (`session.openQuestions`): the newest waits on the composer.
        try await mapped { try await c.openQuestions(session: session).sorted { $0.seq < $1.seq }.last.flatMap(Records.question) }
    }
    func answerQuestion(session: String, callId: String, answers: [String: String]) async throws {
        try await mapped { try await c.answerQuestion(session: session, callId: callId, answers: answers) }
    }
    func skipQuestion(session: String, callId: String) async throws {
        try await mapped { try await c.skipQuestion(session: session, callId: callId) }
    }
    func backends(computer: String?) async throws -> [MossPhoneKit.AgentBackend] {
        try await mapped { try await c.backends(computer: computer).filter(\.userStartable).map { MossPhoneKit.AgentBackend(id: $0.id, name: $0.name, canOrchestrate: $0.canOrchestrate && $0.computers.contains { $0.installed }, branches: $0.branches.flatMap(BranchesFrom.init), sideChats: $0.sideChats) } }
    }
    func startOptions(backend: String, computer: String?) async throws -> MossPhoneKit.BackendOptions {
        try await mapped {
            let o = try await c.startOptions(backend: backend, computer: computer)
            return MossPhoneKit.BackendOptions(backend: o.backend, known: o.known,
                                               models: o.models.map { MossPhoneKit.ModelOption(id: $0.id, name: $0.name, efforts: $0.efforts, defaultEffort: $0.defaultEffort, variantOf: Records.variant($0.variantOf), endsOn: $0.endsOn) },
                                               defaultModel: o.defaultModel, defaultEffort: o.defaultEffort)
        }
    }
    func recentStart() async throws -> MossPhoneKit.RecentStart {
        try await mapped {
            let r = try await c.recentStart()
            let choice = { (x: StartChoice) in MossPhoneKit.RecentStart.Choice(backend: x.backend, model: x.model, effort: x.effort) }
            return MossPhoneKit.RecentStart(last: r.last.map(choice), byBackend: r.byBackend.map(choice), roots: r.roots.map(\.root))
        }
    }
    func startSession(_ r: MossPhoneKit.StartRequest) async throws -> String {
        let made = try await mapped {
            let start = MossPhoneCore.StartRequest(backend: r.backend, computer: r.computer, root: r.root, model: r.model, effort: r.effort, prompt: nil, chat: r.chat, worktree: r.worktree, base: r.base)
            if let name = r.projectName { return try await c.startProject(request: start, name: name) }
            return try await c.startSession(request: start)
        }
        if let words = made.note { throw StartedElsewhere(session: made.session, words: words) }
        return made.session
    }
    func finishProject(session: String) async throws {
        try await mapped { try await c.finishProject(session: session) }
    }
    func models(session: String?) async throws -> NewBotOptions {
        try await mapped {
            let l = try await c.models(session: session)
            return NewBotOptions(models: l.models.filter(\.signedIn).map { ModelChoice(id: $0.id, name: $0.name, efforts: $0.efforts, variantOf: Records.variant($0.variantOf), endsOn: $0.endsOn) }, defaultModel: l.defaultModel)
        }
    }
    func runCommand(name: String) async throws { try await mapped { try await c.runCommand(name: name) } }
    func nextPhoneItem() async -> PhoneLinkItem? {
        switch await c.nextPhoneItem() {
        case .request(let json): return .request(json)
        case .streamEnded: return .streamEnded
        case nil: return nil
        }
    }
    func sendPhoneMessage(_ json: String) throws { do { try c.sendPhoneMessage(json: json) } catch { throw linkError(error) } }
    func watchable(on: String?) async throws -> [MossPhoneKit.ViewableTab] { try await mapped { try await c.watchable(on: on).map(Records.tab) } }
    func watchTab(id: String, maxKbps: Int?, on: String?) async throws -> TabWatching {
        try await mapped { TabWatchImpl(try await c.watchTab(tab: id, maxKbps: maxKbps.map { UInt32(max(0, $0)) }, on: on)) }
    }
    func botScreen(bot: String, after: UInt64?, on: String?) async throws -> MossPhoneKit.BotScreenNow? {
        try await mapped {
            let r = try await c.botScreen(bot: bot, after: after, on: on)
            guard let n = r.now else { return nil }
            var at: CGPoint?
            if let x = n.pointerX, let y = n.pointerY { at = CGPoint(x: x, y: y) }
            return MossPhoneKit.BotScreenNow(whole: n.whole, app: n.app, doing: n.doing, number: r.picture?.number ?? n.picture, picture: r.picture.map { Data($0.jpeg) }, pointer: at, taken: n.taken)
        }
    }
    func giveBackScreen(_ worker: MossPhoneKit.ScreenWorker, on: String?) async throws { try await mapped { try await c.giveBackScreen(worker: Records.worker(worker), on: on) } }
    func screenWorks() async throws -> [MossPhoneKit.ScreenWork] { try await mapped { try await c.screenWorks().map(Records.work) } }
    func screenWork(_ worker: MossPhoneKit.ScreenWorker, after: UInt64?, on: String?) async throws -> (now: MossPhoneKit.ScreenWork, picture: ScreenPicture?)? {
        try await mapped {
            let r = try await c.screenWork(worker: Records.worker(worker), after: after, on: on)
            return r.now.map { (Records.work($0), r.picture.map { ScreenPicture(number: $0.number, jpeg: Data($0.jpeg)) }) }
        }
    }
    func screenDisplays(on: String?) async throws -> ComputerDisplays {
        try await mapped {
            let r = try await c.screenDisplays(on: on)
            let os = r.os.flatMap(ComputerOs.init(rawValue:))
            return ComputerDisplays(displays: r.displays.map { Records.display($0, os: os) }, reason: r.computersReason, away: r.away)
        }
    }
    func watchScreen(display: UInt32, maxKbps: Int?, codecs: [ScreenCodec], on: String?) async throws -> ScreenWatching {
        try await mapped { ScreenWatchImpl(try await c.watchScreen(display: display, maxKbps: maxKbps.map { UInt32(max(0, $0)) }, codecs: codecs.map(\.rawValue), on: on)) }
    }

    func state() -> MossEngineClient.LinkState {
        switch c.state() {
        case .connecting: return .connecting
        case .up: return .up
        case .down: return .down
        case .unpaired: return .unpaired
        case .revoked: return .revoked
        case .closed: return .closed
        }
    }
    func networkChanged() { c.networkChanged() }
    func reach() -> LinkReach {
        switch c.reach() {
        case .up: return .up
        case .trying: return .trying
        case .cantReach: return .cantReach
        case .notPaired, .removed: return .notPaired
        }
    }
    func tryAgain() { c.tryAgain() }
    func inFront(_ front: Bool) { c.inFront(front: front) }
    func takeLog() -> [String] { c.takeLog() }
    func disconnect() { c.disconnect() }
}

// MARK: Watching a tab

extension Records {
    static func tab(_ t: MossPhoneCore.WatchableTab) -> MossPhoneKit.ViewableTab {
        let owner: MossPhoneKit.ViewableTab.Owner
        switch t.owner {
        case .bot(let id): owner = .bot(id)
        case .session(let id): owner = .session(id)
        case .plugin, .user, .other: owner = .other
        }
        return MossPhoneKit.ViewableTab(id: t.id, computer: t.computer, owner: owner, title: t.title, url: t.url, width: Int(t.width), height: Int(t.height), heldByUser: t.heldByUser, icon: t.icon)
    }
}

// What a watch brings is taken by the screens themselves, many times a second: `@concurrent`, so never on the main thread, and beside the link's queue.

/// The core's `TabWatch`, in the screens' terms: its frames, acknowledged by the screen, one to one.
final class TabWatchImpl: TabWatching, @unchecked Sendable {
    let w: TabWatch
    init(_ w: TabWatch) { self.w = w }
    @concurrent func nextPiece() async -> TabPiece? {
        guard let f = await w.nextFrame() else { return nil }
        return Records.piece(f)
    }
    func ack(timestamp: Int64) { try? w.ack(timestampUs: timestamp) }
    func requestKeyframe() { w.requestKeyframe() }
    var relayed: Bool { w.relayed() }
    var stream: String { w.stream() }
    func take() async throws { try await mapped { try await w.take() } }
    func giveBack() async throws { try await mapped { try await w.giveBack() } }
    func sendInput(_ event: MossPhoneKit.TabInput) throws {
        let core: MossPhoneCore.TabInput
        switch event {
        case .mouse(let action, let x, let y, let clicks):
            let a: MouseAction
            switch action { case .down: a = .down; case .up: a = .up; case .move: a = .move; case .enter: a = .enter; case .leave: a = .leave }
            core = .mouse(action: a, x: x, y: y, button: (action == .down || action == .up) ? .left : nil, clicks: clicks.map { UInt8(clamping: $0) }, modifiers: [])
        case .wheel(let x, let y, let dx, let dy):
            core = .wheel(x: x, y: y, dx: dx, dy: dy)
        case .key(let action, let key):
            let a: KeyAction
            switch action { case .down: a = .down; case .up: a = .up; case .char: a = .char }
            core = .key(action: a, key: key, code: key, modifiers: [])
        case .ime(let text):
            core = .ime(text: text)
        }
        do { try w.sendInput(event: core) } catch { throw linkError(error) }
    }
    func stop() { w.stop() }
}

// MARK: Watching a display

extension Records {
    static func display(_ d: MossPhoneCore.ScreenDisplay, os: ComputerOs? = nil) -> ComputerDisplay {
        ComputerDisplay(id: d.id, x: d.x, y: d.y, width: d.width, height: d.height, pixelWidth: Int(d.pixelWidth), pixelHeight: Int(d.pixelHeight), scale: d.scale, main: d.main, os: os)
    }
    /// The core's frame, in the screens' terms (a screen watch brings the same pieces a tab watch does).
    static func piece(_ f: TabFrame) -> TabPiece {
        switch f {
        case .config(let codec, let width, let height, let codecString):
            let c: TabVideoCodec
            switch codec { case .h264: c = .h264; case .hevc: c = .hevc; case .vp8: c = .vp8; case .jpeg: c = .jpeg }
            return .config(codec: c, width: Int(width), height: Int(height), codecString: codecString)
        case .frame(let key, let timestampUs, let data):
            return .frame(key: key, timestamp: timestampUs, data: data)
        case .inputFailed(let message, let code):
            return .inputFailed(message: message, code: code)
        case .ended(let reason, let message):
            let r: TabEndReason
            switch reason { case .stopped: r = .stopped; case .closed: r = .closed; case .failed: r = .failed; case .linkLost: r = .linkLost; case .broken: r = .broken }
            return .ended(reason: r, message: message)
        }
    }
}

/// The core's `ScreenWatch`, in the screens' terms: its frames acknowledged one to one, the person's input as the
/// protocol's JSON lines, the computer's pointer.
final class ScreenWatchImpl: ScreenWatching, @unchecked Sendable {
    let w: ScreenWatch
    init(_ w: ScreenWatch) { self.w = w }
    @concurrent func nextPiece() async -> TabPiece? {
        guard let f = await w.nextFrame() else { return nil }
        return Records.piece(f)
    }
    var relayed: Bool { w.relayed() }
    func ack(timestamp: Int64) { try? w.ack(timestampUs: timestamp) }
    func requestKeyframe() { w.requestKeyframe() }
    func nameCodecs(_ codecs: [ScreenCodec]) async throws { try await mapped { try await w.nameCodecs(codecs: codecs.map(\.rawValue)) } }
    func takeFrom(_ worker: MossPhoneKit.ScreenWorker) async throws { try await mapped { try await w.takeFrom(worker: Records.worker(worker)) } }
    var canControl: Bool { w.canControl() }
    func sendInput(_ input: ScreenInput) throws {
        do { try w.sendInput(json: input.json) } catch { throw linkError(error) }
    }
    @concurrent func nextCursorEvent() async -> ScreenCursorEvent? {
        switch await w.nextControlEvent() {
        case .cursor(let x, let y, let shapeId): return .cursor(x: x, y: y, shapeId: shapeId)
        case .cursorShape(let shapeId, let png, let hotspotX, let hotspotY): return .shape(id: shapeId, png: png, hotspot: CGPoint(x: hotspotX, y: hotspotY))
        case .sharpCursorShape(let shapeId, let png, let scale, let hotspotX, let hotspotY): return .shape(id: shapeId, png: png, hotspot: CGPoint(x: hotspotX, y: hotspotY), scale: scale)
        case .notice(let text): return .notice(text)
        case .briefNotice(let text): return .notice(text, brief: true)
        case .session(let sound, let clip, let path, let limit, let locked, let otherUser, let soundFrom):
            let offer = soundFrom.map { ScreenSoundOffer(apps: $0.apps.map { SoundingApp(id: $0.app, name: $0.name) }, gone: $0.gone) }
            return .session(ScreenSession(sound: sound, clip: clip, path: path.flatMap(ScreenPath.init), limit: limit.flatMap(ScreenLimit.init), locked: locked, otherUser: otherUser, soundFrom: offer))
        case .mark(let id, let atUs): return .mark(id: id, at: atUs)
        case .copiedText(let text): return .copied(.text(text))
        case .copiedPicture(let png): return .copied(.picture(png))
        case nil: return nil
        }
    }
    @concurrent func nextSound() async -> Data? { await w.nextSound()?.opus }
    func setSound(_ on: Bool) { try? w.setSound(on: on) }
    func hear(_ app: String?) { try? w.hear(app: app) }
    func takeCopies() { try? w.takeCopies() }
    func paste(_ clip: ScreenClip) throws {
        do {
            switch clip {
            case .text(let text): try w.pasteText(text: text)
            case .picture(let png): try w.pastePicture(png: png)
            }
        } catch CoreError.Refused(let words) { throw ScreenRefused(words: words) } catch { throw linkError(error) }
    }
    func mark(_ id: UInt32) { try? w.mark(id: id) }
    func report(_ n: ScreenNumbers) {
        try? w.report(fps: n.fps, width: UInt32(clamping: n.width), height: UInt32(clamping: n.height), delayMs: n.delayMs, decodeMs: n.decodeMs)
    }
    func stop() { w.stop() }
}

/// The real client of one phone app, over the core and the Keychain.
public enum MossEngine {
    /// The Keychain service the apps keep the core's items under (each app in its own access group).
    public static let service = "com.waifucave.moss.phone"

    /// `relays: false` dials only the addresses the pairing gave (tests on one machine).
    public static func client(app: MossPhoneKit.PhoneApp, service: String = MossEngine.service, enrollmentService: String? = nil, deviceName: String? = nil, relays: Bool = true, phoneBrowser: PhoneBrowserBackend? = nil) -> CoreEngineClient {
        let items = KeychainItems(service: service)
        let name = deviceName ?? "iPhone"
        let indexKey = "hosts"
        // Keep private host slots in the default group. Only the other app's one-use grant goes in this group.
        let group = Bundle.main.object(forInfoDictionaryKey: "MossPairingGroup") as? String
        let base = (enrollmentService ?? service) + ".enrollment."
        let incoming = group.map { KeychainItems(service: base + (app == .moss ? "moss" : "code"), group: $0) }
        let outgoing = group.map { KeychainItems(service: base + (app == .moss ? "code" : "moss"), group: $0) }
        var factory = CoreFactory(
            makeForPrefix: { prefix in
                do {
                    let core = try PhoneCore(storage: KeychainSecretStorage(items, prefix: prefix), config: CoreConfig(deviceName: name, holder: .keychain, os: .ios, relay: relays ? .default : .disabled, bindAddr: nil))
                    // The files on this phone the person's agents may use: one folder, the MOSS app's.
                    if app == .moss { core.serveFolder(folder: PhoneFolder(root: MossFolder.root.path(percentEncoded: false), uploads: MossFolder.arriving.path(percentEncoded: false), hidden: MossFolder.systems)) }
                    return CoreLinkImpl(core, incoming: incoming, outgoing: outgoing)
                } catch { throw linkError(error) }
            },
            wipePrefix: { prefix in
                try mappedKeychain {
                    try items.deleteMatching { itemName in
                        if prefix.isEmpty {
                            return itemName != indexKey && !itemName.hasPrefix("host:")
                        }
                        return itemName.hasPrefix(prefix)
                    }
                }
            },
            wipeStore: { try mappedKeychain { try items.deleteAll() } },
            loadIndex: { try mappedKeychain { try items.load(indexKey) } },
            saveIndex: { data in try mappedKeychain { try items.save(indexKey, data) } },
            deleteIndex: { try mappedKeychain { try items.delete(indexKey) } },
            // The engine's one rule for a computer's text drawn outside a typed field (a card's sealed text).
            visible: { visibleText(text: $0, name: false) },
            visibleName: { visibleText(text: $0, name: true) }
        )
        factory.environmentOfCode = { try? MossPhoneCore.environmentOfCode(qr: $0) }
        factory.invitations = {
            try (incoming?.names() ?? []).compactMap { name -> String? in
                let parts = name.split(separator: ":")
                guard parts.count == 3, parts[0] == "host", parts[2] == "phone-app-grant-v1",
                      parts[1].count == 32, parts[1].allSatisfy({ "abcdefghijklmnopqrstuvwxyz234567".contains($0) }) else { return nil }
                return String(parts[1])
            }
        }
        factory.holdsPairing = { prefix in (try? items.names().contains(prefix + "computers")) == true }
        factory.withdrawInvitation = { id in
            try outgoing?.delete("host:\(id):phone-app-grant-v1")
        }
        return CoreEngineClient(factory: factory, app: app, phoneBrowser: phoneBrowser, phoneName: name)
    }
}
