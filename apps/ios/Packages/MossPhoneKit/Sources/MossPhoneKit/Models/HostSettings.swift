import Foundation

// What Settings does on the paired environment beside its settings list, as the desktop's Settings does: plugins, one tool at a time,
// the private files, the saved secrets, the providers with no key yet and the devices. Each request is one of the engine's own calls;
// its answer is read here, every drawn string through the core's visible-text rule, and what goes back to the engine is kept exactly.

/// One call of the engine's, and how its answer reads. A value the person typed for the secret store never travels this way:
/// `EngineClient.saveSecret` and `saveProviderKey` have their own typed calls in the phone core.
public struct HostRequest<Answer: Sendable>: Sendable {
    public let method: String
    /// The params as JSON.
    public let params: String
    let read: @Sendable (Data, @Sendable (String) -> String) throws -> Answer

    public func answer(_ json: String, visible: @escaping @Sendable (String) -> String) throws -> Answer { try read(Data(json.utf8), visible) }
}

/// What became of a change: kept, or waiting for the person's answer on the engine's own card.
public enum HostOutcome: Equatable, Sendable {
    case applied
    case card(String?)
}

/// One plugin of the environment, as its row draws it (`plugin.list`).
public struct HostPlugin: Identifiable, Hashable, Sendable {
    public enum State: String, Hashable, Sendable { case found, refused, invalid, off, waiting, running, stopped }
    public var id: String
    public var name: String
    public var state: State
    public var enabled: Bool
    public var reason: String?
    /// Where it came from: `bundled`, `index`, `npm`, `local`, `wrapped` or `dev`.
    public var source: String
    /// It brings a provider's models and nothing else: there are many, and they have a page of their own.
    public var provider: Bool
    /// Contributions listed by the environment for this plugin.
    public var labels: [String]
    /// What the person does once, by hand, before it works.
    public var setUp: PluginSetUp?
    /// One of the person's own apps: macOS asks on the environment before it works.
    public var macAsks: Bool

    public init(id: String, name: String, state: State = .running, enabled: Bool = true, reason: String? = nil, source: String = "bundled", provider: Bool = false,
                setUp: PluginSetUp? = nil, macAsks: Bool = false, labels: [String] = []) {
        self.labels = labels
        self.setUp = setUp; self.macAsks = macAsks
        self.id = id; self.name = name; self.state = state; self.enabled = enabled; self.reason = reason; self.source = source; self.provider = provider
    }

    /// MOSS's own plugin this build can't run yet: its reason is all there is to it.
    public var notYet: Bool { state == .off && reason == "not available in this build yet" }
    private var part: Bool { id.contains("/") || id == "moss" }
    /// MOSS's own parts and a plugin's parts have no notifications of their own to mute.
    public var mutable: Bool { !part }
    /// What came with MOSS is switched off, never removed; a development folder is removed at the environment.
    public var removable: Bool { !part && source != "bundled" && source != "dev" }
    public var stateWords: String {
        switch state {
        case .found: return phoneText("Waits for your OK")
        case .refused: return phoneText("Refused")
        case .invalid: return phoneText("Invalid")
        case .off: return phoneText("Off")
        case .waiting: return phoneText("Waiting")
        case .running: return phoneText("On")
        case .stopped: return phoneText("Stopped after an error")
        }
    }
}

public enum ToolPermission: String, CaseIterable, Hashable, Sendable {
    case allow, ask, deny
    public var title: String { self == .allow ? "Always allow" : self == .ask ? "Ask" : "Always block" }
}

public enum ToolAvailability: String, CaseIterable, Hashable, Sendable {
    case off, onDemand = "on-demand", always
    public var title: String { self == .off ? "Off" : self == .onDemand ? "On demand" : "Always on" }
}

/// What a card's "Always allow" kept for one bot's use of one tool. An empty `bot` is the person's own coding sessions.
public struct HostToolRule: Hashable, Sendable {
    public var bot: String
    public var environments: [String]
    public init(bot: String, environments: [String] = []) { self.bot = bot; self.environments = environments }
}

