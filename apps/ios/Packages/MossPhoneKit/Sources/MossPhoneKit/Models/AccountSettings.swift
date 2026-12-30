import Foundation

// The rest of what the desktop's Settings has for an environment: who is signed in there, its settings file, what other coding agents have set up on it,
// and which of several plugins fills a place only one can. Each is one of the engine's own calls (`HostRequest`).

/// Who is signed in on an environment with their waifucave account.
public struct HostAccount: Equatable, Sendable {
    public enum Service: String, CaseIterable, Identifiable, Sendable {
        case discord, google
        public var id: String { rawValue }
        var button: String { self == .discord ? "Sign in with Discord" : "Sign in with Google" }
    }
    public var signedIn: Bool
    /// Their name, or their address.
    public var who: String?
    public init(signedIn: Bool, who: String? = nil) { self.signedIn = signedIn; self.who = who }
}

/// An environment's settings file as it was read. The keys in it stay on the environment; a sign stands in the place of each.
public struct SettingsFileText: Equatable, Sendable {
    public var text: String
    public var stamp: FileStamp
    /// How many keys it holds back.
    public var hidden: Int
    public init(text: String, stamp: FileStamp, hidden: Int) { self.text = text; self.stamp = stamp; self.hidden = hidden }
}
public enum SettingsFileSaved: Equatable, Sendable {
    case saved(FileStamp)
    /// It isn't the file that was opened any more, and nothing was written.
    case changed
    /// MOSS couldn't read this as its settings: nothing was written; the environment says where.
    case invalid(String?)
}

/// What another coding agent has set up on an environment, for MOSS to take over.
public struct OtherAgentFound: Identifiable, Equatable, Sendable {
    public struct Item: Identifiable, Equatable, Sendable {
        /// Handed back to the engine exactly.
        public var id: String
        public var kind: String
        public var name: String
        public var about: String?
        public var asksForKey: Bool
        public var here: Bool
    }
    /// One it leaves where it is, and why. `refuses`, `asks`: a rule that doesn't hold here.
    public struct Left: Equatable, Sendable { public var kind: String, what: String, why: String }
    public var id: String
    public var items: [Item]
    public var left: [Left]
    /// How much that agent may do without asking, in its own word, and the nearest level here.
    public var mode: String?
    public var near: String?

    public var name: String { ["claude-code": "Claude Code", "codex": "Codex", "opencode": "OpenCode"][id] ?? id }
    static func kindWords(_ kind: String) -> String {
        ["instructions": "Added to your own instructions", "connector": "Connector", "rule": "Read rule", "skill": "Skill", "command": "Command, as a skill", "agent": "Agent"][kind] ?? "Other"
    }
}
public struct TakenOver: Equatable, Sendable { public var id: String, ok: Bool, card: String?, why: String? }

/// A place that one plugin at a time fills, and which could.
public struct OnePick: Identifiable, Equatable, Sendable {
    public struct Filler: Identifiable, Equatable, Sendable {
        public var plugin: String, entry: String, name: String
        public var id: String { plugin + "#" + entry }
    }
    public var id: String
    public var title: String
    public var fillers: [Filler]
    /// The one that fills it now, by its `Filler.id`.
    public var active: String?
}

/// A file or folder the person picked for a plugin at the environment.
public struct PickedFile: Identifiable, Equatable, Sendable {
    /// Handed back to the engine exactly.
    public var id: String
    public var path: String
    public var folder: Bool
    /// The plugin may change it, not only read it.
    public var writes: Bool
}

private enum Wire {
    struct Picks: Decodable { struct Row: Decodable { let token: String; let path: String; let kind: String; let access: String }; let grants: Lossy<Row> }
    struct Lossy<T: Decodable>: Decodable {
        let rows: [T]
        private struct Other: Decodable {}
        init(from decoder: Decoder) throws {
            var c = try decoder.unkeyedContainer()
            var out: [T] = []
            while !c.isAtEnd { if let row = try? c.decode(T.self) { out.append(row) } else { _ = try c.decode(Other.self) } }
            rows = out
        }
    }
    struct Account: Decodable { struct User: Decodable { let name: String?; let email: String? }; let signedIn: Bool; let user: User? }
    struct Done: Decodable { let ok: Bool? }
    struct Opened: Decodable { let opened: Bool? }
    struct File: Decodable { let text: String; let size: Int; let modified: Double; let hidden: Int }
    struct Saved: Decodable { let saved: Bool; let size: Int?; let modified: Double?; let why: String?; let say: String? }
    struct Item: Decodable { let id: String; let kind: String; let name: String; let about: String?; let asksForKey: Bool?; let here: Bool? }
    struct Left: Decodable { let kind: String; let what: String; let why: String }
    struct Mode: Decodable { let was: String; let near: String? }
    struct Agent: Decodable { let agent: String; let items: Lossy<Item>; let not: Lossy<Left>; let mode: Mode? }
    struct Found: Decodable { let found: Lossy<Agent> }
    struct Taken: Decodable { struct Row: Decodable { let id: String; let ok: Bool; let card: String?; let why: String? }; let done: Lossy<Row> }
    struct Ref: Decodable { let pluginId: String; let entryId: String }
    struct Filler: Decodable { let pluginId: String; let entryId: String; let name: String }
    struct Point: Decodable { let point: String; let title: Words; let fillers: Lossy<Filler>; let active: Ref? }
    struct Points: Decodable { let points: Lossy<Point> }
}

