import Foundation

// MARK: Cards

/// A field's content as the phone draws it: one of the four the protocol has (`SealedValue`), or a picture. What a card holds in any
/// other shape is read into one of these with nothing left out (`CardReadable`).
public enum SealedValue: Hashable, Sendable {
    case text(String)
    case code(String, language: String?)
    case list([String])
    case rows([Row])
    case picture(mime: String, data: Data)
    public struct Row: Hashable, Sendable {
        public var label: String
        public var value: String
        public init(label: String, value: String) { self.label = label; self.value = value }
    }
    /// Words though they came as code (a task a bot wrote for an agent, a bot's instructions): drawn as ordinary text.
    var isProse: Bool { if case .code(_, let l) = self { return l == "text" || l == "markdown" } else { return false } }
}

/// One of a card's answers. A kind this phone has never heard of keeps the engine's label and answers with its own id; it is held
/// back like an approval until the card was read.
public struct CardOption: Hashable, Identifiable, Sendable {
    public enum Kind: Hashable, Sendable { case approve, deny, other(String) }
    public var id: String
    public var kind: Kind
    public var label: String
    public var rememberAlways: Bool
    /// Behind the card's "More options".
    public var more: Bool

    public init(id: String, kind: Kind, label: String, rememberAlways: Bool = false, more: Bool = false) {
        self.id = id; self.kind = kind; self.label = label; self.rememberAlways = rememberAlways; self.more = more
    }
}

/// A pending card (`Card`). `hash` is what the answer is signed over; the client keeps it with the card.
///
/// No card is a dead end: whatever the engine sends is read (`read(json:hash:clean:)`) into fields the phone can draw and answers it
/// can offer. Only a card that is broken (`broken`) offers no approval, and it says what is wrong.
public struct Card: Identifiable, Hashable, Sendable {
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
    /// The card in the engine's own words (`Card.say`), when it sent them.
    public var say: Say?
    /// The card asks whether an app ("app"), or the person's mouse and keyboard ("foreground"), may be used, and the app's row in Settings
    /// (`AccessCard`).
    public var access: String?
    public var accessRow: String?
    /// The environment that takes the answer, while it can't be reached.
    public var away: String?
    /// Whether it asks about writing the file at `path` of the session's folder: what a file saved into another environment's folder waits for.
    func asksToWrite(_ path: String, in session: String) -> Bool {
        guard self.session == session, kind == "tool" else { return false }
        let at: [String] = switch fields["paths"] { case .list(let all): all; case .code(let one, _): [one]; default: [] }
        return at.count == 1 && at[0].hasSuffix("/" + path)
    }
    /// The session of the coding agent that asks: a press on the card opens it.
    public var agentSession: String? { kind == "agent-permission" ? session : nil }
    /// Something of the card that couldn't be read at all, said in a few words; the card then can't be approved.
    public var unreadable: String?

    /// How the engine describes a card to a screen that knows nothing about its kind.
    public struct Say: Hashable, Sendable {
        /// The one sentence of what is asked ("Cook wants to start OpenCode on Beta").
        public var ask: String
        /// A heading for each field, by its name.
        public var labels: [String: String]
        /// What the "always" answer would keep, in one line.
        public var always: String?
        /// The fields those sentences already say in full: kept behind "Show everything".
        public var said: Set<String>
        /// The same in two lines: a short question ("Run a command?"), and who wants what in one sentence. An older engine sends neither.
        public var title: String?
        public var line: String?
        /// The fields that always stand open under them: what runs, is written or is sent.
        public var acts: [String]?
        /// That the sentence is the asker's own words about its call.
        public var words: String?
        public init(ask: String, labels: [String: String] = [:], always: String? = nil, said: Set<String> = [], title: String? = nil, line: String? = nil, acts: [String]? = nil, words: String? = nil) {
            self.ask = ask; self.labels = labels; self.always = always; self.said = said; self.title = title; self.line = line; self.acts = acts; self.words = words
        }
    }

