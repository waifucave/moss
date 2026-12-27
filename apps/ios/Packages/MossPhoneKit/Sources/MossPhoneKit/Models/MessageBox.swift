import Foundation

/// What a coding session's message box can do now, as its own environment says (`session.offers`). An environment whose MOSS is older says
/// nothing: then no commands, no waiting line and no hint of either.
public struct MessageBox: Equatable, Sendable {
    /// What its agent takes after a `/`.
    public struct Command: Equatable, Sendable, Decodable {
        public var name: String
        public var description: String
        public var hint: String?
        public var kind: String
        public init(name: String, description: String = "", hint: String? = nil, kind: String = "command") {
            self.name = name; self.description = description; self.hint = hint; self.kind = kind
        }
    }
    /// A message of the person's that waits for the next turn, by the place it was first shown at.
    public struct Waiting: Equatable, Identifiable, Sendable, Decodable {
        public var seq: Int64
        public var text: String
        public var images: Int
        public var files: Int
        public var id: Int64 { seq }
        /// Its words, without the marks its pictures and files were sent with.
        public var words: String { MessageBox.words(of: text) }
        public init(seq: Int64, text: String, images: Int = 0, files: Int = 0) { self.seq = seq; self.text = text; self.images = images; self.files = files }
    }
    static func words(of text: String) -> String {
        text.replacingOccurrences(of: #"\s*\[(?:Image|File) #\d+\]"#, with: "", options: .regularExpression).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// A message sent while it works reaches the running turn after its next step; false: it waits for the turn's end.
    public var joins: Bool
    /// MOSS can make its conversation short.
    public var compacts: Bool
    /// A side chat can be begun beside it.
    public var sideChats: Bool
    public var commands: [Command]
    public var waiting: [Waiting]
    /// How much of the context's window is used (0 to 1); `nil` when the agent reports none.
    public var used: Double?
    public var work: WorkControls?
    /// The folders it works in beside its own; `nil`: it can't be given any.
    public var folders: [String]?
    public init(joins: Bool = false, compacts: Bool = false, sideChats: Bool = false, commands: [Command] = [], waiting: [Waiting] = [], used: Double? = nil, folders: [String]? = nil) {
        self.folders = folders
        self.joins = joins; self.compacts = compacts; self.sideChats = sideChats; self.commands = commands; self.waiting = waiting; self.used = used
    }
}

extension MessageBox: Decodable {
    private enum Key: String, CodingKey { case joins, compacts, sideChats, commands, waiting, folders }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Key.self)
        self.init(joins: try c.decode(Bool.self, forKey: .joins), compacts: try c.decode(Bool.self, forKey: .compacts),
                  sideChats: try c.decodeIfPresent(Bool.self, forKey: .sideChats) ?? false,
                  commands: try c.decode([Command].self, forKey: .commands), waiting: try c.decode([Waiting].self, forKey: .waiting),
                  folders: try c.decodeIfPresent([String].self, forKey: .folders))
        if let more = try? WorkControls(from: decoder),
           more.compactAt != nil || more.manyAgents != nil || more.style != nil || more.changesFolder == true || more.plans == true {
            work = more
        }
    }
}

/// What the person does from the message box beside sending: each on the environment that keeps the session.
public enum BoxAct: Equatable, Sendable {
    /// A waiting message leaves the line and the conversation; its words come back.
    case takeBack(Int64)
    /// A waiting message goes now.
    case sendNow(Int64)
    /// The conversation so far becomes a summary.
    case compact
    case resend
    /// A side chat beside the session; its id comes back.
    case sideChat
    /// Another version of a chat, up to the person's message at this place, which they write anew; its id comes back.
    case anew(Int64)
    /// A new session with the conversation up to the answer at this place (the last one without it); its id comes back.
    case branch(Int64?, BranchPlace)
    /// A folder of its environment's home it works in beside its own, given (`on`) or taken back; the folder itself is left as it is.
    case folder(String, on: Bool)
}

/// An environment whose MOSS doesn't offer the message box to a phone yet.
public struct MessageBoxNotOffered: Error, Sendable { public init() {} }
/// One whose MOSS keeps no reactions and no replies yet.
public struct RepliesNotOffered: Error, Sendable { public init() {} }