public struct HostTool: Identifiable, Hashable, Sendable {
    public var id: String { name }
    public var name: String
    public var title: String
    public var permission: ToolPermission
    /// Nil from an engine that doesn't serve it.
    public var availability: ToolAvailability?
    /// What the plugin itself declares, marked as the default.
    public var declared: ToolAvailability?
    public var isNew: Bool
    /// Its server marks it as changing nothing. Nil from an engine that doesn't say it, which takes no several tools at once either.
    public var readOnly: Bool?
    public var rules: [HostToolRule]
    public init(name: String, title: String, permission: ToolPermission = .ask, availability: ToolAvailability? = nil, declared: ToolAvailability? = nil, isNew: Bool = false, readOnly: Bool? = nil, rules: [HostToolRule] = []) {
        self.readOnly = readOnly; self.name = name; self.title = title; self.permission = permission; self.availability = availability; self.declared = declared; self.isNew = isNew; self.rules = rules
    }
}

/// The tools of one kind: those that only read, or those that can change things.
public struct HostToolPart: Identifiable, Hashable, Sendable {
    public var id: String
    /// Nil where the engine doesn't say which is which: one list with no heading.
    public var title: String?
    public var tools: [HostTool]
    public var permission: ToolPermission? { Set(tools.map(\.permission)).count == 1 ? tools.first?.permission : nil }
}

/// One plugin's tools (`tool.permissions`), or a connector that lists none until it is connected (`waits`).
public struct HostToolGroup: Identifiable, Hashable, Sendable {
    public var id: String { waits ? plugin + "/" + name : server }
    public var plugin: String
    public var name: String
    public var server: String
    public var tools: [HostTool]
    public var waits: Bool
    /// Its server says of none of its tools whether it only reads.
    public var unmarked: Bool
    public init(plugin: String, name: String, server: String, tools: [HostTool], waits: Bool = false, unmarked: Bool = false) { self.unmarked = unmarked; self.plugin = plugin; self.name = name; self.server = server; self.tools = tools; self.waits = waits }
    /// Why every tool stands in one group, under a connector that marks none.
    public var unmarkedLine: String? { unmarked ? "\(name) doesn't say which of its tools only read, so all of them start at Ask." : nil }
    /// The engine's own two groups, the empty one left out.
    public var parts: [HostToolPart] {
        guard tools.allSatisfy({ $0.readOnly != nil }) else { return [HostToolPart(id: "all", title: nil, tools: tools)] }
        return [HostToolPart(id: "read-only", title: "Read only", tools: tools.filter { $0.readOnly == true }),
                HostToolPart(id: "can-change", title: "Can change things", tools: tools.filter { $0.readOnly != true })].filter { !$0.tools.isEmpty }
    }
    /// The value every tool shares, or nil when they are set apart.
    public var permission: ToolPermission? { Set(tools.map(\.permission)).count == 1 ? tools.first?.permission : nil }
    public var availability: ToolAvailability? { Set(tools.map(\.availability)).count == 1 ? tools.first?.availability ?? nil : nil }
    public var offers: Bool { !tools.isEmpty && tools.allSatisfy { $0.availability != nil } }
}

/// One of the person's devices (`device.list`).
public struct HostDevice: Identifiable, Hashable, Sendable {
    public enum Kind: String, Hashable, Sendable { case environment = "Environment", phone = "Phone", browser = "Browser" }
    public var id: String
    public var name: String
    public var kind: Kind
    public var apps: [PhoneApp]
    /// The environment this phone is linked to: it can't remove itself.
    public var isSelf: Bool
    public var isMain: Bool
    public var online: Bool
    public var lastSeen: Int64?
    /// This phone's own row, whichever of its apps asks. Only an environment that keeps the person's devices as one group says it.
    public var isCaller: Bool
    /// When it was paired.
    public var added: Int64?
    /// Named in the environment's list, but never confirmed by its MOSS: not let in.
    public var isUnconfirmed: Bool
    public init(id: String, name: String, kind: Kind = .environment, apps: [PhoneApp] = [], isSelf: Bool = false, isMain: Bool = false, online: Bool = false, lastSeen: Int64? = nil, isCaller: Bool = false, added: Int64? = nil, isUnconfirmed: Bool = false) {
        self.added = added; self.isUnconfirmed = isUnconfirmed
        self.id = id; self.name = name; self.kind = kind; self.apps = apps; self.isSelf = isSelf; self.isMain = isMain; self.online = online; self.lastSeen = lastSeen; self.isCaller = isCaller
    }

