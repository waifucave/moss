import Foundation

// Shapes the phone shows, as the engine's own payloads carry them (`packages/protocol/src/bots.ts`, `sessions.ts`,
// `approvals.ts`). Names and cases follow the protocol; times are epoch milliseconds, as on the wire.

/// A bot's face pins (`BotFace`): a trait left out comes from the bot's name (or its stored `seed`), in the kit.
public struct BotFaceSpec: Codable, Hashable, Sendable {
    public var shape: String?
    public var color: String?
    public var eyes: String?
    public var temper: String?
    public var material: String?
    public var seed: UInt32?
    public init(shape: String? = nil, color: String? = nil, eyes: String? = nil, temper: String? = nil, seed: UInt32? = nil, material: String? = nil) {
        self.shape = shape; self.color = color; self.eyes = eyes; self.temper = temper; self.seed = seed; self.material = material
    }
}

public enum BotState: String, Codable, Sendable { case idle, thinking, asleep, paused }

/// A bot as `bot.list` serves it (its record, its main session and its state).
public struct Bot: Identifiable, Codable, Hashable, Sendable {
    public var id: String
    public var name: String
    public var model: String?
    public var effort: String?
    public var face: BotFaceSpec?
    public var state: BotState?
    public var computer: String?
    public var mainSession: String
    /// The still picture of its character (`data:image/…;base64,…`), where it has one.
    public var portrait: String?
    public init(id: String, name: String, model: String? = nil, effort: String? = nil, face: BotFaceSpec? = nil,
                state: BotState? = nil, computer: String? = nil, mainSession: String, portrait: String? = nil) {
        self.portrait = portrait
        self.id = id; self.name = name; self.model = model; self.effort = effort; self.face = face
        self.state = state; self.computer = computer; self.mainSession = mainSession
    }
}

/// One line of the bots list (`BotSummary`): the bot's last line, its time and whether the user has read it.
public struct BotSummary: Codable, Hashable, Sendable {
    public struct Last: Codable, Hashable, Sendable {
        public enum From: String, Codable, Sendable { case user, bot, note }
        public var text: String
        public var from: From
        public var at: Int64
        public init(text: String, from: From, at: Int64) { self.text = text; self.from = from; self.at = at }
    }
    public var id: String
    public var last: Last?
    public var unread: Bool
    public init(id: String, last: Last? = nil, unread: Bool = false) { self.id = id; self.last = last; self.unread = unread }
}

/// `thinking`: a coding session's reasoning block (`ChatMessage.thinking`), one quiet row per block.
public enum MessageRole: String, Codable, Sendable { case user, bot, note, agent, question, thinking }

/// A question asked in the conversation, drawn where it was asked, with how it ended. Its answer, when the person's
/// message carries it, is drawn from this record (the choice), never from that message's words.
public struct AskedQuestion: Hashable, Sendable {
    public enum State: Hashable, Sendable {
        case open
        /// Answered by the person (here or on another device); their answer is the message that names it.
        case answered
        /// Answered by a plugin (its id, cleaned by the core): a real answer, not the person's.
        case answeredByPlugin(String)
        /// The person skipped it (here or on another device): nothing was chosen.
        case skipped
        /// It ended without an answer: the turn ended or was stopped.
        case withdrawn
        /// The engine went away while it waited (a stop, an update's restart, a crash), not the person.
        case engineStopped
        /// Closed by something this phone doesn't know (a newer engine): neither answered nor withdrawn.
        case closed

        /// The question row's status line, the phone's own words: a title, and the plugin's id (small, plain) when a plugin
        /// answered. `nil` while it is open.
        public var status: (title: String, symbol: MossIcon, detail: String?)? {
            switch self {
            case .open: return nil
            case .answered: return ("Answered", .checkCircle, nil)
            case .answeredByPlugin(let id): return ("Answered by a plugin", .plugin, id)
            case .skipped: return ("Skipped", .skip, nil)
            case .withdrawn: return ("Withdrawn", .dismiss, nil)
            case .engineStopped: return ("Ended: your environment stopped", .power, nil)
            case .closed: return ("Closed", .slashCircle, nil)
            }
        }
    }
    /// One question of the call, as asked.
    public struct Part: Hashable, Sendable {
        public var header: String?
        public var text: String
        public var options: [String]
        /// Several choices may be taken.
        public var multi: Bool
        /// The finished plan it asked about.
        public var plan: String?
        public init(header: String? = nil, text: String, options: [String], multi: Bool = false, plan: String? = nil) { self.header = header; self.text = text; self.options = options; self.multi = multi; self.plan = plan }

        /// What was given, as it reads: several choices come as one text, joined with ", " and the person's own words last, and stand here in the
        /// order they were offered. A choice's "(Recommended)" is the agent's mark while it asks, and no part of the answer.
        public func given(_ answer: String) -> String {
            if plan != nil { return answer == AskQuestion.start ? "Started" : answer == AskQuestion.keepPlanning ? "Kept planning" : answer }
            func shown(_ label: String) -> String { label.replacingOccurrences(of: #"\s*\(recommended\)\s*$"#, with: "", options: [.regularExpression, .caseInsensitive]) }
            guard multi else { return options.contains(answer) ? shown(answer) : answer }
            var left = options.filter { !$0.isEmpty }.sorted { $0.count > $1.count }
            var picked: Set<String> = [], own: [String] = [], rest = answer
            while !rest.isEmpty {
                guard let i = left.firstIndex(where: { rest == $0 || rest.hasPrefix($0 + ", ") }) else { own = [rest]; break }
                let label = left.remove(at: i)
                picked.insert(label)
                rest = String(rest.dropFirst(label.count + 2))
            }
            return (options.filter { picked.contains($0) }.map(shown) + own).joined(separator: ", ")
        }

        /// The options an answer names; none when it is the person's own words.
        func picks(in answer: String?) -> [String] {
            guard let answer else { return [] }
            if options.contains(answer) { return [answer] }
            let parts = answer.components(separatedBy: ", ")
            return parts.allSatisfy(options.contains) ? parts : []
        }
    }
    public var callId: String
    /// Every question of the call (up to four).
    public var parts: [Part]
    public var state: State
    /// What the person gave for a coding session's question that is over, drawn in its own row (none given: an empty list). Nil for a
    /// bot's, whose answer is the person's own message.
    public var given: [QuestionAnswer]?
    /// The first question's text: what an answer's caption names the call by.
    public var text: String { parts.first?.text ?? "" }
    public init(callId: String, parts: [Part], state: State = .open, given: [QuestionAnswer]? = nil) { self.callId = callId; self.parts = parts; self.state = state; self.given = given }
    /// A call asking one question.
    public init(callId: String, header: String? = nil, text: String, options: [String], state: State = .open) {
        self.init(callId: callId, parts: [Part(header: header, text: text, options: options)], state: state)
    }
}

/// What the person gave for one question: the answer as they chose or wrote it, with their note under it.
public struct QuestionAnswer: Hashable, Sendable {
    public var question: String
    public var answer: String
    public init(question: String, answer: String) { self.question = question; self.answer = answer }