    public struct Child: Hashable, Sendable {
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
        /// How a label reads, to find two that read the same: spaces and line breaks at the ends dropped, runs of them one.
        static func reads(_ label: String) -> String {
            oneLine(Sealed.visible(label)).replacingOccurrences(of: "⏎", with: " ").split(whereSeparator: \.isWhitespace).joined(separator: " ")
        }
    }

    public init(id: String, kind: String, computer: String? = nil, session: String? = nil, bot: String? = nil,
                origin: String? = nil, issuedAt: Int64, expiresAt: Int64, hash: String,
                fields: [String: SealedValue], options: [CardOption], children: [Child]? = nil, say: Say? = nil) {
        self.id = id; self.kind = kind; self.computer = computer; self.session = session; self.bot = bot
        self.origin = origin; self.issuedAt = issuedAt; self.expiresAt = expiresAt; self.hash = hash
        self.fields = fields; self.options = options; self.children = children; self.say = say
    }

    /// A card from its JSON exactly as the core checked it against its hash, every string through `clean` (the core's visible-text
    /// rule). Nil only for something that isn't a card at all (no JSON object, no id).
    public static func read(json: String, hash: String? = nil, clean: (String) -> String = { $0 }) -> Card? {
        guard let raw = JSONValue(json: json), case .object(let o) = raw, let id = o["id"]?.string else { return nil }
        // Ids, kinds and languages are matched as they came; what is drawn is cleaned.
        var fields: [String: SealedValue] = [:]
        func cleaned(_ v: JSONValue) -> SealedValue {
            if case .code(let c, let l) = CardReadable.value(v) { return .code(clean(c), language: l) }
            return CardReadable.value(v.mapStrings(clean))
        }
        if case .object(let f)? = o["fields"] { for (name, v) in f { fields[name] = cleaned(v) } }
        for (name, v) in CardReadable.extras(o) { fields[fields[name] == nil ? name : "\(name) 2"] = cleaned(v) }

        var unreadable: String?
        var options: [CardOption] = []
        for x in o["options"]?.array ?? [] {
            guard let oid = x["id"]?.string, !oid.isEmpty else { unreadable = "One of its answers came without a name."; continue }
            let kind: CardOption.Kind
            switch x["kind"]?.string { case "approve": kind = .approve; case "deny": kind = .deny; case let k: kind = .other(k ?? "") }
            options.append(.init(id: oid, kind: kind, label: clean(CardReadable.words(x["label"]) ?? CardReadable.humanLabel(oid)), rememberAlways: x["remember"]?.string == "always", more: x["more"] == .bool(true)))
        }
        var children: [Child] = []
        for x in o["children"]?.array ?? [] {
            guard let cid = x["id"]?.string, !cid.isEmpty else { unreadable = "One of its boxes came without a name."; continue }
            children.append(.init(id: cid, label: clean(CardReadable.words(x["label"]) ?? ""), checked: x["checked"] == .bool(true)))
        }
        var card = Card(id: id, kind: o["kind"]?.string ?? "", computer: o["computer"]?.string.map(clean), session: o["session"]?.string, bot: o["bot"]?.string,
                        origin: o["origin"]?.string, issuedAt: o["issuedAt"]?.integer ?? 0, expiresAt: o["expiresAt"]?.integer ?? Int64.max,
                        hash: hash ?? o["hash"]?.string ?? "", fields: fields, options: options, children: children.isEmpty ? nil : children)
        if let s = o["say"], let ask = CardReadable.words(s["ask"]) {
            var labels: [String: String] = [:]
            if case .object(let l)? = s["labels"] { for (k, v) in l { if let t = CardReadable.words(v) { labels[k] = clean(t) } } }
            card.say = Say(ask: clean(ask), labels: labels, always: CardReadable.words(s["always"]).map(clean), said: Set((s["said"]?.array ?? []).compactMap(\.string)),
                           title: CardReadable.words(s["title"]).map(clean), line: CardReadable.words(s["line"]).map(clean),
                           acts: s["acts"]?.array.map { $0.compactMap(\.string) }, words: CardReadable.words(s["words"]).map(clean))
        }
        card.access = o["access"]?.string; card.accessRow = o["accessRow"]?.string
        card.away = o["away"]?.string.map(clean)
        card.unreadable = unreadable
        return card
    }