    /// Another device of the same kind has the same name.
    public func isTwin(in devices: [HostDevice]) -> Bool { devices.contains { $0.id != id && $0.kind == kind && $0.name == name } }

    /// What a device's own page offers.
    public enum Offer: Hashable, Sendable { case leave, transferMain, makeMain, remove }
    /// In one group: this phone leaves, the main environment hands that on, any other device is removed; the environment that is asked can't remove
    /// itself. An environment from before the group makes another one the main one from that one's page.
    public func offers(in devices: [HostDevice]) -> [Offer] {
        if isUnconfirmed { return [.remove] }
        guard devices.contains(where: \.isCaller) else {
            return (kind == .environment && !isMain ? [.makeMain] : []) + (isSelf ? [] : [.remove])
        }
        return isCaller ? [.leave] : isMain ? [.transferMain] : isSelf ? [] : [.remove]
    }
}

/// A secret saved for the bots: named, never shown (`secret.saved`).
public struct SavedSecret: Identifiable, Hashable, Sendable {
    public var id: String { name }
    public var name: String
    public var purpose: String
    public var lastUsed: Int64?
    public init(name: String, purpose: String, lastUsed: Int64? = nil) { self.name = name; self.purpose = purpose; self.lastUsed = lastUsed }
    /// The engine's own rule for a name.
    public static func named(_ name: String) -> Bool { name.range(of: "^[A-Za-z0-9._-]{1,96}$", options: .regularExpression) != nil }
}

/// A provider that takes a key and has none yet (`plugin.auth.list`), or one that is turned on on a computer.
public struct KeylessProvider: Identifiable, Hashable, Sendable {
    public var id: String { "\(plugin)#\(index)" }
    public var plugin: String
    public var index: Int
    public var name: String
    public var onComputer: Bool
    /// The sign-in that takes over a key the environment already has for another provider, when there is one that fits.
    public var saved: Int?
    public init(plugin: String, index: Int, name: String, onComputer: Bool = false, saved: Int? = nil) { self.plugin = plugin; self.index = index; self.name = name; self.onComputer = onComputer; self.saved = saved }
}

/// The connector whose page a yes opens, and the other environment it is on; nil for the one this phone is with.
public struct SetUpPlace: Hashable, Sendable, Identifiable {
    public var plugin: String
    public var there: String?
    public var id: Self { self }
    public init(plugin: String, there: String? = nil) { self.plugin = plugin; self.there = there }
}

/// How a connector is set up by hand (`plugin.list`'s `setUp`): its steps, the id its card names it by, and whether a sign-in follows, which ends on
/// the environment and so is made there.
public struct PluginSetUp: Hashable, Sendable {
    public struct Step: Hashable, Sendable {
        public var text: String
        /// The maker's page, for the phone's browser.
        public var page: URL?
        public init(text: String, page: URL? = nil) { self.text = text; self.page = page }
    }
    public var steps: [Step]
    public var connector: String
    public var signIn: Bool
    public init(steps: [Step], connector: String, signIn: Bool = false) { self.steps = steps; self.connector = connector; self.signIn = signIn }
}

/// One of the sign-ins that follow, as the environment has it now.
public struct ServiceSignIn: Identifiable, Hashable, Sendable {
    public var id: Int
    public var name: String?
    public var signedIn: Bool
    public var words: String
    public init(id: Int, name: String?, signedIn: Bool, words: String) { self.id = id; self.name = name; self.signedIn = signedIn; self.words = words }
}

/// One of a plugin's sign-ins that takes a key, or that only a computer can do (`core`: with the person's MOSS account).
public struct KeySignIn: Hashable, Sendable {
    public var index: Int
    public var secret: String?
    public var stored: Bool
    public var onComputer: Bool
    /// The sign-in that takes over a key the environment already has for another provider, when there is one that fits.
    public var saved: Int?
    public init(index: Int, secret: String? = nil, stored: Bool = false, onComputer: Bool = false, saved: Int? = nil) { self.index = index; self.secret = secret; self.stored = stored; self.onComputer = onComputer; self.saved = saved }
}