/// One line the box takes after a `/`.
struct SlashCommand: Equatable, Identifiable, Sendable {
    enum Does: Equatable, Sendable {
        case model, permissions, changes, compact, sideChat, branch, rename
        case work(String)
        /// A plugin's command, by its full name.
        case plugin(String)
        /// The agent's own (`true`): only ever a message of its own, never inside a running turn. Or a skill.
        case agent(own: Bool)
    }
    let name: String
    let about: String
    /// What stands after its name, when it takes words.
    var takes: String?
    let does: Does
    /// Why it can't be done here: the line says so in its place.
    var off: String?
    var id: String { name }
}

/// The commands of a session's message box. A session supplies its own optional controls.
enum SlashCommands {
    /// `agent`: the session's, once it is known and a new session could be shown from here.
    static func all(box: MessageBox, offers: ComposerOffers, sideChat: Bool, agent: AgentBackend? = nil, work: Bool = false,
                    terminal: Bool = false, startOver: Bool = false, rewind: Bool = false, memory: Bool = false,
                    plugins: Bool = false) -> [SlashCommand] {
        var out: [SlashCommand] = []
        // In the desktop's order.
        if !offers.models.isEmpty { out.append(.init(name: "model", about: "Choose the model this session runs on", does: .model)) }
        if !sideChat { out.append(.init(name: "permissions", about: "What the agent may do without asking you", does: .permissions)) }
        if box.compacts { out.append(.init(name: "compact", about: "Free up context by turning the conversation so far into a summary", does: .compact)) }
        if !sideChat { out.append(.init(name: "diff", about: "What this session changed in its folder", does: .changes)) }
        if box.sideChats && !sideChat { out.append(.init(name: "btw", about: "Ask something on the side; the conversation doesn't see it", takes: "your question", does: .sideChat)) }
        else if let agent, !agent.sideChats, !sideChat { out.append(.init(name: "btw", about: "Ask something on the side; the conversation doesn't see it", does: .sideChat, off: SideAsk.off(agent.name))) }
        if let agent, !sideChat { out.append(.init(name: "fork", about: "Go on from here in a session of its own", does: .branch, off: agent.branches == nil ? Branches.off(agent.name) : nil)) }
        if !sideChat { out.append(.init(name: "rename", about: "Give this session another name", takes: "the new name", does: .rename)) }
        if work, !sideChat {
            if plugins {
                out.append(.init(name: "plugins", about: "Open plugins and the catalogue", does: .work("plugins")))
                out.append(.init(name: "mcp", about: "Open connectors and MCP servers", does: .work("connectors")))
            }
            if rewind { out.append(.init(name: "rewind", about: "Review changes and restore earlier files", does: .changes)) }
            if startOver { out.append(.init(name: "clear", about: "Start a new session in this folder", does: .work("clear"))) }
            if memory { out.append(.init(name: "memory", about: "Edit instructions and project notes", does: .work("memory"))) }
            out.append(.init(name: "help", about: "Find a command", does: .work("commands")))
            out.append(.init(name: "copy", about: "Copy the last answer", does: .work("copy")))
            out.append(.init(name: "export", about: "Save or share the session as Markdown", does: .work("export")))
            out.append(.init(name: "environment", about: "Show the working environment and folder", does: .work("agents")))
            if box.folders != nil { out.append(.init(name: "add-dir", about: "Choose another folder to work in", does: .work("folders"))) }
            if offers.plans { out.append(.init(name: "plan", about: "Have the agent plan before making changes", does: .work("plan"))) }
            if terminal { out.append(.init(name: "terminal", about: "Open the session’s terminal", does: .work("terminal"))) }
            out.append(.init(name: "tasks", about: "Show background tasks", does: .work("tasks")))
            out.append(.init(name: "agents", about: "Open the session overview", does: .work("agents")))
            if box.used != nil || box.work?.compactAt != nil { out.append(.init(name: "context", about: "Show context and compaction", does: .work("context"))) }
            if box.work?.style != nil { out.append(.init(name: "output-style", about: "Choose how the agent answers", does: .work("style"))) }
            if !offers.efforts.isEmpty { out.append(.init(name: "effort", about: "Choose the effort", does: .model)) }
        }
        for c in box.commands {
            out.append(.init(name: c.name, about: c.description, takes: c.hint ?? (c.kind == "skill" ? "what it should do" : nil), does: .agent(own: c.kind != "skill")))
        }
        for c in offers.commands { out.append(.init(name: c.id, about: c.title, does: .plugin(c.id))) }
        // MOSS's own come first: of two with one name the first is meant.
        var seen: Set<String> = []
        return out.filter { seen.insert($0.name.lowercased()).inserted }
    }