    // MARK: What is drawn

    /// The protocol's sealed field names (`CARD_FIELD_NAMES`, approvals.ts), in its order: the order fields are drawn in. Any other
    /// field follows them, by name.
    public static let fieldNames = ["title", "what", "command", "computer", "risk", "reason", "source", "host", "paths", "detail", "expires", "rule"]
    /// The headings of those fields for a card the engine sent without its own.
    static let labels = ["title": "What", "what": "Tool", "command": "Command", "computer": "Environment", "risk": "Risk", "reason": "Why", "source": "From", "host": "Site",
                         "paths": "Files", "detail": "Details", "expires": "Expires", "rule": "What Always would keep"]
    /// Every field the card carries, in the order they are drawn: none is skipped.
    var drawnNames: [String] {
        Card.fieldNames.filter { fields[$0] != nil } + fields.keys.filter { !Card.fieldNames.contains($0) }.sorted(by: CardReadable.byUnits)
    }
    /// A field's heading: the engine's own, else the one this phone knows, else its name as words.
    func label(_ name: String) -> String {
        if let l = say?.labels[name] { return l }
        return Card.labels[name] ?? CardReadable.humanLabel(name)
    }
    /// A field's value as it is drawn (a tool call's input as rows, never as JSON).
    func shown(_ name: String) -> SealedValue? { fields[name].map(CardReadable.input) }

    /// The words at the top: the engine's short question, else its sentence, else the card's title.
    public var heading: String { say?.title ?? say?.ask ?? title }
    public var title: String { text("title") ?? "Needs your answer" }
    public var what: String? { text("what") }
    private func text(_ name: String) -> String? { if case .text(let t)? = fields[name] { return t } else { return nil } }

    /// The lines right under the heading, in ordinary words: a title that says more than the sentence, and what the card asks.
    var lines: [String] {
        guard say?.line == nil else { return [] }
        return ["title", "what"].filter { name in
            guard let t = text(name), say?.said.contains(name) != true else { return false }
            return name == "title" ? say != nil && t != heading : true
        }
    }
    /// What "Always" would keep, in one line: the engine's, else from the rule an older engine sent as a table. Only the kinds of rule
    /// this phone can say as the engine does (`alwaysLine` in card-words.ts; `CardDrawingTests` holds them together): any other
    /// keeps its table.
    var always: String? {
        guard options.contains(where: \.rememberAlways) else { return nil }
        if let a = say?.always { return a }
        guard case .rows(let r)? = fields["rule"] else { return nil }
        var v: [String: String] = [:]
        for row in r { v[row.label] = row.value }
        guard r.count == 4, let kind = v["kind"], let target = v["target"], let bot = v["bot"], let computers = v["computers"] else { return nil }
        let on = computers.isEmpty ? "" : " on " + computers.split(separator: "\n").joined(separator: " and ")
        let act: String
        switch kind {
        case "command": act = "run exactly this command\(on), in any folder"
        case "file": act = "change \(target)\(on)"
        case "tool": act = target.hasPrefix("Start ") ? "start \(target.dropFirst(6))\(on)" : "use \(target)\(on), whatever it is given"
        default: return nil
        }
        return "Always: \(bot.isEmpty ? "your own sessions" : CardReadable.humanLabel(bot)) may \(act)"
    }
    /// The fields the sentences above already say in full: kept behind "Show everything".
    var saidNames: [String] {
        drawnNames.filter { name in
            if name == "rule" { return always != nil }
            if say != nil { return say!.said.contains(name) }
            return name == "computer" && footerComputer != nil
        }
    }
    /// A command, a file or folder says what it is; any other field that stands open keeps its heading (a `command` may be a model, or a bot's instructions).
    func saysItself(_ name: String) -> Bool { (name == "command" || name == "paths") && ["Command", "Files", "Folder", "File"].contains(label(name)) }
    /// What stands open on the card: the engine's own list, else the command to run or the one file or folder to change, without which the
    /// sentence says too little to answer. (Without the list only on a card for a tool: elsewhere a field of that name is something longer, a bot's instructions.)
    var acts: [String] {
        if let acts = say?.acts { return acts.filter { fields[$0] != nil } }
        guard kind == "tool" || kind == "agent-permission" else { return [] }
        return bodyFields.filter { name in
            if name == "command" { return true }
            guard name == "paths" else { return false }
            if case .list(let all)? = shown(name) { return all.count == 1 }
            return true
        }
    }
    /// The fields drawn under the heading, each with its own.
    public var bodyFields: [String] {
        let top = Set(lines), said = Set(saidNames)
        return drawnNames.filter { !top.contains($0) && !said.contains($0) && !($0 == "title" && text("title") != nil && (say == nil || text("title") == heading)) }
    }
    /// Without the engine's words, the environment goes in the footer.
    var footerComputer: String? {
        guard say == nil else { return nil }
        switch fields["computer"] { case .text(let t)?: return t; case .code(let c, _)?: return c; default: return nil }
    }