/// A read rule, as the place it names (`~/Private`).
public struct ReadRule: Identifiable, Hashable, Sendable {
    public var id: String { rule }
    /// Handed back to the engine exactly.
    public var rule: String
    public var place: String
    public init(rule: String, place: String? = nil) { self.rule = rule; self.place = place ?? Self.place(of: rule) }

    public static func place(of rule: String) -> String {
        guard rule.hasPrefix("Read("), rule.hasSuffix(")") else { return "Every file" }
        var inner = String(rule.dropFirst(5).dropLast())
        if inner.range(of: "^//[A-Za-z]:", options: .regularExpression) != nil { inner.removeFirst(2) }
        else if inner.hasPrefix("//") { inner.removeFirst() }
        if inner.count > 3, inner.hasSuffix("/**") { inner.removeLast(3) }
        return inner.replacingOccurrences(of: #"\\+(.)"#, with: "$1", options: .regularExpression)
    }
}

/// The paired environment runs a MOSS that keeps these pages to itself.
public struct HostSettingsNotOffered: Error, Equatable, Sendable {
    public static let line = "Update MOSS on this environment to change this here."
    public init() {}
}
/// A typed value wasn't confirmed as kept. It carries nothing of what was sent, nor of what the environment said.
public struct NotSaved: Error, Equatable, Sendable { public init() {} }
/// The environment's MOSS is too old to take a key for a setting. Nothing was sent.
public struct KeyNeedsUpdate: Error, Equatable, Sendable { public init() {} }

// MARK: The calls

/// A `Text` of the engine's: a string, or one per language with English required.
struct Words: Decodable, Sendable {
    let text: String
    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if let s = try? c.decode(String.self) { text = s; return }
        let map = try c.decode([String: String].self)
        text = map["en"] ?? map.values.sorted().first ?? ""
    }
}

/// A row that can't be read is left out; the rest of its list stays.
private struct Lossy<T: Decodable>: Decodable {
    let rows: [T]
    private struct Any_: Decodable {}
    init(from decoder: Decoder) throws {
        var c = try decoder.unkeyedContainer()
        var out: [T] = []
        while !c.isAtEnd { if let row = try? c.decode(T.self) { out.append(row) } else { _ = try c.decode(Any_.self) } }
        rows = out
    }
}

/// The answers as the engine sends them.
private enum Wire {
    struct Icon: Decodable { let png: String? }
    struct PluginRow: Decodable { let id: String; let name: Words; let state: String; let enabled: Bool; let reason: String?; let source: String; let labels: [String]?; let setUp: SetUp?; let macAsks: Bool? }
    struct SetUp: Decodable { let steps: Lossy<Step>; let connector: String; let signIn: Bool? }
    struct Step: Decodable { let text: Words; let url: String? }
    struct PluginList: Decodable { let plugins: Lossy<PluginRow>; let computer: String? }
    struct SignInRow: Decodable { let index: Int; let method: String; let state: String; let secret: String?; let name: String?; let account: String?; let reason: String? }
    struct SignInList: Decodable { let auth: Lossy<SignInRow> }
    struct RuleRow: Decodable { let bot: String?; let computers: [String] }
    struct ToolRow: Decodable { let name: String; let title: String?; let permission: String; let availability: String?; let declared: String?; let isNew: Bool?; let readOnly: Bool?; let cardRules: Lossy<RuleRow> }
    struct GroupRow: Decodable { let pluginId: String; let name: String; let server: String; let unmarked: Bool?; let tools: Lossy<ToolRow> }
    struct WaitingRow: Decodable { let pluginId: String; let name: String }
    struct GroupList: Decodable { let plugins: Lossy<GroupRow>; let unconnected: Lossy<WaitingRow>? }
    struct MutedList: Decodable { let muted: [String] }
    struct RuleList: Decodable { let rules: [String] }
    struct SecretRow: Decodable { let name: String; let purpose: String; let lastUsedHere: Double? }
    struct SecretList: Decodable { let secrets: Lossy<SecretRow> }
    struct DeviceRow: Decodable { let id: String; let name: String; let kind: String; let app: String?; let apps: [String]?; let runsCore: Bool?; let isThis: Bool; let isMain: Bool; let online: Bool; let lastSeenAt: Double?; let addedAt: Double?; let isCaller: Bool? }
    struct DeviceList: Decodable { let devices: Lossy<DeviceRow>; let unconfirmed: Lossy<DeviceRow>? }
    struct BotName: Decodable { let id: String; let name: Words }
    struct Archive: Decodable { let bots: Lossy<BotName> }
    struct Restored: Decodable { let bot: BotName }
    struct Instructions: Decodable { let text: String }
}

