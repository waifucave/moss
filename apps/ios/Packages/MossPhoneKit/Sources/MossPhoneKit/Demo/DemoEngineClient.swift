import Foundation

/// The demo's engine: made-up bots and sessions in memory (`DemoContent`), gone when the demo is left. It has no link, no key and no store, and holds nothing
/// of the real client, so a pairing can't be made, seen or changed from here. What it doesn't have answers as an environment that doesn't offer it.
actor DemoEngineClient: EngineClient {
    struct NotInDemo: Error {}
    private let content: DemoContent
    private let computer: PairedComputer
    /// Unpairing in the demo's Settings leaves the demo.
    private let leave: @Sendable () -> Void
    /// How long an answer takes.
    private let pace: Duration
    private var botList: [Bot]
    private var rows: [SessionRow]
    private var said: [String: [ChatMessage]] = [:]
    private var unread: Set<String>
    private var asking: [String: (card: Card, asks: DemoContent.Asks)] = [:]
    private var keys: [(prompt: PrivatePrompt, key: DemoContent.Key, session: String)] = []
    /// What the bots may do without asking: one of a bot's two levels.
    private var level = "ask-risky"
    private var working: [String: Task<Void, Never>] = [:]
    private var listeners: [UUID: AsyncStream<EngineEvent>.Continuation] = [:]
    private var count = 0

    init(content: DemoContent = .read(), pace: Duration = .milliseconds(1600), leave: @escaping @Sendable () -> Void = {}) {
        self.content = content; self.pace = pace; self.leave = leave
        let now = Self.now()
        computer = PairedComputer(id: "demo", name: content.environment, deviceName: phoneText("Phone"))
        botList = content.bots.map { Bot(id: $0.id, name: $0.name, face: $0.face, state: .idle, computer: content.environment, mainSession: "s-" + $0.id) }
        rows = content.sessions.map {
            SessionRow(id: $0.id, computer: content.environment, title: $0.title, status: .idle, startedAt: now - ($0.ago + 60) * 60_000, updatedAt: now - $0.ago * 60_000,
                       backend: "moss-code", model: "demo", root: $0.root, level: "ask-risky", chat: $0.chat == true)
        }
        unread = Set(content.bots.filter { $0.unread == true }.map(\.id))
        func messages(_ id: String, _ all: [DemoContent.Said], _ other: MessageRole) -> [ChatMessage] {
            all.enumerated().map { ChatMessage(id: "\(id)#\($0.offset)", role: $0.element.me == true ? .user : other, text: $0.element.text, at: now - $0.element.ago * 60_000) }
        }
        for b in content.bots {
            said["s-" + b.id] = messages(b.id, b.messages, .bot).map { var m = $0; m.message = m.id; return m }
        }
        for s in content.sessions { said[s.id] = messages(s.id, s.messages, .agent) }
    }

    private static func now() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000) }
    private func emit(_ e: EngineEvent) { for l in listeners.values { l.yield(e) } }
    private func bot(of session: String) -> Bot? { botList.first { $0.mainSession == session } }
    private func summary(_ b: Bot) -> BotSummary {
        BotSummary(id: b.id, last: said[b.mainSession]?.last.map { .init(text: $0.text, from: $0.role == .user ? .user : .bot, at: $0.at) }, unread: unread.contains(b.id))
    }
    private func change(_ session: String, _ edit: (inout SessionRow) -> Void) {
        guard let i = rows.firstIndex(where: { $0.id == session }) else { return }
        edit(&rows[i]); rows[i].updatedAt = Self.now()
        emit(.sessionChanged(rows[i]))
    }

    // MARK: The environment

    var pairedComputer: PairedComputer? { computer }
    func connectionState() -> ConnectionState { .connected }
    func beginPairing(code: String) throws -> PairingProposal { throw PairingError.unreachable }
    func confirmPairing(_ proposal: PairingProposal) throws -> PairedComputer { throw PairingError.unreachable }
    func cancelPairing(_ proposal: PairingProposal) {}
    func unpair() { leave() }
    func environmentStates() -> [CodeEnvironment] { [CodeEnvironment(name: content.environment, state: "online")] }
    /// The phone's own pages of Settings are the demo's too; of an environment's, the bots' level.
    func settingsList(computer: String?) -> [SettingsComputerList] {
        [SettingsComputerList(computer: content.environment, device: "demo", isSelf: true, online: true, entries: [levelEntry])]
    }
    private static let levelID = "computer.level"
    private var levelEntry: SettingsEntry {
        SettingsEntry(id: Self.levelID, section: "levels", title: "Approval level", help: "What bots and agents on this environment may do without asking you.",
                      apps: ["moss"], kind: "choice",
                      choices: [SettingChoice(value: .text("ask-risky"), title: "Ask if risky"), SettingChoice(value: .text("automatic"), title: "Fully automatic", confirm: true)],
                      value: .text(level), change: .confirm, asOf: Self.now())
    }
    func settingsSet(computer: String, id: String, value: SettingValue, confirmed: Bool) throws -> SettingsEntry {
        guard id == Self.levelID, case .text(let next) = value, ["ask-risky", "automatic"].contains(next) else { throw NotInDemo() }
        guard confirmed || next != "automatic" || level == next else { throw SettingsRefused(words: "Confirm this change first.") }
        level = next
        emit(.settingsChanged(computer: content.environment, ids: [id]))
        return levelEntry
    }
    // A listener can own a model which itself owns this client. Close the streams
    // when the visit ends, including when a pairing link closes the cover.
    private var ended = false
    func endVisit() {
        ended = true
        for task in working.values { task.cancel() }
        working.removeAll()
        for listener in listeners.values { listener.finish() }
        listeners.removeAll()
        asking.removeAll()
        keys.removeAll()
        said.removeAll()
        instructions.removeAll()
    }
    func events() -> AsyncStream<EngineEvent> {
        if ended { return AsyncStream { $0.finish() } }
        let (stream, line) = AsyncStream.makeStream(of: EngineEvent.self)
        let id = UUID()
        listeners[id] = line
        line.onTermination = { _ in Task { [weak self] in await self?.gone(id) } }
        return stream
    }
    private func gone(_ id: UUID) { listeners[id] = nil }

    // MARK: Bots and sessions

    func bots() -> [Bot] { botList }
    func botSummaries() -> [BotSummary] { botList.map(summary) }
    func conversation(bot: String, before: Int64?, limit: Int) throws -> MessagePage {
        guard let b = botList.first(where: { $0.id == bot }) else { throw NotInDemo() }
        return history(session: b.mainSession, before: before, limit: limit)
    }
    func markRead(bot: String) {
        guard unread.remove(bot) != nil, let b = botList.first(where: { $0.id == bot }) else { return }
        emit(.botSummaryChanged(summary(b)))
    }
    func sessions() -> [SessionRow] { rows }
    func history(session: String, before: Int64?, limit: Int) -> MessagePage { MessagePage(session: session, messages: before == nil ? said[session] ?? [] : []) }
    func exportMessages(_ id: String) -> [ChatMessage] { said[id] ?? [] }
    func newBotOptions() -> NewBotOptions { NewBotOptions(models: [ModelChoice(id: "demo", name: "Demo")], defaultModel: "demo") }
    private var instructions: [String: String] = [:]
    func task(for id: String) -> String { instructions[id] ?? "" }
    func saveTask(_ text: String, for id: String) { if !ended { instructions[id] = text } }
    func createBot(name: String, model: String?, instructions: String?) -> Bot {
        count += 1
        let b = Bot(id: "demo-bot-\(count)", name: name, state: .idle, computer: content.environment, mainSession: "s-demo-bot-\(count)")
        self.instructions[b.id] = instructions
        botList.append(b); said[b.mainSession] = []
        emit(.botChanged(b))
        return b
    }
    func backends(on computer: String?) -> [AgentBackend] { [AgentBackend(id: "moss-code", name: "MOSS Code")] }
    func startOptions(backend: String, on computer: String?) -> BackendOptions {
        BackendOptions(backend: backend, models: [ModelOption(id: "demo", name: "Demo", efforts: [])], defaultModel: "demo")
    }
    // Session edits and file views last for this visit only.
    private var awake: [String: Bool] = [:]
    private static let file = "gallery.ts"
    private static let before = "image.loading = 'eager';"
    private static let after = "image.loading = near(image) ? 'eager' : 'lazy';"

    func changes(session: String) -> SessionChanges {
        let lines = [SessionChanges.Line(kind: "del", text: Self.before), SessionChanges.Line(kind: "add", text: Self.after)]
        return SessionChanges(files: [.init(path: Self.file, status: "modified", from: nil, added: 1, removed: 1,
                                             hunks: [.init(header: "@@ -1 +1 @@", lines: lines)], tooLarge: nil, binary: nil)], notice: nil)
    }
    func files(session: String, path: String, offset: Int) throws -> SessionFilePage {
        if path.isEmpty {
            // A chat has a folder of its own, with nothing in it yet.
            if rows.first(where: { $0.id == session })?.chat == true { return SessionFilePage(entries: [], data: nil, size: nil, modified: nil, next: nil) }
            return SessionFilePage(entries: [.init(name: Self.file, folder: false)], data: nil, size: nil, modified: nil, next: nil)
        }
        let bytes = Data(Self.after.utf8)
        guard path == Self.file, (0...bytes.count).contains(offset) else { throw NotInDemo() }
        return SessionFilePage(entries: nil, data: Data(bytes.dropFirst(offset)), size: bytes.count, modified: 1, next: nil)
    }
    func options(session: String) -> SessionOptions { .init(awake: awake[session] ?? false, connectors: []) }
    func setOption(session: String, _ option: SessionOption) {
        if case .awake(let on) = option { awake[session] = on }
    }
    func setSessionLevel(session: String, level: String, confirmed: Bool) -> LevelChange {
        change(session) { $0.level = level }
        return LevelChange()
    }
    func setSessionIcon(session: String, icon: String?) { change(session) { $0.icon = icon } }
    func organize(session: String, edit: SessionEdit) {
        change(session) { row in
            switch edit {
            case .pinned(let value): row.pinned = value
            case .title(let value): row.title = value
            case .label(let value): row.label = value
            case .transcript(let value): row.transcript = value
            case .unread: row.unread = true
            case .archived(let value): row.archived = value; if value { awake[session] = nil }
            case .under(let id): row.placed = true; row.under = id; if id != nil { row.pinned = false }
            }
        }
    }

    func recentStart() -> RecentStart { RecentStart(last: .init(backend: "moss-code", model: "demo"), roots: Array(Set(content.sessions.filter { $0.chat != true }.map(\.root))).sorted()) }
    func startSession(_ request: StartRequest) -> String {
        count += 1
        let id = "demo-session-\(count)", now = Self.now()
        rows.insert(SessionRow(id: id, computer: content.environment, status: .idle, startedAt: now, updatedAt: now, backend: "moss-code", model: "demo", root: request.root, level: "ask-risky", chat: request.chat), at: 0)
        said[id] = []
        emit(.sessionChanged(rows[0]))
        return id
    }

    // MARK: Talking

    func composerOffers(session: String, kind: ConversationKind) -> ComposerOffers { ComposerOffers(pictures: true, files: true, fileLimit: StagingLimits.maxFileBytes, maxFiles: 10) }
    /// Nothing is copied or sent: only that there was something is kept.
    func stageImage(session: String, data: Data) -> String { count += 1; return "demo/picture-\(count)" }
    func stageFile(session: String, name: String, data: Data) -> StagedFile { count += 1; return StagedFile(path: "demo/\(count)/\(name)", name: name, size: Int64(data.count)) }

    func react(session: String, message: String, piece: String, emoji: String?, words: String) {
        guard let i = said[session]?.firstIndex(where: { $0.id == message }) else { return }
        said[session]?[i].react(emoji, by: true, on: piece)
        emit(.reacted(subject: session, id: message, mine: true, piece: piece, emoji: emoji))
    }
    func thread(session: String, message: String) -> MessagePage {
        let all = said[session] ?? []
        let first = all.first(where: { $0.id == message })?.thread ?? message
        return MessagePage(session: session, messages: all.filter { ($0.thread ?? $0.id) == first })
    }
    func send(session: String, text: String, clientMessageId: String, images: [String], files: [String]) {
        send(session: session, text: text, clientMessageId: clientMessageId, images: images, files: files, replyTo: nil, on: nil)
    }
    func send(session: String, text: String, clientMessageId: String, images: [String], files: [String], replyTo: String?, on: HeldBubble?) {
        guard !ended, said[session]?.contains(where: { $0.id == clientMessageId }) != true else { return }
        var message = ChatMessage(id: clientMessageId, role: .user, text: text, at: Self.now())
        if let replyTo, let parent = said[session]?.first(where: { $0.id == replyTo }) {
            message.answers(.init(id: parent.id, thread: parent.thread ?? parent.id, said: .init(mine: parent.role == .user, text: parent.text), on: on))
        }
        say(session, message)
        let of = bot(of: session)
        let reply = images.isEmpty && files.isEmpty ? content.reply(to: text, code: of == nil)
            : DemoContent.Reply(when: [], doing: phoneText("Thinking"), say: content.picture, card: nil)
        change(session) { $0.status = .prompting; if $0.title == nil { $0.title = String(text.prefix(60)) } }
        emit(.statusLine(subject: session, line: reply.doing))
        emit(.turnStep(subject: session, text: reply.doing))
        working[session]?.cancel()
        working[session] = Task {
            try? await Task.sleep(for: pace)
            guard !Task.isCancelled else { return }
            if let key = reply.key, let of { ask(for: key, in: session, of: of) }
            else if let asks = reply.card, !automatic(session) { ask(asks, in: session, of: of) }
            else { finish(session, reply.say ?? reply.card?.yes) }
        }
    }
    /// Fully automatic asks nobody: a bot by the environment's level, a session by its own.
    private func automatic(_ session: String) -> Bool {
        (bot(of: session) != nil ? level : rows.first { $0.id == session }?.level) == "automatic"
    }
    func stop(session: String) {
        working[session]?.cancel()
        if keys.contains(where: { $0.session == session }) { keys.removeAll { $0.session == session }; emit(.secretPromptsChanged) }
        if let open = asking.values.first(where: { $0.card.session == session }) { asking[open.card.id] = nil; emit(.cardResolved(id: open.card.id)) }
        finish(session, nil)
    }
    private func say(_ session: String, _ m: ChatMessage) {
        var m = m
        if bot(of: session) != nil { m.message = m.id }
        if m.role == .bot, let parent = said[session]?.last, parent.role == .user, let first = parent.thread {
            m.answers(.init(id: parent.id, thread: first, said: .init(mine: true, text: parent.text)))
        }
        said[session, default: []].append(m)
        emit(.message(subject: session, m))
        if let b = bot(of: session) { emit(.botSummaryChanged(summary(b))) }
    }
    private func finish(_ session: String, _ words: String?) {
        working[session] = nil
        if let words { count += 1; say(session, ChatMessage(id: "demo-answer-\(count)", role: bot(of: session) == nil ? .agent : .bot, text: words, at: Self.now())) }
        emit(.turnStep(subject: session, text: nil))
        emit(.statusLine(subject: session, line: nil))
        change(session) { $0.status = .idle; $0.needsYou = nil }
        if words != nil { emit(.answerFinished) }
    }

    // MARK: Cards

    private func ask(_ asks: DemoContent.Asks, in session: String, of bot: Bot?) {
        count += 1
        let now = Self.now(), names = asks.fields.indices.map { "field\($0)" }
        let card = Card(id: "demo-card-\(count)", kind: "demo", computer: content.environment, session: session, bot: bot?.id, issuedAt: now, expiresAt: now + 24 * 3_600_000, hash: "demo",
                        fields: Dictionary(zip(names, asks.fields.map { SealedValue.text($0[1]) }), uniquingKeysWith: { a, _ in a }),
                        options: [CardOption(id: "allow", kind: .approve, label: asks.allow), CardOption(id: "deny", kind: .deny, label: asks.deny)],
                        say: .init(ask: asks.ask.replacingOccurrences(of: "{bot}", with: bot?.name ?? ""), labels: Dictionary(zip(names, asks.fields.map { $0[0] }), uniquingKeysWith: { a, _ in a })))
        rest(session)
        asking[card.id] = (card, asks)
        emit(.cardRequested(card))
    }
    /// A decision can wait indefinitely. End the work indication before presenting it.
    private func rest(_ session: String) {
        working[session] = nil
        emit(.turnStep(subject: session, text: nil))
        emit(.statusLine(subject: session, line: nil))
        change(session) { $0.status = .idle }
    }

    // A key: the card, and what stays of it in the chat, which is its name. The value goes no further than this call.

    private func ask(for key: DemoContent.Key, in session: String, of bot: Bot) {
        count += 1
        rest(session)
        keys.removeAll { $0.session == session }
        keys.append((PrivatePrompt(request: "demo-key-\(count)", bot: bot.id, name: key.name, purpose: key.purpose.replacingOccurrences(of: "{bot}", with: bot.name), replacing: false), key, session))
        emit(.secretPromptsChanged)
    }
    func secretPending() -> [PrivatePrompt] { keys.map { $0.prompt } }
    func secretSubmit(_ prompt: PrivatePrompt, value: String) -> Bool {
        guard !value.isEmpty, let i = keys.firstIndex(where: { $0.prompt.id == prompt.id }) else { return false }
        let asked = keys.remove(at: i), row = ChatMessage.receipt(id: prompt.id, name: prompt.name, at: Self.now())
        said[asked.session, default: []].append(row)
        emit(.message(subject: asked.session, row))
        emit(.secretPromptsChanged)
        finish(asked.session, asked.key.yes)
        return true
    }
    func secretRefuse(_ prompt: PrivatePrompt) -> Bool {
        guard let i = keys.firstIndex(where: { $0.prompt.id == prompt.id }) else { return false }
        let asked = keys.remove(at: i)
        emit(.secretPromptsChanged)
        finish(asked.session, asked.key.no)
        return true
    }
    func cards() -> [Card] { asking.values.map(\.card).sorted { $0.issuedAt < $1.issuedAt } }
    func shows(_ card: Card, in app: PhoneApp) -> Bool { true }
    func answer(card: Card, option: CardOption, children: [String]) throws {
        guard let open = asking.removeValue(forKey: card.id), let session = card.session else { throw CardAnswerError.answeredElsewhere }
        emit(.cardResolved(id: card.id))
        finish(session, option.kind == .approve ? open.asks.yes : open.asks.no)
    }

    // MARK: The other tabs: there, with nothing in them yet

    func routines(bot: String) -> RoutineListing { RoutineListing(routines: []) }
    func library(_ ask: LibraryAsk, cursor: String?) -> LibraryPage { LibraryPage(items: [], next: nil) }
    func librarySpace() -> LibrarySpace { LibrarySpace(on: content.environment, bytes: 0, waiting: 0) }
    func watchableTabs(on: String?) -> [ViewableTab] { [] }

    // MARK: Not in the demo

    func setMode(session: String, option: String, mode: String) throws { throw NotInDemo() }
    func setModel(session: String, model: String?, effort: String?) throws { throw NotInDemo() }
    func libraryPreview(_ id: String) -> Data? { nil }
    func filePiece(_ at: FileAt, offset: Int64) throws -> FilePiece { throw NotInDemo() }
    func runCommand(session: String, command: String) throws { throw NotInDemo() }
    func pendingQuestion(session: String) -> AskQuestion? { nil }
    func answerQuestion(session: String, question: AskQuestion, answers: [String: String]) throws { throw NotInDemo() }
    func skipQuestion(session: String, question: AskQuestion) throws { throw NotInDemo() }
    func watchTab(id: String, on: String?) throws -> TabWatching { throw NotInDemo() }
}