    /// The answers in the order they were asked, as the person's own message shows them. A question left without an answer says so,
    /// and a skipped one too. With none of the questions read, the answers stand in the order given.
    public static func shown(asked: [String], given: [QuestionAnswer], skipped: Bool) -> [QuestionAnswer] {
        if skipped { return (asked.isEmpty ? [""] : asked).map { .init(question: $0, answer: "Skipped") } }
        return asked.isEmpty ? given : asked.map { q in given.first { $0.question == q } ?? .init(question: q, answer: "No answer") }
    }
    /// The message's plain words: one answer alone, several each under its question.
    public static func words(_ all: [QuestionAnswer]) -> String {
        all.count == 1 ? all[0].answer : all.map { $0.question + "\n" + $0.answer }.joined(separator: "\n\n")
    }
}

/// One message of a conversation, already read out of the session's events by the client.
public struct ChatFile: Hashable, Sendable {
    public var name: String
    /// "12 pages · 1.2 MB": what the engine says about the file.
    public var detail: String
    public init(name: String, detail: String) { self.name = name; self.detail = detail }
}

/// One file a reply showed the person (`send_file`, or a reply's Markdown picture): its name, kind, state and
/// size, and a picture's small preview (base64 JPEG) — never a path. The full file is fetched on a tap
/// (`session.replyFile`, by the message's `seq` and this entry's `n`).
public struct ChatReplyFile: Hashable, Sendable {
    public var n: Int
    public var name: String
    public var picture: Bool
    /// `ok`, `too_large` or `unchecked`, as the engine recorded it; `attached`: the person's own.
    public var state: String
    public var size: Int64?
    public var preview: String?
    /// Its id in the library, when the library keeps it (`KeptFile`).
    public var file: String?
    /// How large a picture the person sent is shown: its place has that shape before its small picture is here.
    public var shown: CGSize?
    /// What whoever sent it wrote for this one file, shown with it.
    public var title: String?
    public var caption: String?
    /// The message (its `id`) that lists it, where it is drawn in another one's row (`PhotoRows`).
    var of: String?
    public init(n: Int, name: String, picture: Bool, state: String, size: Int64? = nil, preview: String? = nil, file: String? = nil, shown: CGSize? = nil, title: String? = nil, caption: String? = nil) {
        self.title = title; self.caption = caption
        self.shown = shown; self.file = file; self.n = n; self.name = name; self.picture = picture; self.state = state; self.size = size; self.preview = preview
    }
}

public extension ChatMessage {
    /// The person's words without the places of what they attached (`[File #1]`): the cards under them show those.
    var wordsAlone: String {
        guard role == .user, !files.isEmpty else { return text }
        return text.replacingOccurrences(of: #"[ \t]*\[(?:Image|File) #[0-9]{1,3}\]"#, with: "", options: .regularExpression).trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

/// One bubble of a message, held to answer it: which piece (`ChatMessage.reactions`), and what it says, its own name first where it isn't words.
public struct HeldBubble: Hashable, Sendable {
    public var piece: String
    public var words: String?
    public init(piece: String, words: String? = nil) { self.piece = piece; self.words = words }
}

/// Which message one answers, by the ids they have in the conversation.
public struct ReplyLink: Hashable, Sendable {
    /// How the answered message begins, as it stands now.
    public struct Said: Hashable, Sendable {
        public var mine: Bool
        public var text: String
        public var files: [String]
        public var takenBack: Bool
        public init(mine: Bool, text: String, files: [String] = [], takenBack: Bool = false) { self.mine = mine; self.text = text; self.files = files; self.takenBack = takenBack }
    }
    public var id: String
    public var thread: String
    public var said: Said?
    /// The bubble of it that was held; none: the message as a whole.
    public var on: HeldBubble?
    public init(id: String, thread: String, said: Said? = nil, on: HeldBubble? = nil) { self.id = id; self.thread = thread; self.said = said; self.on = on }
}

public struct ChatMessage: Identifiable, Hashable, Sendable {
    var changedCalls: [String] = []
    var stepsTogether: [FinishedStep] = []
    public var step: WorkStep?
    public var proposal: WorkProposal?
    public var id: String
    public var role: MessageRole
    public var text: String
    /// Epoch milliseconds.
    public var at: Int64
    /// The device a user message came from (`from <device>`), when it was not this phone.
    public var device: String?
    /// A file the message carries, drawn as its own card.
    public var file: ChatFile?
    /// A connector's page a bot sent with it (`ConnectorPageView`).
    public var page: SentPage? = nil
    /// A question asked here (`role == .question`), with how it ended.
    public var question: AskedQuestion?
    /// The person's message is their answer to (or skip of) this question (its `callId`).
    public var answersQuestion: String?
    /// That question's words, when the client knows them (from any page it read, or one it read back for them).
    public var answersQuestionText: String?
    /// What the person answered (or that they skipped), from the question's own record: drawn instead of the words written for the bot.
    public var answers: [QuestionAnswer]?
    /// An agent's report: who it is from and how it ended ("Codex finished"), drawn above its words.
    public var title: String?
    /// An agent's report: the agent's session id, and its backend when the event or another one of the same agent says it.
    public var agent: String?
    /// A report delivered by another session keeps its typed source separately from the visible title.
    public var reportSession: String?
    public var failedTurn = false
    public var backend: String?
    /// A note about a command that waited for the person (`role == .note`): how it stands, drawn as the person's own
    /// sentence and the command below it; `text` stays the note's label and words, for a phone that can't read it.
    public var approval: CommandApproval?
    /// Only a classified failure of this conversation can offer the action.
    public var shortenChat = false
    public var failureCode: String?
    public var failureDetails: String?
    public var error = false
    /// A coding session's quiet line, or what one goes by (`QuietLines`).
    public var quiet: QuietLine?
    /// The background task this note of the environment's tells of, by its id.
    public var reportOf: String?

    public static func turnError(id: String, text: String, at: Int64) -> ChatMessage {
        var m = ChatMessage(id: id, role: .note, text: text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? phoneText("Something went wrong.") : text, at: at)
        m.error = true
        return m
    }

    public static func interrupted(id: String, at: Int64) -> ChatMessage {
        var m = ChatMessage(id: id, role: .note, text: DeliveryWords.interrupted, at: at)
        m.forBot = true
        return m
    }

    /// What the bot can't say itself about the connection, a plan or its model: a card like a failed turn's, orange, or red when the model has ended.
    public enum Warning: Sendable { case internet, localModel, allowance, plan, modelEnded }
    public var savedSecret: String?
    public static func receipt(id: String, name: String, at: Int64) -> ChatMessage {
        var row = ChatMessage(id: id, role: .note, text: name, at: at)
        row.savedSecret = name
        return row
    }
    public var warning: Warning?
    /// The words of a warning or a note of MOSS's own by their key, where the engine sends one.
    public var told: Told?
    /// The same in a coding session, which says it as a line of its own.
    var lineWarning: Warning?
    public static func warning(_ warning: Warning, id: String, text: String, at: Int64) -> ChatMessage {
        var m = ChatMessage(id: id, role: .note, text: text, at: at)
        m.warning = warning
        return m
    }
    /// An engine's or a plugin's note. An older engine still sends the person two that only its bot needs.
    public static func note(id: String, label: String?, text: String, at: Int64) -> ChatMessage {
        var m = ChatMessage(id: id, role: .note, text: text, at: at)
        m.forBot = label == "Plugin stopped" || label?.hasPrefix("Earlier on ") == true
        return m
    }

    /// Whose room it takes: an error, a warning or a question stands where the bot's answer would.
    var stands: MessageRole { isCard || question != nil ? .bot : role }
    /// Who had the last word with it, for what the bot says next: the person, where a question was answered (or skipped) in its card.
    var left: MessageRole { question.map { [.answered, .skipped].contains($0.state) } == true ? .user : stands }
    var isCard: Bool { error || warning != nil }
    /// The cards of a bot's chat, errors and warnings alike: any message after one, the bot's or the person's, takes it away, and of each kind only the newest stands.
    static func settled(_ all: [ChatMessage]) -> [ChatMessage] {
        guard all.contains(where: \.isCard) else { return all }
        let said = all.lastIndex { $0.role == .user || $0.role == .bot } ?? -1
        return all.enumerated().filter { i, m in !m.isCard || i > said && !all[(i + 1)...].contains { $0.isCard && $0.warning == m.warning } }.map(\.element)
    }
    /// The latest explicit delivery state. A missing state does not imply the model took this message.
    public var delivery: Delivery?
    /// The files this reply showed (`send_file`, or its Markdown pictures): drawn under the words.
    public var files: [ChatReplyFile] = []
    /// The one short line a `send_file` call gave over its files, when it gave one.
    public var replyCaption: String?
    /// A reasoning block (`role == .thinking`): its row's title, state and text.
    public var thinking: ThinkingBlock?
    public var markdownOnly = false
    /// The whole bubbles there are of an answer the bot is still writing.
    public var coming = false
    /// Its row's own identity, when the answer took the place of its first bubbles: the row, and what stands in it, stay.
    var row: String?
    public var rowID: String { row ?? id }
    /// When it came, or last gained bubbles, while the person was here (seconds, the system's uptime): it moves in (`MessageMotion`).
    var cameAt: Double?
    /// How many of its bubbles stood there before that.
    var stood = 0
    /// What the thinking bubble said that the first new one was.
    var became: String?
    /// The person sent it from this phone, just now.
    var sent = false
    /// Something only the bot is told (an agent's end or message, another session's, bot's or plugin's words, those of a connector's page with it): its chat doesn't show it.
    public internal(set) var forBot = false
    /// The coding session this message says the bot started (`agent_opened`): its block stands here, and not again where the bot names it.
    var opened: String?

    // In a bot's conversation (an older MOSS says none of it):
    /// The engine's id of it, which a reply to it and a reaction name; of files sent with a message, that message's.
    public var message: String?
    /// These files were sent with a message, in one: they go when it is taken back.
    public var withMessage = false
    /// Its `photos` block only names the pictures sent with it, which stand under it (`PhotoRows`).
    var photosBelow = false
    /// The message it answers and the first one of that thread of replies (their `id`s), and how the answered one begins, for when it isn't loaded.
    public var replyTo: String?
    public var thread: String?
    public var replied: ReplyLink.Said?
    /// The bubble of it that was held.
    public var repliedOn: HeldBubble?
    /// The bot's reaction to it, and the person's own by piece ("0" and up: the nth of `Markdown.pieces`; "f1": the file with that `n`).
    public var reaction: String?
    public var reactions: [String: String] = [:]
    /// The bot corrected it; its sender took it back: then nothing of it is here but its place.
    public var edited = false
    public var takenBack = false

    /// A bot corrected it: its words, or the line over files it sent without any.
    mutating func correct(_ words: String) {
        if text.isEmpty && !files.isEmpty { replyCaption = words } else { text = words }
        edited = true
    }
    public mutating func takeBack() {
        text = ""; file = nil; files = []; replyCaption = nil; delivery = nil
        reaction = nil; reactions = [:]; edited = false; takenBack = true
    }
    public mutating func answers(_ to: ReplyLink?) { replyTo = to?.id; thread = to?.thread; replied = to?.said; repliedOn = to?.on }
    mutating func react(_ emoji: String?, by person: Bool, on piece: String) {
        if person { reactions[piece] = emoji } else { reaction = emoji }
    }

    public static func report(id: String, title: String, text: String, at: Int64, session: String? = nil) -> ChatMessage {
        var message = ChatMessage(id: id, role: .agent, text: text, at: at, title: title)
        message.reportSession = session
        message.markdownOnly = true
        message.forBot = true
        return message
    }

    /// A plugin's words, plain as it wrote them.
    public static func fromPlugin(id: String, text: String, at: Int64) -> ChatMessage {
        var message = ChatMessage(id: id, role: .note, text: text, at: at)
        message.forBot = true
        return message
    }

    public init(id: String, role: MessageRole, text: String, at: Int64, device: String? = nil, file: ChatFile? = nil,
                question: AskedQuestion? = nil, answersQuestion: String? = nil, title: String? = nil, agent: String? = nil, backend: String? = nil,
                approval: CommandApproval? = nil, delivery: Delivery? = nil, files: [ChatReplyFile] = [], replyCaption: String? = nil, thinking: ThinkingBlock? = nil) {
        self.id = id; self.role = role; self.text = text; self.at = at; self.device = device; self.file = file
        self.question = question; self.answersQuestion = answersQuestion; self.title = title; self.agent = agent; self.backend = backend
        self.approval = approval
        // What became of a command the person answered: the card was theirs to answer, the bot says what matters of the rest.
        self.forBot = approval != nil
        self.delivery = delivery
        self.files = files
        self.replyCaption = replyCaption
        self.thinking = thinking
    }
}

// MARK: Sessions

public enum SessionStatus: String, Codable, Sendable { case starting, ready, prompting, cancelling, idle, stopped, failed }

public struct SessionWaiting: Codable, Hashable, Sendable {
    public var tasks: Int
    public var children: Int
    /// The app the person is using, which the session waits for: nobody has to answer anything.
    public var app: String?
    public init(tasks: Int, children: Int, app: String? = nil) { self.tasks = tasks; self.children = children; self.app = app }
}

public struct NeedsYou: Codable, Hashable, Sendable {
    public var cards: Int
    public var questions: Int
    public init(cards: Int, questions: Int) { self.cards = cards; self.questions = questions }
    public var total: Int { cards + questions }
}

/// How a session moves (`sessionMotion` in `session-graph.ts`): running wins over waiting.
public enum SessionMotion: String, Sendable { case running, waiting, still, ended }

public func sessionMotion(status: SessionStatus, waiting: SessionWaiting?) -> SessionMotion {
    switch status {
    case .stopped, .failed: return .ended
    case .starting, .prompting, .cancelling: return .running
    case .ready, .idle:
        if let w = waiting, w.tasks + w.children > 0 || w.app != nil { return .waiting }
        return .still
    }
}

/// Half-open UTF-16 range in the assistant message numbered `seq`.
public struct InputQuestion: Codable, Hashable, Sendable {
    public let seq, start, end: Int64
    public init(seq: Int64, start: Int64, end: Int64) { self.seq = seq; self.start = start; self.end = end }
}

/// What a coding session's agent left as it ended its turn (`SessionView.closing`): where things stand and, where the person has something to
/// decide, its question with the answers it offers. It is over when they write, press an answer or put it away.
public struct ClosingCard: Codable, Hashable, Sendable {
    public let id, recap: String
    public let ask: String?
    public let actions: [String]
    public init(id: String, recap: String, ask: String? = nil, actions: [String] = []) { self.id = id; self.recap = recap; self.ask = ask; self.actions = actions }
}

/// A session as `session.list` serves it (`SessionView`, the fields the phone draws).
public struct SessionRow: Identifiable, Codable, Hashable, Sendable {
    public var repository: String?
    public var pulls: [SessionPullLine]?
    public var shows: SessionRequest?
    public var label: String?
    public var transcript: String?
    public var unread: Bool?
    public var turnTokens: Int64?
    public var pinsAt: Int64?
    public var many: AgentGroup?
    public var terminals: [SessionTab]?
    public var id: String
    public var kind: String
    public var bot: String?
    public var parent: String?
    public var computer: String
    public var title: String?
    public var status: SessionStatus
    public var startedAt: Int64
    public var updatedAt: Int64
    public var backend: String?
    public var model: String?
    public var root: String?
    public var branch: String?
    public var changes: Int?
    public var needsYou: NeedsYou?
    public var waiting: SessionWaiting?
    public var archived: Bool?
    public var pinned: Bool?
    public var codingProject: CodingProject?
    public var failure: String?
    /// A side chat: the coding session it stands beside. It is that session's, shown there and in no list of sessions.
    public var sideOf: String?
    /// The person put it somewhere in their list: under the session `under` names, or at the top level with none. Else it stands where it came from.
    public var placed: Bool?
    public var under: String?
    /// The last of its events the person has seen, on any device: what came after it is new. `nil`: never opened, or an older environment.
    public var seen: Int64?
    /// A chat: it has a folder of its own that says nothing to the person, so none is shown and it is listed with the chats.
    public var chat: Bool { get { chatMark == true } set { chatMark = newValue ? true : nil } }
    /// Absent on every other session, so a row that says nothing of chats is read as before.
    private var chatMark: Bool?
    /// Another version of a chat, from a message the person wrote anew.
    public var version: ChatVersion?
    /// The session whose agent started it: it stands under that one until the person puts it elsewhere.
    public var startedBy: String?
    public var inputQuestion: InputQuestion?
    public var closing: ClosingCard?
    /// The icon the person gave this session (a short id of the icon set, `session.icon`); `nil` shows the default pick.
    public var icon: String?
    /// The session's stored approval level as `session.list` serves it (a bare string; a chat session's is the internal "chat").
    /// Read only here: the phone may not set it. `PermissionLevel.of(level:)` says which level it is, if any.
    public var level: String?
    /// The session it goes on from: it stands under that one until the person puts it elsewhere.
    public var branchOf: String?

    public init(id: String, kind: String = "coding", bot: String? = nil, parent: String? = nil, computer: String,
                title: String? = nil, status: SessionStatus, startedAt: Int64, updatedAt: Int64, backend: String? = nil,
                model: String? = nil, root: String? = nil, branch: String? = nil, changes: Int? = nil,
                needsYou: NeedsYou? = nil, waiting: SessionWaiting? = nil, archived: Bool? = nil, pinned: Bool? = nil, icon: String? = nil, level: String? = nil,
                codingProject: CodingProject? = nil, failure: String? = nil, sideOf: String? = nil, placed: Bool? = nil, under: String? = nil, seen: Int64? = nil, chat: Bool = false, version: ChatVersion? = nil, branchOf: String? = nil, startedBy: String? = nil, inputQuestion: InputQuestion? = nil) {
        self.inputQuestion = inputQuestion
        self.id = id; self.kind = kind; self.bot = bot; self.parent = parent; self.computer = computer; self.title = title
        self.status = status; self.startedAt = startedAt; self.updatedAt = updatedAt; self.backend = backend
        self.model = model; self.root = root; self.branch = branch; self.changes = changes; self.needsYou = needsYou
        self.waiting = waiting; self.archived = archived; self.pinned = pinned; self.icon = icon; self.level = level
        self.codingProject = codingProject; self.failure = failure; self.sideOf = sideOf; self.placed = placed; self.under = under; self.seen = seen; self.chat = chat; self.version = version; self.branchOf = branchOf; self.startedBy = startedBy
    }

    public var motion: SessionMotion { sessionMotion(status: status, waiting: waiting) }
    /// The session it stands under: where the person put it, else the one it came from.
    var standsUnder: String? { placed == true ? under : branchOf ?? parent ?? startedBy }
    /// Whether the lists show it: one an agent started is that session's (the map joins them) until the person gives it a place.
    var isListed: Bool { bot == nil && (parent == nil || placed == true) }
    /// A session a bot started: a list shows it only over one that stands under it (`SessionsListModel.inLists`).
    var isBots: Bool { bot != nil && kind == "agent" }
    /// A task a bot gave to a copy of itself: it runs beside the chat as an agent does, and there is nothing to open.
    var isTask: Bool { kind == "side-thread" && backend == "fork" }
    /// What a bot has at work beside its chat: its coding agents, and the tasks that go on.
    var isBotsWork: Bool { bot != nil && (kind == "agent" || kind == "coding" || (isTask && status != .stopped && status != .failed)) }
    /// What it is called while it has no title.
    var untitled: String { chat ? "New chat" : "Untitled" }
    /// What stands beside its environment: its folder, or that it is a chat.
    var place: String { chat ? "Chat" : project }

    /// The project the desktop's sidebar groups it under: its root folder's own name. A chat has none.
    public var project: String {
        guard !chat, let root, let last = root.split(separator: "/").last else { return "" }
        return String(last)
    }
}

// MARK: Pairing and events

/// The computer (active host) a phone is paired with.
public struct PairedComputer: Hashable, Sendable {
    public var id: String
    public var name: String
    public var deviceName: String
    /// When the link last carried anything (epoch ms), if it ever has.
    public var lastSeen: Int64?
    /// `name` as this phone lists it: with what tells it apart, where this phone has two of one name.
    public var shown: String
    public init(id: String = "default", name: String, deviceName: String, lastSeen: Int64? = nil, shown: String? = nil) {
        self.id = id; self.name = name; self.deviceName = deviceName; self.lastSeen = lastSeen; self.shown = shown ?? name
    }
}

/// One paired MOSS host (home) kept on this phone.
public struct PairedHost: Identifiable, Hashable, Sendable {
    public var id: String
    public var name: String
    public var deviceName: String
    public var lastSeen: Int64?
    public var isActive: Bool
    /// Whether the phone can reach it now, when the client knows (nil: not known; no mark is drawn).
    public var reachable: Bool?
    /// One of the person's environments this phone has by one pairing with any of them: it leaves them all, never one.
    public var joined: Bool
    /// `name`, which its engine goes by, as this phone lists it: with what tells it apart, where this phone has two of one name.
    public var shown: String
    public init(id: String, name: String, deviceName: String, lastSeen: Int64? = nil, isActive: Bool = false, reachable: Bool? = nil, joined: Bool = false, shown: String? = nil) {
        self.shown = shown ?? name
        self.joined = joined
        self.id = id; self.name = name; self.deviceName = deviceName; self.lastSeen = lastSeen; self.isActive = isActive; self.reachable = reachable
    }
}

/// What a scanned code starts: the id of the pairing and the four words both screens show.
public struct PairingProposal: Hashable, Sendable {
    public var pairingId: String
    public var computer: String
    public var words: [String]
    public init(pairingId: String, computer: String, words: [String]) { self.pairingId = pairingId; self.computer = computer; self.words = words }
}

public enum PairingError: Error, Equatable, Sendable { case unreadableCode, expired, wordsDoNotMatch, computerDeclined, cancelledThere, connectionLost, unreachable, openInOtherApp(PhoneApp) }

/// Only the state and identity from the engine's activity feed.
public struct PhoneActivity: Decodable, Hashable, Sendable {
    public struct Subject: Decodable, Hashable, Sendable {
        public let kind: String
        public let id: String
    }
    public let subject: Subject
    public let state: String
    public let since: Int64
}

/// What `routine.list` answers for one bot.
public struct RoutineListing: Decodable, Sendable {
    public var routines: [PhoneRoutine]
    /// The environments that couldn't be asked now: their routines aren't in the list.
    public var away: [String]?
    public init(routines: [PhoneRoutine], away: [String]? = nil) { self.routines = routines; self.away = away }

    /// The line under the list, when an environment is away.
    static func words(_ away: [String]) -> String? {
        guard !away.isEmpty else { return nil }
        let names = away.map(Sealed.visible).formatted(.list(type: .and).locale(PhoneWords.current.language == "ja" ? PhoneWords.current.locale : Locale(identifier: "en")))
        return away.count == 1 ? phoneText("{0} is off. Its routines aren't shown here.", names) : phoneText("{0} are off. Their routines aren't shown here.", names)
    }
}

public struct PhoneRoutine: Identifiable, Decodable, Sendable {
    public struct Trigger: Decodable, Sendable {
        public let summary: String
        /// `schedule`, `webhook` or a plugin's own kind.
        public let type: String?
        public init(summary: String, type: String? = "schedule") { self.summary = summary; self.type = type }
        /// In words where it is a schedule of a plain form ("Weekdays at 9:00"), else as the engine says it.
        public var words: String { type == "schedule" ? RoutineSchedule(summary).words(locale: PhoneWords.current.locale) : summary }
    }
    public let id, bot, name, state: String
    public let triggers: [Trigger]
    public let lastRunAt: Int64?
    public let nextRunAt: Int64?
    public let pausedWhy: String?
    /// Its runs of the last 30 days, and how many brought something.
    public struct Lately: Decodable, Hashable, Sendable { public let runs, brought: Int; public init(runs: Int, brought: Int) { self.runs = runs; self.brought = brought } }
    public let lately: Lately?
    /// Who made it, as far as that is known, and when: its bot on its own time (`itself`), or in its conversation while the person talked.
    public struct Made: Decodable, Hashable, Sendable { public let by: String; public let at: Int64?; public init(by: String, at: Int64? = nil) { self.by = by; self.at = at } }
    public let made: Made?
    public var madeWords: String? {
        guard let made else { return nil }
        guard let at = made.at else { return made.by == "itself" ? phoneText("Made on its own") : nil }
        let day = Date(timeIntervalSince1970: Double(at) / 1000).formatted(Date.FormatStyle(locale: PhoneWords.current.locale).month(.abbreviated).day())
        return made.by == "itself" ? phoneText("Made on its own, {0}", day) : phoneText("Made while you talked, {0}", day)
    }
    /// It runs once, at one moment.
    public let once: Bool?
    /// Where it runs; none from a MOSS from before 2026-12-27, which has no choice of it.
    public let thread: RoutineThread?
    /// The time zone its schedule is in, where that isn't the person's (`America/New_York`).
    public let zone: String?
    /// The environment that has it.
    public let computer: String?
    /// Its only time passed without a run: `pausedWhy` says why. Nobody paused it, and it has nothing to resume.
    public var didntRun: Bool { once == true && pausedWhy != nil }
    /// "New York time", where its hours are another zone's; every so often is the same everywhere.
    public var zoneWords: String? {
        guard let zone, zone != TimeZone.autoupdatingCurrent.identifier, schedule?.hasPrefix("every ") != true else { return nil }
        return phoneText("{0} time", Sealed.visible(zone.split(separator: "/").last.map(String.init) ?? zone).replacingOccurrences(of: "_", with: " "))
    }
    /// The schedule it has, as the engine keeps it; none for a routine something else starts.
    public var schedule: String? { triggers.first { $0.type == "schedule" }?.summary }
    /// It can be changed: not a copy with another's id, nor one whose bot is gone.
    public var editable: Bool { state != "duplicate" && state != "bot-removed" }
    public init(id: String, bot: String, name: String, state: String, triggers: [Trigger], lastRunAt: Int64? = nil, nextRunAt: Int64? = nil, pausedWhy: String? = nil,
                lately: Lately? = nil, once: Bool? = nil, thread: RoutineThread? = nil, zone: String? = nil, computer: String? = nil, made: Made? = nil) {
        self.made = made; self.computer = computer; self.lately = lately; self.once = once; self.thread = thread; self.zone = zone
        self.id = id; self.bot = bot; self.name = name; self.state = state
        self.triggers = triggers; self.lastRunAt = lastRunAt; self.nextRunAt = nextRunAt; self.pausedWhy = pausedWhy
    }
}

/// What the engine tells a phone as it happens (the `receives` list of the remote allowlist, boiled down to what screens use).
public enum EngineEvent: Hashable, Sendable {
    /// The environments this phone has changed: one came in or went, or has another name.
    case hostsChanged
    case activity(PhoneActivity)
    case answerFinished
    case botChanged(Bot)
    /// A bot's record was told again: what stands for it may be another, a character that was removed too.
    case botRecordChanged(bot: String)
    case botSummaryChanged(BotSummary)
    /// The person moved, pinned or unpinned a bot, here or elsewhere.
    case botOrderChanged(BotOrder)
    /// What a bot does on the screen changed (`screen_bot_changed`): read it again.
    case botScreenChanged(bot: String)
    /// A computer in use changed (`screen_work_changed`), on any of the person's environments; nil: it is over there.
    case screenWorkChanged(ScreenWorker, computer: String, ScreenWork?)
    /// A turn's one status line for a bot or session; `nil` when the turn ended.
    case statusLine(subject: String, line: String?)
    /// Only a live, dated start supplies an elapsed clock. A reconnect alone never starts a timer.
    case turnClock(subject: String, at: Int64)
    /// What a bot is doing right now, in the engine's words, while its turn runs (`turn_step`); `nil`: it has answered.
    case turnStep(subject: String, text: String?, told: Told? = nil)
    /// The next whole bubbles of the answer a bot is writing (`reply_bubble`); `first`: they begin it, and `answers` the message it is a reply to.
    case replyBubble(subject: String, text: String, first: Bool, answers: ReplyLink? = nil)
    case toolActivity(subject: String, callId: String, icon: MossIcon?)
    /// The provider is asked again for a coding session's turn; `nil`: it answers.
    case retrying(subject: String, TurnRetry?)
    case message(subject: String, ChatMessage)
    /// A message already shown changed how it stands (`message_delivery`, or a `turn_started` naming it): its mark now, `nil` for none.
    case delivered(subject: String, id: String, mark: Delivery?)
    /// A bot corrected a message already shown (`message_changed`): its words now, or the line over files it sent without any.
    case corrected(subject: String, id: String, text: String)
    /// A reaction to a message already shown (`message_reaction`), the person's own to one piece of it or the bot's; `emoji` `nil`: taken back.
    case reacted(subject: String, id: String, mine: Bool, piece: String, emoji: String?)
    case sessionChanged(SessionRow)
    case sessionLink(SessionConnection)
    case cardRequested(Card)
    case cardResolved(id: String)
    case connection(ConnectionState)
    /// A question was asked or closed (answered or skipped, here or on another device) in this session: re-read what is open.
    case questionChanged(subject: String)
    /// A question in this session closed: how (the conversation updates the question where it was asked).
    /// `given`: what the person gave, in a coding session.
    case questionResolved(subject: String, callId: String, state: AskedQuestion.State, given: [QuestionAnswer]? = nil)
    /// The person deleted a bot (`bot_removed`) or a session or bot's conversation (`session_removed`): lists drop it, and an
    /// open conversation says it is gone.
    case botRemoved(id: String)
    case sessionRemoved(id: String)
    /// The engine's notices changed (`notice_changed`): each as it is now, or (`gone`) removed.
    case noticesChanged([EngineNotice], gone: Bool)
    /// Settings of one environment changed (`settings_changed`): re-read `settings.list`.
    case secretPromptsChanged
    case settingsChanged(computer: String, ids: [String])
    /// The active host changed (switched, added, removed, or revoked); `nil` when no host remains paired.
    case hostChanged(PairedComputer?)
    /// Events were dropped before this phone read them (the core's queue overflowed, `Lagged`): an open conversation reads
    /// its page again, so nothing that went past unseen stays missing.
    case eventsMissed
}

/// The seqs the computer shows records under that it set aside for the computer running a session, while they wait to be
/// copied there (the engine's `EARLIER_SHOWN_BASE`, 2^50): never a place in the log. A follow resumes from the log's own seq,
/// and one of these heard live that the conversation doesn't hold means its page is read again.
public enum EarlierShown {
    public static let base: Int64 = 1 << 50
    public static func isShown(_ seq: Int64) -> Bool { seq >= base }
    public static func isShown(_ seq: UInt64) -> Bool { seq >= UInt64(base) }
    /// The seq in a message's id (`<session>#<seq>`), when it has one.
    public static func seq(ofMessage id: String) -> Int64? {
        guard let hash = id.lastIndex(of: "#") else { return nil }
        return Int64(id[id.index(after: hash)...])
    }
}


// MARK: Link state, apps, starting a session

/// Whether the link to the paired computer is carrying anything now.
public enum ConnectionState: Hashable, Sendable {
    case connected
    /// The computer cannot be reached; `since` is when the link was last up (epoch ms), if known.
    case unreachable(since: Int64?)
}

/// How it stands with reaching the environment, for the screen that waits for it: what the link's tries came to, never
/// how long the screen has been up.
public enum LinkReach: Hashable, Sendable {
    case up
    /// Dialling; too soon to say it can't be reached.
    case trying
    /// Several tries over every way known reached nothing. It goes on trying.
    case cantReach
    /// The environment answers, and says it isn't paired with this phone.
    case notPaired
    /// Nothing is even tried: this phone can't use its own entry for the environment, and why.
    case cantOpen(EntryTrouble)
}

/// Why this phone can't use the entry it has for an environment. That says nothing about the environment.
public enum EntryTrouble: Hashable, Sendable {
    /// The phone was started and not unlocked yet: its keys can't be read.
    case locked
    /// What it kept of the pairing isn't there any more, or can't be read.
    case gone
    /// The phone gives the app no network to dial on.
    case network
}

/// The environment that was chosen has an entry here that can't be used.
public struct EntryNotOpened: Error, Sendable {
    public let trouble: EntryTrouble
    public init(trouble: EntryTrouble) { self.trouble = trouble }
}

/// The code scanned is of an environment this phone is paired with already, and it was reached: nothing to pair.
public struct AlreadyPaired: Error, Sendable {
    public let host: PairedComputer
    public init(host: PairedComputer) { self.host = host }
}

/// Which phone app is asking, for the client's answer to which cards to show it.
public enum PhoneApp: String, Hashable, Sendable { case moss, code }

/// Why an answer to a card did not count.
public enum CardAnswerError: Error, Equatable, Sendable {
    case expired
    case answeredElsewhere
    /// The card changed on the computer since it was drawn: the new one is drawn in its place.
    case changed
    /// The computer turned the answer away for another reason, in its own (cleaned) words.
    case refused(String)
    /// The card is broken (`Card.broken`), or the person hasn't opened every cut field: it isn't approved from here.
    case notShownWhole
}

/// A create (a bot, a session) whose answer never came: it may have been made. The client looked and found none, so the
/// person may try again knowing that.
public struct MayHaveReached: Error, Equatable, Sendable { public init() {} }

/// An agent backend a person can start a session with (`agent.backends`, `userStartable` only).
public struct AgentBackend: Identifiable, Hashable, Sendable {
    public var id: String
    public var name: String
    public var canOrchestrate: Bool
    /// Where a new session can go on from; `nil`: it can't copy its conversation.
    public var branches: BranchesFrom?
    /// It can hold a side chat beside a session.
    public var sideChats: Bool
    public init(id: String, name: String, canOrchestrate: Bool = false, branches: BranchesFrom? = nil, sideChats: Bool = false) {
        self.id = id; self.name = name; self.canOrchestrate = canOrchestrate; self.branches = branches; self.sideChats = sideChats
    }
}

/// A model a backend offers before any session exists (`BackendModelOption`).
public struct ModelOption: Identifiable, Hashable, Sendable {
    public var id: String
    public var name: String
    public var efforts: [String]
    public var defaultEffort: String?
    /// Set when this row is a faster mode of another of the backend's models (`variantOf`).
    public var variantOf: ModelVariant?
    /// The day its provider ends it (`YYYY-MM-DD`), from a month before.
    public var endsOn: String?
    public init(id: String, name: String, efforts: [String] = [], defaultEffort: String? = nil, variantOf: ModelVariant? = nil, endsOn: String? = nil) {
        self.id = id; self.name = name; self.efforts = efforts; self.defaultEffort = defaultEffort; self.variantOf = variantOf; self.endsOn = endsOn
    }
    /// The same row for the pickers' grouping.
    public var choice: ModelChoice { ModelChoice(id: id, name: name, efforts: efforts, variantOf: variantOf, endsOn: endsOn) }
}

/// What a backend offers to start with (`AgentBackendOptions`). `known: false` means unknown until it starts.
public struct BackendOptions: Hashable, Sendable {
    public var backend: String
    public var known: Bool
    public var models: [ModelOption]
    public var defaultModel: String?
    public var defaultEffort: String?
    public init(backend: String, known: Bool = true, models: [ModelOption], defaultModel: String? = nil, defaultEffort: String? = nil) {
        self.backend = backend; self.known = known; self.models = models; self.defaultModel = defaultModel; self.defaultEffort = defaultEffort
    }
}

/// The person's last start (`RecentStart`): preselects the agent, its model and effort, and lists folders used before.
public struct RecentStart: Hashable, Sendable {
    public struct Choice: Hashable, Sendable {
        public var backend: String
        public var model: String?
        public var effort: String?
        public init(backend: String, model: String? = nil, effort: String? = nil) { self.backend = backend; self.model = model; self.effort = effort }
    }
    public var last: Choice?
    public var byBackend: [Choice]
    /// Folders started in last, newest first.
    public var roots: [String]
    public init(last: Choice? = nil, byBackend: [Choice] = [], roots: [String] = []) { self.last = last; self.byBackend = byBackend; self.roots = roots }
}

/// What `agent.start` takes (`backend`, `computer`, `root`, `model`, `effort`).
public struct StartRequest: Hashable, Sendable {
    public var worktree = false
    public var base: String?
    public var backend: String
    public var computer: String
    public var root: String
    public var model: String?
    public var effort: String?
    public var projectName: String?
    /// A chat: it gets a folder of its own, so `root` is empty.
    public var chat = false
    public init(backend: String, computer: String, root: String, model: String? = nil, effort: String? = nil, projectName: String? = nil, chat: Bool = false) {
        self.backend = backend; self.computer = computer; self.root = root; self.model = model; self.effort = effort
        self.projectName = projectName; self.chat = chat
    }
}

/// Started on an environment that can't be reached now, so it can't be opened yet; `words`: what the person is told.
public struct StartedElsewhere: Error, Equatable, Sendable {
    public var session: String
    public var words: String
    public init(session: String, words: String) { self.session = session; self.words = words }
}
/// The message has left the line already: it was taken in, or taken back elsewhere.
public struct MessageNotWaiting: Error, Sendable { public init() {} }

/// An environment said why it didn't do it, in words for the person.
public struct EnvironmentRefused: Error, Equatable, Sendable {
    public static let archivedSession = EnvironmentRefused(words: "This session is archived. Restore it first.")
    public var words: String
    public init(words: String) { self.words = words }
}

public enum StartError: Error, Equatable, Sendable {
    /// The engine refused the folder (outside the fence, or it holds the MOSS home).
    case folderRefused
    /// The agent is not installed on that computer.
    case notInstalled
}

// MARK: Composer

/// A plugin's command the person may run from a conversation (`command.list`, `command.run`).
public struct PluginCommand: Identifiable, Hashable, Sendable {
    public var id: String
    public var title: String
    public init(id: String, title: String) { self.id = id; self.title = title }
}

/// A model a session lets the person switch to (`models.list {session}`, `session.setModel`).
public struct ModelChoice: Identifiable, Hashable, Sendable {
    public var shortName: String?
    public var usual: Bool?
    public var id: String
    public var name: String
    public var efforts: [String]
    /// Set when this row is a faster mode of another listed model (`variantOf`, never read from the id or the name).
    public var variantOf: ModelVariant?
    /// The day its provider ends it (`YYYY-MM-DD`), from a month before.
    public var endsOn: String?
    public init(id: String, name: String, efforts: [String] = [], variantOf: ModelVariant? = nil, shortName: String? = nil, usual: Bool? = nil, endsOn: String? = nil) {
        self.shortName = shortName
        self.usual = usual
        self.id = id; self.name = name; self.efforts = efforts; self.variantOf = variantOf; self.endsOn = endsOn
    }
}

/// `variantOf`: the base model's id and the provider's own word for the mode ("fast").
public struct ModelVariant: Hashable, Sendable {
    public var model: String
    public var label: String
    public init(model: String, label: String) { self.model = model; self.label = label }
}

/// One speed of a model: the model row to set, and its label.
public struct ModelSpeed: Identifiable, Hashable, Sendable {
    public var choice: ModelChoice
    public var label: String
    public var id: String { choice.id }
}

/// One model of a picker, shown once: its modes (faster speeds) are choices inside it. A mode whose base isn't listed is a
/// group of its own with no modes. Grouping follows `variantOf` only, never a name.
public struct ModelGroup: Identifiable, Hashable, Sendable {
    /// The base model, or an orphan mode's own row.
    public var base: ModelChoice
    public var modes: [ModelChoice]
    public var id: String { base.id }

    /// What the row says: the model's name, and for an orphan mode its label too (unless the name already says it).
    public var title: String {
        guard let v = base.variantOf, !base.name.localizedCaseInsensitiveContains(v.label) else { return base.name }
        return "\(base.name) \u{00B7} \(ModelGroup.shown(v.label))"
    }
    /// The row in a list to pick from: the title, and the day its provider ends the model when that is near.
    public var row: String {
        guard let day = base.endsOn, let date = try? Date(day, strategy: .iso8601.year().month().day()) else { return title }
        var style = Date.FormatStyle.dateTime.day().month(.abbreviated)
        style.timeZone = .gmt
        return "\(title) \u{00B7} ends \(date.formatted(style))"
    }
    public var hasModes: Bool { !modes.isEmpty }
    /// The model is this group's base or one of its modes.
    public func contains(_ model: String?) -> Bool { model != nil && (base.id == model || modes.contains { $0.id == model }) }
    /// What the person chose in the group, as words: "Standard" or the mode's label.
    public func speed(of model: String?) -> String? {
        guard hasModes, contains(model) else { return nil }
        return modes.first { $0.id == model }.flatMap { $0.variantOf.map { ModelGroup.shown($0.label) } } ?? "Standard"
    }
    /// The choice inside the row: Standard (the base), then each mode by its label.
    public var speeds: [ModelSpeed] {
        [ModelSpeed(choice: base, label: "Standard")] + modes.map { ModelSpeed(choice: $0, label: ModelGroup.shown($0.variantOf?.label ?? $0.name)) }
    }
    /// A label as drawn: its first letter capital ("fast" is "Fast").
    public static func shown(_ label: String) -> String { label.prefix(1).uppercased() + label.dropFirst() }

    /// Each base model once, in the order listed, with its modes; a mode with no listed base stays a row of its own.
    public static func groups(_ models: [ModelChoice]) -> [ModelGroup] {
        let baseIDs = Set(models.filter { $0.variantOf == nil }.map(\.id))
        var out: [ModelGroup] = []
        var at: [String: Int] = [:]
        for m in models where m.variantOf == nil || !baseIDs.contains(m.variantOf!.model) {
            at[m.id] = out.count
            out.append(ModelGroup(base: m, modes: []))
        }
        for m in models { if let v = m.variantOf, baseIDs.contains(v.model), let i = at[v.model] { out[i].modes.append(m) } }
        return out
    }

    /// The row that holds the model, and the model's own choice in it.
    public static func group(of model: String?, in groups: [ModelGroup]) -> ModelGroup? { groups.first { $0.contains(model) } }
    /// "GPT-5 \u{00B7} Fast": what a collapsed row says for the current model.
    public static func summary(of model: String?, in models: [ModelChoice]) -> String? {
        guard let g = group(of: model, in: groups(models)) else { return nil }
        if let s = g.speed(of: model), s != "Standard" { return "\(g.title) \u{00B7} \(s)" }
        return g.title
    }
}

/// What the composer of one conversation or session may offer, read from the doors a phone may call today. A kind with nothing
/// behind it is empty or `nil`, and its row is left out of the picker: there are no placeholder rows.
public struct ComposerMode: Hashable, Sendable {
    public let option: String
    public let id: String
    public let name: String
    public let selected: Bool
    public init(option: String, id: String, name: String, selected: Bool) {
        self.option = option
        self.id = id
        self.name = name
        self.selected = selected
    }
}

public struct ComposerOffers: Equatable, Sendable {
    public var modes: [ComposerMode]
    /// `session.stageImage`: Photos, and Camera where the phone has one. Pictures cross the link in chunks (`StagingLimits`).
    public var pictures: Bool
    /// `command.list` and `command.run`: the Plugins row, when any command is listed.
    public var commands: [PluginCommand]
    /// `session.setModel`'s effort: the session's own levels and the one set now. Empty: no Effort row.
    public var efforts: [String]
    public var effort: String?
    /// `session.setModel`'s model, for a coding session that lets it be changed. Empty: no Model row.
    public var models: [ModelChoice]
    public var model: String?
    public init(pictures: Bool = false, commands: [PluginCommand] = [], efforts: [String] = [], effort: String? = nil, models: [ModelChoice] = [], model: String? = nil, files: Bool = false, fileLimit: Int64? = nil, maxFiles: Int? = nil, fileKeptDays: Int? = nil, modes: [ComposerMode] = []) {
        self.modes = modes
        self.files = files; self.fileLimit = fileLimit; self.maxFiles = maxFiles; self.fileKeptDays = fileKeptDays
        self.pictures = pictures; self.commands = commands; self.efforts = efforts; self.effort = effort; self.models = models; self.model = model
    }
    /// A file the person may send (`stageFile`), up to `fileLimit` bytes: the Files row. Nothing offered, no row.
    public var files: Bool = false
    public var fileLimit: Int64?
    /// How many files one message may carry.
    public var maxFiles: Int?
    /// A coding session keeps the files it received this many days.
    public var fileKeptDays: Int?
    /// The session's agent has a plan mode: `PermissionLevel.plan` can be chosen.
    public var plans = false
    /// The levels that mean something else for its agent, by id: the line shown in place of the level's own.
    public var levelNotes: [String: String] = [:]
    public var isEmpty: Bool { !pictures && !files && commands.isEmpty && efforts.isEmpty && models.isEmpty && modes.isEmpty }
}

public enum ConversationKind: Sendable { case bot, codingSession }

/// A picture staged for the next message (`session.stageImage` wrote it; `path` is what `session.send` takes).
public struct StagedImage: Identifiable, Hashable, Sendable {
    public var id: String { path }
    public var path: String
    public var thumbnail: Data
    public init(path: String, thumbnail: Data) { self.path = path; self.thumbnail = thumbnail }
}

/// An `AskUserQuestion` waiting in a conversation (`session.answer` answers it): one call, with every question it asks
/// (up to four, as the desktop's card draws them). They are answered, or skipped, together.
public struct AskQuestion: Identifiable, Hashable, Sendable {
    public struct Option: Hashable, Sendable {
        public var label: String
        public var detail: String?
        /// A preview the option carries (a diff, a scheme): the computer's text, drawn in its own box.
        public var preview: String?
        public init(label: String, detail: String? = nil, preview: String? = nil) { self.label = label; self.detail = detail; self.preview = preview }
    }
    /// One question of the call. Its `text` keys its answer, exactly as the engine sent it.
    public struct Part: Hashable, Sendable {
        public var header: String?
        public var text: String
        public var options: [Option]
        public var multiSelect: Bool
        /// The finished plan it asks about (markdown): drawn with its two answers (`PlanComposerView`).
        public var plan: String?
        public init(header: String? = nil, text: String, options: [Option], multiSelect: Bool = false, plan: String? = nil) {
            self.header = header; self.text = text; self.options = options; self.multiSelect = multiSelect; self.plan = plan
        }
    }
    /// The two answers to a finished plan; words of the person's own mean the second.
    public static let start = "Start", keepPlanning = "Keep planning"
    public var callId: String
    public var questions: [Part]
    /// The environment takes a skip of an agent's question: the agent goes on without an answer. An older one doesn't say so.
    public var canSkip = false
    public var id: String { callId }
    /// The first question's text: what a caption or a log line names the call by.
    public var text: String { questions.first?.text ?? "" }
    /// Whether there is anything to answer. Each answer is keyed by its question's text; two questions with one text share one entry,
    /// which then holds both answers, each under its question's name (`QuestionDraft.answers`).
    public var answerableHere: Bool { !questions.isEmpty }
    public init(callId: String, questions: [Part], canSkip: Bool = false) { self.callId = callId; self.questions = questions; self.canSkip = canSkip }
    /// A call asking one question.
    public init(callId: String, header: String? = nil, text: String, options: [Option], multiSelect: Bool = false, canSkip: Bool = false) {
        self.init(callId: callId, questions: [Part(header: header, text: text, options: options, multiSelect: multiSelect)], canSkip: canSkip)
    }
}

/// A file staged for the next message: what the engine wrote, and how it reads in the chip.
public struct StagedFile: Identifiable, Hashable, Sendable {
    public var id: String { path }
    public var path: String
    public var name: String
    public var size: Int64
    public init(path: String, name: String, size: Int64) { self.path = path; self.name = name; self.size = size }
}

/// The paired link's staging limits (the engine's doors for `session.stageFile` and `session.stageImage`): a frame on the link is 1 MiB,
/// so a file or a picture travels in 512 KiB chunks; a file is at most 50 MiB and a message carries at most 10 files.
public enum StagingLimits {
    public static let chunkSize = 512 * 1024
    public static let maxFileBytes: Int64 = 50 * 1024 * 1024
    public static let maxFilesPerMessage = 10
    /// The Mac's own (`USER_SEND_PICTURES_MAX`).
    public static let maxPicturesPerMessage = 8
    public static func chunks(of data: Data) -> [Data] {
        stride(from: 0, to: data.count, by: chunkSize).map { data.subdata(in: $0..<min($0 + chunkSize, data.count)) }
    }
}

/// The engine refused `bot.create` and said why, in its own words (a phone may make 5 bots a day).
public struct BotCreateRefused: Error, Equatable, Sendable {
    public var message: String
    public init(message: String) { self.message = message }
}

public struct TooManyFiles: Error, Equatable, Sendable {
    public var limit: Int
    public init(limit: Int) { self.limit = limit }
}

public struct FileTooLarge: Error, Equatable, Sendable {
    public var limit: Int64
    public init(limit: Int64) { self.limit = limit }
}

/// What a new bot is made from: the models the computer offers, and its default.
public struct NewBotOptions: Hashable, Sendable {
    public var models: [ModelChoice]
    public var defaultModel: String?
    public init(models: [ModelChoice], defaultModel: String? = nil) { self.models = models; self.defaultModel = defaultModel }
}

/// How a background agent ended, as the desktop tells it (`agent-end.ts`): each end its own words. An end this build doesn't
/// know is `ended`, never `finished`.
public enum AgentEnd: Hashable, Sendable {
    case finished, stopped, declined, stalled, signIn, crashed, failed, ended

    /// The end a protocol stop reason names (`agent_finished.stopReason`).
    public init(reason: String?) {
        switch reason {
        case "end_turn": self = .finished
        case "stopped", "cancelled", "aborted": self = .stopped
        case "refusal": self = .declined
        case "stalled": self = .stalled
        case "sign-in": self = .signIn
        case "crashed": self = .crashed
        case "error": self = .failed
        default: self = .ended
        }
    }

    /// The words after the agent's name: "Codex finished", "Codex needs sign-in".
    public var phrase: String {
        switch self {
        case .finished: return "finished"
        case .stopped: return "was stopped"
        case .declined: return "declined (the model refused)"
        case .stalled: return "stopped making progress"
        case .signIn: return "needs sign-in"
        case .crashed: return "crashed"
        case .failed: return "failed"
        case .ended: return "ended"
        }
    }
}

/// An agent's report as the conversation draws it: its title (the agent's name, and how it ended when it did), then its words
/// as the agent's reply. A report with no words is the title alone, a short centred note.
public enum AgentReport {
    /// "Codex finished", "Codex needs sign-in"; with no end (an agent's message while it works), the name alone.
    public static func title(backend: String?, end: AgentEnd?) -> String {
        let name = AgentLook.of(backend).name
        return end.map { "\(name) \($0.phrase)" } ?? name
    }

    /// A background agent's end (`agent_finished`).
    public static func finished(id: String, backend: String?, end: AgentEnd, text: String, at: Int64, agent: String? = nil) -> ChatMessage {
        let title = title(backend: backend, end: end)
        if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return forBot(ChatMessage(id: id, role: .note, text: title, at: at, agent: agent, backend: backend)) }
        return forBot(ChatMessage(id: id, role: .agent, text: text, at: at, title: title, agent: agent, backend: backend))
    }

    /// A background agent's message while it works (`agent_message`): its words with its name and no end; none, nothing to draw.
    public static func message(id: String, backend: String?, text: String, at: Int64, agent: String? = nil) -> ChatMessage? {
        text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : forBot(ChatMessage(id: id, role: .agent, text: text, at: at, title: title(backend: backend, end: nil), agent: agent, backend: backend))
    }

    /// An agent that wasn't started (`agent_start_refused`): the bot is told, and says itself what the person should know.
    public static func notStarted(id: String, backend: String, reason: String, at: Int64) -> ChatMessage {
        forBot(ChatMessage(id: id, role: .note, text: DeliveryWords.agentNotStarted(backend: AgentLook.of(backend).name, reason: reason), at: at, backend: backend))
    }

    /// A coding agent its bot started is up (`agent_opened`): its session's block, as the bot's own, where it stands in the chat.
    public static func opened(id: String, session: String, backend: String?, title: String?, at: Int64) -> ChatMessage {
        struct Block: Encodable { let type = "session", id: String, title: String }
        let name = title.map { $0.components(separatedBy: .controlCharacters).joined(separator: " ") }.map { String($0.prefix(120)) } ?? AgentLook.of(backend).name
        let block = (try? JSONEncoder().encode(Block(id: session, title: name))).map { String(decoding: $0, as: UTF8.self) } ?? "{}"
        var message = ChatMessage(id: id, role: .agent, text: "```moss-bot\n\(block)\n```", at: at)
        message.opened = session
        return message
    }

    private static func forBot(_ m: ChatMessage) -> ChatMessage { var m = m; m.forBot = true; return m }

    /// An agent's message names no backend; one of the same agent's other items on the page (its end) may. Such a message
    /// takes that backend's name; with none, it stays "Agent".
    public static func named(_ messages: [ChatMessage]) -> [ChatMessage] {
        var backends: [String: String] = [:]
        for m in messages { if let a = m.agent, let b = m.backend { backends[a] = b } }
        guard !backends.isEmpty else { return messages }
        return messages.map { m in
            guard m.role == .agent, m.backend == nil, let a = m.agent, let b = backends[a] else { return m }
            var n = m; n.backend = b; n.title = title(backend: b, end: nil); return n
        }
    }
}