private struct Changed: Decodable { let applied: Bool?; let card: String?; let ok: Bool? }

extension HostRequest {
    static func make(_ method: String, _ params: [String: Any] = [:], _ read: @escaping @Sendable (Data, @Sendable (String) -> String) throws -> Answer) -> Self {
        let json = (try? JSONSerialization.data(withJSONObject: params, options: [.sortedKeys])) ?? Data("{}".utf8)
        return HostRequest(method: method, params: String(decoding: json, as: UTF8.self), read: read)
    }
}

public extension HostRequest where Answer == Void {
    private static func change(_ method: String, _ params: [String: Any]) -> Self { make(method, params) { _, _ in } }
    static func setMuted(_ plugin: String, _ muted: Bool) -> Self { change("notify.setMuted", ["pluginId": plugin, "muted": muted]) }
    static func setTool(server: String, tool: String?, permission: ToolPermission) -> Self {
        change("tool.setPermission", ["server": server, "permission": permission.rawValue].merging(tool.map { ["tool": $0] } ?? [:]) { a, _ in a })
    }
    /// Several at once, one of the two groups say.
    static func setTools(server: String, tools: [String], permission: ToolPermission) -> Self {
        change("tool.setPermission", ["server": server, "permission": permission.rawValue, "tools": tools])
    }
    static func setTool(server: String, tool: String?, availability: ToolAvailability) -> Self {
        change("tool.setAvailability", ["server": server, "availability": availability.rawValue].merging(tool.map { ["tool": $0] } ?? [:]) { a, _ in a })
    }
    static func takeBack(server: String, tool: String, bot: String) -> Self { change("tool.takeBackRule", ["server": server, "tool": tool].merging(bot.isEmpty ? [:] : ["bot": bot]) { a, _ in a }) }
}

public extension HostRequest where Answer == HostOutcome {
    internal static func change(_ method: String, _ params: [String: Any]) -> Self {
        make(method, params) { data, _ in
            let r = try JSONDecoder().decode(Changed.self, from: data)
            if r.applied == false { return .card(r.card) }
            guard r.applied == true || r.ok == true else { throw NotSaved() }
            return .applied
        }
    }
    /// `there`: another environment of the person's, by name; nil for the one this phone is with.
    static func setPlugin(_ id: String, enabled: Bool, there: String? = nil) -> Self { change("plugin.setEnabled", ["id": id, "enabled": enabled].merging(there.map { ["computer": $0] } ?? [:]) { a, _ in a }) }
    /// A plain field that asks on a card first. A key never goes this way.
    static func setField(plugin: String, key: String, value: SettingValue) -> Self {
        let v: Any
        switch value {
        case .bool(let b): v = b
        case .number(let n): v = n
        case .text(let s): v = s
        case .null: v = NSNull()
        }
        return change("plugin.settings.set", ["id": plugin, "key": key, "value": v, "noSecret": true])
    }
    /// The engine always asks on its card before a plugin is removed.
    static func removePlugin(_ id: String) -> Self { change("plugin.remove", ["id": id, "card": true]) }
    static func renameDevice(_ id: String, name: String) -> Self { change("device.rename", ["id": id, "name": name]) }
    static func makeMain(_ id: String) -> Self { change("main.set", ["device": id]) }
    static func removeDevice(_ id: String) -> Self { change("device.revoke", ["id": id]) }
    /// This phone leaves the person's devices, on every environment.
    static func leaveDevices() -> Self { change("device.leave", [:]) }
    /// What a bot should do, saved whole.
    static func setInstructions(_ bot: String, _ text: String) -> Self { change("bot.instructions.set", ["id": bot, "text": text]) }
}

struct ArchivedBot: Identifiable, Sendable {
    let id: String
    let name: String
}