/// `on`: another environment of the person's, by its name; nil for the one this phone is with.
private func with(_ on: String?, _ more: [String: Any] = [:]) -> [String: Any] { on.map { more.merging(["computer": $0]) { a, _ in a } } ?? more }

public extension HostRequest where Answer == HostAccount {
    static func account(on: String?) -> Self {
        make("account.status", with(on)) { data, visible in
            let a = try JSONDecoder().decode(Wire.Account.self, from: data)
            return HostAccount(signedIn: a.signedIn, who: [a.user?.name, a.user?.email].compactMap { $0.map(visible) }.first { !$0.isEmpty })
        }
    }
}
public extension HostRequest where Answer == Void {
    /// Its page opens in the browser of that environment, and comes back there: this phone is told no address.
    static func signIn(_ service: HostAccount.Service, on: String?) -> Self {
        make("account.signIn", with(on, ["provider": service.rawValue])) { data, _ in
            guard try JSONDecoder().decode(Wire.Opened.self, from: data).opened == true else { throw HostSettingsNotOffered() }
        }
    }
    static func signOut(on: String?) -> Self {
        make("account.signOut", with(on)) { data, _ in guard try JSONDecoder().decode(Wire.Done.self, from: data).ok == true else { throw NotSaved() } }
    }
    static func setOnePick(_ point: String, _ filler: OnePick.Filler) -> Self {
        make("point.active.set", ["point": point, "entry": ["pluginId": filler.plugin, "entryId": filler.entry]]) { _, _ in }
    }
}
public extension HostRequest where Answer == SettingsFileText {
    /// The text exactly as it is: the person edits it, and what they save replaces the file.
    static func settingsFile(on: String) -> Self {
        make("settings.file", ["computer": on]) { data, _ in
            let f = try JSONDecoder().decode(Wire.File.self, from: data)
            return SettingsFileText(text: f.text, stamp: FileStamp(size: f.size, modified: Int64(f.modified)), hidden: f.hidden)
        }
    }
}
public extension HostRequest where Answer == SettingsFileSaved {
    /// While it is still as `was`; without `was`, over whatever is there (the person chose it).
    static func saveSettingsFile(on: String, _ text: String, was: FileStamp?) -> Self {
        make("settings.saveFile", ["computer": on, "text": text].merging(was.map { ["was": ["size": $0.size, "modified": $0.modified]] } ?? [:]) { a, _ in a }) { data, visible in
            let r = try JSONDecoder().decode(Wire.Saved.self, from: data)
            if r.saved, let size = r.size, let modified = r.modified { return .saved(FileStamp(size: size, modified: Int64(modified))) }
            if r.why == "changed" { return .changed }
            guard r.why == "invalid" else { throw NotSaved() }
            return .invalid(r.say.map(visible))
        }
    }
}
public extension HostRequest where Answer == [OtherAgentFound] {
    static var otherAgents: Self {
        make("others.look") { data, visible in
            try JSONDecoder().decode(Wire.Found.self, from: data).found.rows.map { a in
                OtherAgentFound(id: a.agent, items: a.items.rows.map { .init(id: $0.id, kind: $0.kind, name: visible($0.name), about: $0.about.map(visible), asksForKey: $0.asksForKey == true, here: $0.here == true) },
                                left: a.not.rows.map { .init(kind: $0.kind, what: visible($0.what), why: visible($0.why)) }, mode: a.mode.map { visible($0.was) }, near: a.mode?.near)
            }
        }
    }
}
public extension HostRequest where Answer == [TakenOver] {
    static func takeOver(_ ids: [String]) -> Self {
        make("others.take", ["ids": ids]) { data, visible in
            try JSONDecoder().decode(Wire.Taken.self, from: data).done.rows.map { TakenOver(id: $0.id, ok: $0.ok, card: $0.card, why: $0.why.map(visible)) }
        }
    }
}
public extension HostRequest where Answer == [PickedFile] {
    static func pickedFiles(_ plugin: String) -> Self {
        make("plugin.grant.list", ["pluginId": plugin]) { data, visible in
            try JSONDecoder().decode(Wire.Picks.self, from: data).grants.rows.map { PickedFile(id: $0.token, path: visible($0.path), folder: $0.kind == "folder", writes: $0.access != "read") }
        }
    }
}
public extension HostRequest where Answer == HostOutcome {
    static func takeBack(_ file: PickedFile, from plugin: String) -> Self {
        make("plugin.grant.remove", ["pluginId": plugin, "token": file.id]) { data, _ in
            struct Gone: Decodable { let removed: Bool }
            guard try JSONDecoder().decode(Gone.self, from: data).removed else { throw NotSaved() }
            return .applied
        }
    }
}
public extension HostRequest where Answer == [OnePick] {
    /// The places with a choice: two or more could fill each.
    static var onePicks: Self {
        make("point.active.list") { data, visible in
            try JSONDecoder().decode(Wire.Points.self, from: data).points.rows.filter { $0.fillers.rows.count > 1 }.map { p in
                OnePick(id: p.point, title: visible(p.title.text), fillers: p.fillers.rows.map { .init(plugin: $0.pluginId, entry: $0.entryId, name: visible($0.name)) }, active: p.active.map { $0.pluginId + "#" + $0.entryId })
            }
        }
    }
}