    /// Why this card can't be approved here, in one line, or nil. Only a card that is broken: no answer to give, an answer or a box
    /// with nothing to call it by, two boxes that are one and the same. Everything else is drawn and answered.
    public var broken: String? {
        if let u = unreadable { return u }
        if options.isEmpty { return "It came without any answers." }
        if Set(options.map(\.id)).count != options.count { return "Two of its answers are one and the same." }
        if Set((children ?? []).map(\.id)).count != (children ?? []).count { return "Two of its boxes are one and the same." }
        return nil
    }
    /// Whether all of it is drawn here and it can be answered.
    public var drawnWhole: Bool { broken == nil }

    /// Each checkbox's words, one line each: two that read the same carry their ids, one with no name goes by its id.
    public var childLines: [String: String] {
        var times: [String: Int] = [:]
        for c in children ?? [] { times[Child.reads(c.label), default: 0] += 1 }
        var out: [String: String] = [:]
        for c in children ?? [] {
            let line = Child.oneLine(Sealed.visible(c.label)), same = Child.reads(c.label)
            out[c.id] = same.isEmpty ? c.id : times[same]! > 1 ? "\(line) (\(c.id))" : line
        }
        return out
    }

    /// How much a field shows before it is cut (and says so, offering the rest in place).
    public enum Cut {
        public static let text = 600
        public static let code = 800
        public static let items = 8
        /// The longest one row or list line shows before the field counts as cut.
        public static let line = 600
        /// A checkbox's label longer than this may not fit a screen whole: it counts as seen once its end was.
        public static let checkboxLabel = 120
    }
    static func isCut(_ v: SealedValue) -> Bool {
        switch v {
        case .text(let t): return Sealed.visible(t).count > Cut.text
        case .code(let c, _): return Sealed.visible(c).count > (v.isProse ? Cut.text : Cut.code)
        case .list(let i): return i.count > Cut.items || i.contains { Sealed.visible($0).count > Cut.line }
        case .rows(let r): return r.count > Cut.items || r.contains { Sealed.visible($0.value).count > Cut.line }
        case .picture: return false
        }
    }
    /// The fields shown cut, which the person must open once before the card can be answered: what is approved is what was on screen.
    public var cutFields: Set<String> {
        var out = Set((lines + bodyFields + acts).filter { shown($0).map(Card.isCut) ?? false })
        // A plugin OK's checkboxes are cut like a list: more than eight, and the rest is opened and read before Allow.
        if (children?.count ?? 0) > Cut.items { out.insert(Card.childrenField) }
        return out
    }
    /// The name the checkboxes go by where a field's name would (opening them, reading them to their end).
    public static let childrenField = "children"
    /// The checkboxes ticked when the card arrived (the engine's own defaults).
    public var checkedByDefault: Set<String> { Set((children ?? []).filter(\.checked).map(\.id)) }
}