extension HostRequest where Answer == [ArchivedBot] {
    static var archivedBots: Self {
        make("bot.archived") { data, visible in
            try JSONDecoder().decode(Wire.Archive.self, from: data).bots.rows.map { ArchivedBot(id: $0.id, name: visible($0.name.text)) }
        }
    }
}

extension HostRequest where Answer == HostOutcome {
    static func archiveBot(_ id: String) -> Self { change("bot.remove", ["id": id]) }
    static func restoreBot(_ id: String) -> Self {
        make("bot.restore", ["id": id]) { data, _ in
            guard try JSONDecoder().decode(Wire.Restored.self, from: data).bot.id == id else { throw NotSaved() }
            return .applied
        }
    }
}

public extension HostRequest where Answer == String {
    /// A bot's instructions exactly as they are: the person edits this text, and what they save replaces it.
    static func instructions(_ bot: String) -> Self {
        make("bot.instructions.get", ["id": bot]) { data, _ in try JSONDecoder().decode(Wire.Instructions.self, from: data).text }
    }
}

public extension HostRequest where Answer == Data? {
    /// The app's own icon (a small PNG) for its card and its row in Settings; nil where the environment has none.
    static func appIcon(computer: String, row: String) -> Self {
        make("settings.icon", ["computer": computer, "id": row]) { data, _ in
            guard let png = try JSONDecoder().decode(Wire.Icon.self, from: data).png, png.utf8.count <= 96_000, let bytes = Data(base64Encoded: png),
                  bytes.starts(with: [0x89, 0x50, 0x4E, 0x47]) else { return nil }
            return bytes
        }
    }
}

public extension HostRequest where Answer == [HostPlugin] {
    static var plugins: Self { plugins(there: nil) }
    /// One environment's plugins. An older MOSS answers with its own whoever was asked for: that is no answer here.
    static func plugins(there: String?) -> Self {
        make("plugin.list", there.map { ["computer": $0] } ?? [:]) { data, visible in
            let read = try JSONDecoder().decode(Wire.PluginList.self, from: data)
            if let there, read.computer != there { throw HostSettingsNotOffered() }
            return read.plugins.rows.compactMap { r in
                guard let state = HostPlugin.State(rawValue: r.state), visible(r.id) == r.id else { return nil }
                let name = visible(r.name.text)
                return HostPlugin(id: r.id, name: name.isEmpty ? r.id : name, state: state, enabled: r.enabled, reason: r.reason.map(visible), source: r.source, provider: r.labels == ["Model"],
                                  setUp: r.setUp.map { up in
                                      PluginSetUp(steps: up.steps.rows.map { .init(text: visible($0.text.text), page: $0.url.flatMap(page)) }, connector: up.connector, signIn: up.signIn == true)
                                  }, macAsks: r.macAsks == true, labels: (r.labels ?? []).map(visible))
            }
        }
    }
}

/// A step's page opens in the browser: a web address, nothing else.
private func page(_ url: String) -> URL? { URL(string: url).flatMap { $0.scheme == "https" && $0.host != nil ? $0 : nil } }

public extension HostRequest where Answer == [ServiceSignIn] {
    static func serviceSignIns(_ plugin: String, there: String? = nil) -> Self {
        make("plugin.auth.list", ["id": plugin].merging(there.map { ["computer": $0] } ?? [:]) { a, _ in a }) { data, visible in
            return try JSONDecoder().decode(Wire.SignInList.self, from: data).auth.rows.filter { $0.method != "api-key" && $0.method != "core" && $0.secret != "savedKey" }.map { r in
                let words = r.state == "signed-in" ? r.account.map(visible) ?? "Signed in" : r.state == "expired" ? "The sign-in ended" : r.reason.map(visible) ?? "Signed out"
                return ServiceSignIn(id: r.index, name: r.name.map(visible), signedIn: r.state == "signed-in", words: words)
            }
        }
    }
}

