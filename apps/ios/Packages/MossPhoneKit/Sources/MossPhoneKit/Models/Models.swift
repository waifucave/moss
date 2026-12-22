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
    public init(id: String, name: String, model: String? = nil, effort: String? = nil, face: BotFaceSpec? = nil,
                state: BotState? = nil, computer: String? = nil, mainSession: String) {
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
        public init(header: String? = nil, text: String, options: [String]) { self.header = header; self.text = text; self.options = options }
    }
    public var callId: String
    /// Every question of the call (up to four).
    public var parts: [Part]
    public var state: State
    /// The first question's text: what an answer's caption names the call by.
    public var text: String { parts.first?.text ?? "" }
    public init(callId: String, parts: [Part], state: State = .open) { self.callId = callId; self.parts = parts; self.state = state }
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
    /// `ok`, `too_large` or `unchecked`, as the engine recorded it.
    public var state: String
    public var size: Int64?
    public var preview: String?
    public init(n: Int, name: String, picture: Bool, state: String, size: Int64? = nil, preview: String? = nil) {
        self.n = n; self.name = name; self.picture = picture; self.state = state; self.size = size; self.preview = preview
    }
}

public struct ChatMessage: Identifiable, Hashable, Sendable {
    public var id: String
    public var role: MessageRole
    public var text: String
    /// Epoch milliseconds.
    public var at: Int64
    /// The device a user message came from (`from <device>`), when it was not this phone.
    public var device: String?
    /// A file the message carries, drawn as its own card.
    public var file: ChatFile?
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
    public var backend: String?
    /// A note about a command that waited for the person (`role == .note`): how it stands, drawn as the person's own
    /// sentence and the command below it; `text` stays the note's label and words, for a phone that can't read it.
    public var approval: CommandApproval?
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

    public static func report(id: String, title: String, text: String, at: Int64) -> ChatMessage {
        var message = ChatMessage(id: id, role: .agent, text: text, at: at, title: title)
        message.markdownOnly = true
        return message
    }

    public static func routine(id: String, name: String?, text: String, failed: Bool, at: Int64) -> ChatMessage {
        let label = name?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let title = (label.isEmpty ? "Routine" : label) + (failed ? " failed" : "")
        return report(id: id, title: title, text: text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "No result was returned." : text, at: at)
    }

    public init(id: String, role: MessageRole, text: String, at: Int64, device: String? = nil, file: ChatFile? = nil,
                question: AskedQuestion? = nil, answersQuestion: String? = nil, title: String? = nil, agent: String? = nil, backend: String? = nil,
                approval: CommandApproval? = nil, delivery: Delivery? = nil, files: [ChatReplyFile] = [], replyCaption: String? = nil, thinking: ThinkingBlock? = nil) {
        self.id = id; self.role = role; self.text = text; self.at = at; self.device = device; self.file = file
        self.question = question; self.answersQuestion = answersQuestion; self.title = title; self.agent = agent; self.backend = backend
        self.approval = approval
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
    public init(tasks: Int, children: Int) { self.tasks = tasks; self.children = children }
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
        if let w = waiting, w.tasks + w.children > 0 { return .waiting }
        return .still
    }
}

/// A session as `session.list` serves it (`SessionView`, the fields the phone draws).
public struct SessionRow: Identifiable, Codable, Hashable, Sendable {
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
    /// The icon the person gave this session (a short id of the icon set, `session.icon`); `nil` shows the default pick.
    public var icon: String?
    /// The session's stored approval level as `session.list` serves it (a bare string; a chat session's is the internal "chat").
    /// Read only here: the phone may not set it. `PermissionLevel.of(level:)` says which level it is, if any.
    public var level: String?