    /// The name typed after a `/` at the line's start, and what follows it; `nil`: not a command line (a path never is one).
    static func line(_ text: String) -> (name: String, rest: String?)? {
        guard text.hasPrefix("/") else { return nil }
        let body = text.dropFirst()
        let end = body.firstIndex(where: \.isWhitespace)
        let name = body[..<(end ?? body.endIndex)]
        guard name.unicodeScalars.allSatisfy({ $0.isASCII && (CharacterSet.alphanumerics.contains($0) || "._-:".unicodeScalars.contains($0)) }), !(name.isEmpty && end != nil) else { return nil }
        return (String(name), end.map { body[$0...].trimmingCharacters(in: .whitespacesAndNewlines) })
    }

    /// The rows for what is typed, while its name is being written: one written out first, then those that begin with it, then those that hold it.
    static func found(_ text: String, in all: [SlashCommand]) -> [SlashCommand] {
        guard let line = line(text), line.rest == nil else { return [] }
        let typed = line.name.lowercased()
        guard !typed.isEmpty else { return all }
        func rank(_ c: SlashCommand) -> Int? {
            let name = c.name.lowercased(), short = name.split(whereSeparator: { $0 == ":" || $0 == "." }).last.map(String.init) ?? name
            if name == typed { return 0 }
            if name.hasPrefix(typed) || short.hasPrefix(typed) { return 1 }
            return name.contains(typed) ? 2 : nil
        }
        let ranked = all.compactMap { c in rank(c).map { ($0, c) } }
        return (0...2).flatMap { r in ranked.filter { $0.0 == r }.map(\.1) }
    }

    /// The command a line to be sent means, and its words. `nil`: a message like any other.
    static func meant(_ text: String, in all: [SlashCommand]) -> (command: SlashCommand, rest: String)? {
        guard let line = line(text.trimmingCharacters(in: .whitespacesAndNewlines)), !line.name.isEmpty,
              let c = all.first(where: { $0.name.lowercased() == line.name.lowercased() }) else { return nil }
        return (c, line.rest ?? "")
    }
}

/// The grey words of a coding session's empty box: one short hint at a time, of what can be done just now. The next one comes with a moment (the
/// session is opened, a turn begins or ends, a message went), never by itself. The desktop's `hints.tsx`.
enum BoxHint: String, CaseIterable, Sendable {
    case compact, commands, diff, queue, queueOnly, btw

    var words: String {
        switch self {
        case .compact: "/compact to make room"
        case .commands: "Type / for commands"
        case .diff: "/diff to see the changes"
        case .queue: "Hold Send to queue"
        case .queueOnly: "Send to queue"
        case .btw: "/btw to ask on the side"
        }
    }

    /// The context is called full from here on (the desktop's `FULL`).
    static let full = 0.9

    static func can(box: MessageBox?, commands: [SlashCommand], running: Bool, chat: Bool = false) -> [BoxHint] {
        guard let box else { return [] }
        let has = Set(commands.filter { $0.off == nil }.map(\.name))
        // A chat's box says only that it is nearly full (the desktop's rule).
        if chat { return !running && (box.used ?? 0) >= full && has.contains("compact") ? [.compact] : [] }
        if running { return [box.joins ? .queue : .queueOnly] + (has.contains("btw") ? [.btw] : []) }
        return ((box.used ?? 0) >= full && has.contains("compact") ? [.compact] : []) + [.commands] + (has.contains("diff") ? [.diff] : [])
    }

    /// The hint for a new moment: a full context before all, else the one of `can` this session saw longest ago, never the last again while there
    /// is another. `seen`: what it saw, the newest at the end.
    static func next(_ can: [BoxHint], seen: [BoxHint]) -> BoxHint? {
        let others = can.filter { $0 != seen.last }
        if others.isEmpty { return can.first }
        if others.contains(.compact) { return .compact }
        return others.min { (seen.lastIndex(of: $0) ?? -1) < (seen.lastIndex(of: $1) ?? -1) }
    }
}