public extension HostRequest where Answer == [KeySignIn] {
    static func signIns(_ plugin: String) -> Self {
        make("plugin.auth.list", ["id": plugin]) { data, visible in
            let rows = try JSONDecoder().decode(Wire.SignInList.self, from: data).auth.rows.filter { (0...31).contains($0.index) }
            let saved = rows.first { $0.method == "custom" && $0.secret == "savedKey" }?.index
            return rows.filter { $0.method == "api-key" || $0.method == "core" }
                .map { KeySignIn(index: $0.index, secret: $0.secret.map(visible), stored: $0.state == "signed-in", onComputer: $0.method == "core", saved: $0.method == "api-key" ? saved : nil) }
        }
    }
}

public extension HostRequest where Answer == [HostToolGroup] {
    static var tools: Self {
        make("tool.permissions") { data, visible in
            let answer = try JSONDecoder().decode(Wire.GroupList.self, from: data)
            let waiting = (answer.unconnected?.rows ?? []).map { HostToolGroup(plugin: $0.pluginId, name: visible($0.name), server: "", tools: [], waits: true) }
            return answer.plugins.rows.compactMap { g -> HostToolGroup? in
                guard visible(g.server) == g.server else { return nil }
                let tools = g.tools.rows.compactMap { t -> HostTool? in
                    guard let permission = ToolPermission(rawValue: t.permission), visible(t.name) == t.name else { return nil }
                    return HostTool(name: t.name, title: visible(t.title ?? t.name), permission: permission, availability: t.availability.flatMap(ToolAvailability.init(rawValue:)),
                                    declared: t.declared.map { $0 == "preload" ? .always : .onDemand }, isNew: t.isNew == true, readOnly: t.readOnly,
                                    rules: t.cardRules.rows.filter { visible($0.bot ?? "") == $0.bot ?? "" }.map { HostToolRule(bot: $0.bot ?? "", environments: $0.computers.map(visible)) })
                }
                return tools.isEmpty ? nil : HostToolGroup(plugin: g.pluginId, name: visible(g.name), server: g.server, tools: tools, unmarked: g.unmarked == true)
            } + waiting
        }
    }
}

public extension HostRequest where Answer == [String] {
    static var muted: Self {
        make("notify.mutes") { data, _ in
            return try JSONDecoder().decode(Wire.MutedList.self, from: data).muted
        }
    }
}

public extension HostRequest where Answer == [ReadRule] {
    private static func rules(_ method: String, _ params: [String: Any] = [:]) -> Self {
        make(method, params) { data, visible in
            return try JSONDecoder().decode(Wire.RuleList.self, from: data).rules.map { ReadRule(rule: $0, place: visible(ReadRule.place(of: $0))) }
        }
    }
    static var reads: Self { rules("reads.list") }
    static func denyRead(_ place: String) -> Self { rules("reads.deny", ["rule": place]) }
    static func allowRead(_ rule: String) -> Self { rules("reads.remove", ["rule": rule]) }
}

public extension HostRequest where Answer == [SavedSecret] {
    private static func list(_ method: String, _ params: [String: Any] = [:]) -> Self {
        make(method, params) { data, visible in
            return try JSONDecoder().decode(Wire.SecretList.self, from: data).secrets.rows.filter { SavedSecret.named($0.name) }
                .map { SavedSecret(name: $0.name, purpose: visible($0.purpose), lastUsed: $0.lastUsedHere.map { Int64($0) }) }
        }
    }
    static var secrets: Self { list("secret.saved") }
    static func removeSecret(_ name: String) -> Self { list("secret.remove", ["name": name]) }
}

public extension HostRequest where Answer == [HostDevice] {
    static var devices: Self {
        make("device.list") { data, visible in
            let list = try JSONDecoder().decode(Wire.DeviceList.self, from: data)
            return (list.devices.rows.map { ($0, false) } + (list.unconfirmed?.rows ?? []).map { ($0, true) }).map { r, unconfirmed in
                HostDevice(id: r.id, name: visible(r.name), kind: r.kind == "phone" ? .phone : r.kind == "browser" ? .browser : .environment,
                           apps: (r.apps ?? r.app.map { [$0] } ?? []).compactMap { $0 == "moss" ? .moss : $0 == "code" ? .code : nil },
                           isSelf: r.isThis, isMain: r.isMain, online: r.online || r.isThis, lastSeen: r.lastSeenAt.map { Int64($0) }, isCaller: r.isCaller == true, added: r.addedAt.map { Int64($0) }, isUnconfirmed: unconfirmed)
            }
        }
    }
}