    public init(id: String, kind: String = "coding", bot: String? = nil, parent: String? = nil, computer: String,
                title: String? = nil, status: SessionStatus, startedAt: Int64, updatedAt: Int64, backend: String? = nil,
                model: String? = nil, root: String? = nil, branch: String? = nil, changes: Int? = nil,
                needsYou: NeedsYou? = nil, waiting: SessionWaiting? = nil, archived: Bool? = nil, pinned: Bool? = nil, icon: String? = nil, level: String? = nil,
                codingProject: CodingProject? = nil, failure: String? = nil) {
        self.id = id; self.kind = kind; self.bot = bot; self.parent = parent; self.computer = computer; self.title = title
        self.status = status; self.startedAt = startedAt; self.updatedAt = updatedAt; self.backend = backend
        self.model = model; self.root = root; self.branch = branch; self.changes = changes; self.needsYou = needsYou
        self.waiting = waiting; self.archived = archived; self.pinned = pinned; self.icon = icon; self.level = level
        self.codingProject = codingProject; self.failure = failure
    }

    public var motion: SessionMotion { sessionMotion(status: status, waiting: waiting) }
    /// The project the desktop's sidebar groups it under: its root folder's own name.
    public var project: String {
        guard let root, let last = root.split(separator: "/").last else { return "" }
        return String(last)
    }
}

// MARK: Cards

/// A sealed field's content (`SealedValue`). The phone draws what the card hash covers and cuts nothing silently.
public enum SealedValue: Codable, Hashable, Sendable {
    case text(String)
    case code(String, language: String?)
    case list([String])
    case rows([Row])
    public struct Row: Codable, Hashable, Sendable {
        public var label: String
        public var value: String
        public init(label: String, value: String) { self.label = label; self.value = value }
    }

    private enum Keys: String, CodingKey { case type, text, code, language, items, rows }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        switch try c.decode(String.self, forKey: .type) {
        case "text": self = .text(try c.decode(String.self, forKey: .text))
        case "code": self = .code(try c.decode(String.self, forKey: .code), language: try c.decodeIfPresent(String.self, forKey: .language))
        case "list": self = .list(try c.decode([String].self, forKey: .items))
        case "rows": self = .rows(try c.decode([Row].self, forKey: .rows))
        default: throw DecodingError.dataCorruptedError(forKey: .type, in: c, debugDescription: "unknown sealed field type")
        }
    }
    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: Keys.self)
        switch self {
        case .text(let t): try c.encode("text", forKey: .type); try c.encode(t, forKey: .text)
        case .code(let s, let l): try c.encode("code", forKey: .type); try c.encode(s, forKey: .code); try c.encodeIfPresent(l, forKey: .language)
        case .list(let i): try c.encode("list", forKey: .type); try c.encode(i, forKey: .items)
        case .rows(let r): try c.encode("rows", forKey: .type); try c.encode(r, forKey: .rows)
        }
    }
}

/// A sealed button. The label is a plain string or a map by language on the wire; the phone keeps the one it shows.
public struct CardOption: Codable, Hashable, Identifiable, Sendable {
    public enum Kind: String, Codable, Sendable { case approve, deny }
    public var id: String
    public var kind: Kind
    public var label: String
    public var rememberAlways: Bool

    public init(id: String, kind: Kind, label: String, rememberAlways: Bool = false) {
        self.id = id; self.kind = kind; self.label = label; self.rememberAlways = rememberAlways
    }
    private enum Keys: String, CodingKey { case id, kind, label, remember }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        id = try c.decode(String.self, forKey: .id)
        kind = try c.decode(Kind.self, forKey: .kind)
        if let s = try? c.decode(String.self, forKey: .label) {
            label = s
        } else {
            let map = try c.decode([String: String].self, forKey: .label)
            let preferred = Locale.preferredLanguages.first.map { String($0.prefix(2)) } ?? "en"
            label = map[preferred] ?? map["en"] ?? map.values.sorted().first ?? id
        }
        rememberAlways = (try c.decodeIfPresent(String.self, forKey: .remember)) == "always"
    }
    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: Keys.self)
        try c.encode(id, forKey: .id); try c.encode(kind, forKey: .kind); try c.encode(label, forKey: .label)
        if rememberAlways { try c.encode("always", forKey: .remember) }
    }
}

/// A pending card (`Card`). `hash` is what the answer is signed over; the client keeps it with the card.
public struct Card: Identifiable, Codable, Hashable, Sendable {
    public var id: String
    public var kind: String
    public var computer: String?
    public var session: String?
    public var bot: String?
    public var origin: String?
    public var issuedAt: Int64
    public var expiresAt: Int64
    public var hash: String
    public var fields: [String: SealedValue]
    public var options: [CardOption]
    /// A plugin OK's checkboxes (`children`), one per child plugin (and its parts beside its bot): drawn on the card, and
    /// the ticked ones go with the answer (signed with it), as the desktop's card does.
    public var children: [Child]?
    public struct Child: Codable, Hashable, Sendable {
        public var id: String
        public var label: String
        public var checked: Bool
        public init(id: String, label: String, checked: Bool) { self.id = id; self.label = label; self.checked = checked }
        /// A checkbox's label as one line: every line break (and line or paragraph separator) shown as a visible ⏎, so
        /// a label can never draw what looks like a second checkbox under the first ("Calendar\n☐ Send email as you").
        public static func oneLine(_ label: String) -> String {
            var out = ""
            for s in label.unicodeScalars {
                switch s.value {
                case 0x0A, 0x0B, 0x0C, 0x0D, 0x85, 0x2028, 0x2029: out += " ⏎ "
                default: out.unicodeScalars.append(s)
                }
            }
            return out
        }
        /// How two labels are compared for reading the same: as drawn (one line, the visible-text rule), spaces and line
        /// breaks at either end dropped.
        static func compared(_ label: String) -> String {
            oneLine(Sealed.visible(label).trimmingCharacters(in: .whitespacesAndNewlines)).trimmingCharacters(in: .whitespaces)
        }
        private enum Keys: String, CodingKey { case id, label, checked }
        /// The label is the protocol's `Text`: a string, or one per language (English first, else the first in order).
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: Keys.self)
            id = try c.decode(String.self, forKey: .id)
            checked = try c.decode(Bool.self, forKey: .checked)
            if let s = try? c.decode(String.self, forKey: .label) { label = s }
            else {
                let byLanguage = try c.decode([String: String].self, forKey: .label)
                guard let s = byLanguage["en"] ?? byLanguage.keys.sorted().first.flatMap({ byLanguage[$0] }) else {
                    throw DecodingError.dataCorruptedError(forKey: .label, in: c, debugDescription: "a label with no text")
                }
                label = s
            }
        }
    }

    public init(id: String, kind: String, computer: String? = nil, session: String? = nil, bot: String? = nil,
                origin: String? = nil, issuedAt: Int64, expiresAt: Int64, hash: String,
                fields: [String: SealedValue], options: [CardOption], children: [Child]? = nil) {
        self.id = id; self.kind = kind; self.computer = computer; self.session = session; self.bot = bot
        self.origin = origin; self.issuedAt = issuedAt; self.expiresAt = expiresAt; self.hash = hash
        self.fields = fields; self.options = options; self.children = children
    }

    public var title: String { text("title") ?? "Needs your answer" }
    /// The protocol's sealed field names (`CARD_FIELD_NAMES`, approvals.ts), in its order: a card is drawn with every one it carries.
    public static let fieldNames = ["title", "what", "command", "computer", "risk", "reason", "source", "host", "paths", "detail", "expires", "rule"]
    /// The fields drawn under the heading (title and what), in the protocol's order.
    public static var bodyFields: [String] { fieldNames.filter { $0 != "title" && $0 != "what" } }
    /// The phone can draw all of it: every field it carries is one the phone draws, the heading's two are text, each
    /// checkbox has a label and its own id, and it isn't too large to read on a phone. Otherwise it is answered on the
    /// computer (no buttons here). An unknown sealed field is never drawn: such a card always goes to the computer.
    public var drawnWhole: Bool {
        fields.keys.allSatisfy(Card.fieldNames.contains)
            && fields["title"].map { if case .text = $0 { return true } else { return false } } ?? true
            && fields["what"].map { if case .text = $0 { return true } else { return false } } ?? true
            && (children ?? []).allSatisfy { !$0.id.isEmpty && !$0.label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
            && Set((children ?? []).map(\.id)).count == (children ?? []).count
            // Two checkboxes that read the same can't be told apart on the phone (spaces at either end don't tell them
            // apart either): answered on the computer.
            && Set((children ?? []).map { Card.Child.compared($0.label) }).count == (children ?? []).count
            // A label too long to be on screen whole at the largest text size: answered on the computer.
            && (children ?? []).allSatisfy { Card.Child.oneLine(Sealed.visible($0.label)).count <= Cut.checkboxLabel }
            && characters <= Card.tooLargeCharacters
    }

    /// How much a field shows before it is cut (and says so, offering the rest in place).
    public enum Cut {
        public static let text = 600
        public static let code = 800
        public static let items = 8
        /// A checkbox's label, drawn whole (never cut): at the largest text size about 120 characters still fit on a
        /// phone's screen with the box; a longer one sends the card to the computer.
        public static let checkboxLabel = 120
    }
    /// A card with more text than this is too long to read on a phone: answered on the computer.
    public static let tooLargeCharacters = 40_000
    var characters: Int {
        fields.values.reduce(0) { n, v in
            switch v {
            case .text(let t): return n + t.count
            case .code(let c, _): return n + c.count
            case .list(let i): return n + i.reduce(0) { $0 + $1.count }
            case .rows(let r): return n + r.reduce(0) { $0 + $1.label.count + $1.value.count }
            }
        } + (children ?? []).reduce(0) { $0 + $1.label.count }
    }
    /// The fields shown cut, which the person must open once before the card can be answered: what is approved is what was on screen.
    public var cutFields: Set<String> {
        var out = Set<String>()
        for name in Card.bodyFields {
            guard let v = fields[name] else { continue }
            switch v {
            case .text(let t): if name != "computer", Sealed.visible(t).count > Cut.text { out.insert(name) }
            case .code(let c, _): if Sealed.visible(c).count > Cut.code { out.insert(name) }
            case .list(let i): if i.count > Cut.items { out.insert(name) }
            case .rows(let r): if r.count > Cut.items { out.insert(name) }
            }
        }
        // The heading's `what` is cut like the rest (the title is short by its nature and drawn whole).
        if case .text(let t)? = fields["what"], Sealed.visible(t).count > Cut.text { out.insert("what") }
        // A plugin OK's checkboxes are cut like a list: more than eight, and the rest is opened and read before Allow.
        if (children?.count ?? 0) > Cut.items { out.insert(Card.childrenField) }
        return out
    }
    /// The name the checkboxes go by where a field's name would (opening them, reading them to their end).
    public static let childrenField = "children"
    /// The checkboxes ticked when the card arrived (the engine's own defaults).
    public var checkedByDefault: Set<String> { Set((children ?? []).filter(\.checked).map(\.id)) }
    public var what: String? { text("what") }
    private func text(_ name: String) -> String? {
        if case .text(let t)? = fields[name] { return t }
        return nil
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
    public init(id: String = "default", name: String, deviceName: String, lastSeen: Int64? = nil) {
        self.id = id; self.name = name; self.deviceName = deviceName; self.lastSeen = lastSeen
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
    public init(id: String, name: String, deviceName: String, lastSeen: Int64? = nil, isActive: Bool = false, reachable: Bool? = nil) {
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

public enum PairingError: Error, Equatable, Sendable { case unreadableCode, expired, wordsDoNotMatch, computerDeclined, unreachable, openInOtherApp(PhoneApp) }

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

public struct PhoneRoutine: Identifiable, Decodable, Sendable {
    public struct Trigger: Decodable, Sendable {
        public let summary: String
        public init(summary: String) { self.summary = summary }
    }
    public let id, bot, name, state: String
    public let triggers: [Trigger]
    public let lastRunAt: Int64?
    public let nextRunAt: Int64?
    public let pausedWhy: String?
    public init(id: String, bot: String, name: String, state: String, triggers: [Trigger], lastRunAt: Int64? = nil, nextRunAt: Int64? = nil, pausedWhy: String? = nil) {
        self.id = id; self.bot = bot; self.name = name; self.state = state
        self.triggers = triggers; self.lastRunAt = lastRunAt; self.nextRunAt = nextRunAt; self.pausedWhy = pausedWhy
    }
}

/// What the engine tells a phone as it happens (the `receives` list of the remote allowlist, boiled down to what screens use).
public enum EngineEvent: Hashable, Sendable {
    case activity(PhoneActivity)
    case answerFinished
    case botChanged(Bot)
    case botSummaryChanged(BotSummary)
    /// A turn's one status line for a bot or session; `nil` when the turn ended.
    case statusLine(subject: String, line: String?)
    /// What a bot is doing right now, in the engine's words, while its turn runs (`turn_step`); `nil`: it has answered.
    case turnStep(subject: String, text: String?)
    /// The next whole bubbles of the answer a bot is writing (`reply_bubble`); `first`: they begin it.
    case replyBubble(subject: String, text: String, first: Bool)
    case toolActivity(subject: String, callId: String, icon: MossIcon?)
    case message(subject: String, ChatMessage)
    /// A message already shown changed how it stands (`message_delivery`, or a `turn_started` naming it): its mark now, `nil` for none.
    case delivered(subject: String, id: String, mark: Delivery?)
    case sessionChanged(SessionRow)
    case sessionLink(SessionConnection)
    case cardRequested(Card)
    case cardResolved(id: String)
    case connection(ConnectionState)
    /// A question was asked or closed (answered or skipped, here or on another device) in this session: re-read what is open.
    case questionChanged(subject: String)
    /// A question in this session closed: how (the conversation updates the question where it was asked).
    case questionResolved(subject: String, callId: String, state: AskedQuestion.State)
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
    /// The phone can't draw the card whole (or the person hasn't opened every cut field): answered on the computer.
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
    public init(id: String, name: String, canOrchestrate: Bool = false) {
        self.id = id; self.name = name; self.canOrchestrate = canOrchestrate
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
    public init(id: String, name: String, efforts: [String] = [], defaultEffort: String? = nil, variantOf: ModelVariant? = nil) {
        self.id = id; self.name = name; self.efforts = efforts; self.defaultEffort = defaultEffort; self.variantOf = variantOf
    }
    /// The same row for the pickers' grouping.
    public var choice: ModelChoice { ModelChoice(id: id, name: name, efforts: efforts, variantOf: variantOf) }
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
    public var backend: String
    public var computer: String
    public var root: String
    public var model: String?
    public var effort: String?
    public var projectName: String?
    public init(backend: String, computer: String, root: String, model: String? = nil, effort: String? = nil, projectName: String? = nil) {
        self.backend = backend; self.computer = computer; self.root = root; self.model = model; self.effort = effort
        self.projectName = projectName
    }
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
    public init(id: String, name: String, efforts: [String] = [], variantOf: ModelVariant? = nil, shortName: String? = nil, usual: Bool? = nil) {
        self.shortName = shortName
        self.usual = usual
        self.id = id; self.name = name; self.efforts = efforts; self.variantOf = variantOf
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
        public init(header: String? = nil, text: String, options: [Option], multiSelect: Bool = false) {
            self.header = header; self.text = text; self.options = options; self.multiSelect = multiSelect
        }
    }
    public var callId: String
    public var questions: [Part]
    public var id: String { callId }
    /// The first question's text: what a caption or a log line names the call by.
    public var text: String { questions.first?.text ?? "" }
    /// Each answer is keyed by its question's text, so two questions with one text would share one answer: such a call
    /// (an older engine may still send one) is answered on the computer, never here.
    public var answerableHere: Bool { !questions.isEmpty && Set(questions.map(\.text)).count == questions.count }
    public init(callId: String, questions: [Part]) { self.callId = callId; self.questions = questions }
    /// A call asking one question.
    public init(callId: String, header: String? = nil, text: String, options: [Option], multiSelect: Bool = false) {
        self.init(callId: callId, questions: [Part(header: header, text: text, options: options, multiSelect: multiSelect)])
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
        if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return ChatMessage(id: id, role: .note, text: title, at: at, agent: agent, backend: backend) }
        return ChatMessage(id: id, role: .agent, text: text, at: at, title: title, agent: agent, backend: backend)
    }

    /// A background agent's message while it works (`agent_message`): its words with its name and no end; none, nothing to draw.
    public static func message(id: String, backend: String?, text: String, at: Int64, agent: String? = nil) -> ChatMessage? {
        text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : ChatMessage(id: id, role: .agent, text: text, at: at, title: title(backend: backend, end: nil), agent: agent, backend: backend)
    }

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
