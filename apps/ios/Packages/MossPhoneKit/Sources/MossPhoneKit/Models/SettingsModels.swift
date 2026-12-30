import Foundation

/// A setting's value: a toggle's boolean, a finite number, text, or null for none. Never a secret in a read.
public enum SettingValue: Hashable, Sendable {
    case bool(Bool)
    case number(Double)
    case text(String)
    case null

    /// Plain text for read-only display.
    public var displayText: String {
        switch self {
        case .bool(let b): return b ? "On" : "Off"
        case .number(let n):
            if n.isFinite && n.rounded() == n && abs(n) < 1e15 { return String(Int64(n)) }
            return String(n)
        case .text(let s): return s.isEmpty ? "—" : s
        case .null: return "—"
        }
    }

    /// Editable string representation for number/text fields.
    public var editableText: String {
        switch self {
        case .bool(let b): return b ? "true" : "false"
        case .number(let n):
            if n.isFinite && n.rounded() == n && abs(n) < 1e15 { return String(Int64(n)) }
            return String(n)
        case .text(let s): return s
        case .null: return ""
        }
    }
}

/// A long choice list. `more`: it isn't all there is, and a value that isn't on it may be set too.
public struct SettingChoices: Hashable, Sendable {
    public var choices: [SettingChoice]
    public var more: Bool
    public init(_ choices: [SettingChoice], more: Bool = false) { self.choices = choices; self.more = more }
}

/// One of a choice setting's options (`SettingChoice`).
public struct SettingChoice: Identifiable, Hashable, Sendable {
    public var value: SettingValue
    public var title: String
    /// Choosing this option needs the person's one plain confirmation on this device (`confirmed: true`).
    public var confirm: Bool
    /// A few words beside it (a model's price).
    public var detail: String?
    /// It can't be chosen now: why (a model the chosen place doesn't serve).
    public var off: String?

    public var id: String {
        switch value {
        case .bool(let b): return "b:\(b)"
        case .number(let n): return "n:\(n.bitPattern)"
        case .text(let s): return "t:\(s)"
        case .null: return "null"
        }
    }

    public init(value: SettingValue, title: String, confirm: Bool = false, detail: String? = nil, off: String? = nil) {
        self.value = value
        self.title = title
        self.confirm = confirm
        self.detail = detail
        self.off = off
    }
}

/// What this caller may do to a setting (`SettingChange`).
public enum SettingChange: String, Hashable, Sendable {
    case yes, confirm, here, no
}

/// Whose a setting is (`SettingBelongs`).
public enum SettingBelongs: Hashable, Sendable {
    case computer
    case person
    case bot(String)
}

/// The entry kinds this app knows how to draw; an entry with any other kind is skipped.
public enum SettingKind: String, Hashable, Sendable {
    case toggle, choice, number, text, secret, state
}

/// One entry of an environment's settings list (`SettingsEntry`).
public struct SettingsEntry: Identifiable, Hashable, Sendable {
    public var id: String
    public var section: String
    public var title: String
    public var help: String?
    public var apps: [String]
    /// Open string from the engine; `knownKind` is `nil` for an unknown kind, which the screen skips.
    public var kind: String
    public var choices: [SettingChoice]?
    public var choicesFrom: String?
    public var min: Double?
    public var max: Double?
    /// Never populated for a `secret` entry.
    public var value: SettingValue?
    /// For a `secret` entry: whether a key is stored.
    public var set: Bool?
    public var belongs: SettingBelongs
    public var hereLine: String?
    public var change: SettingChange
    public var asOf: Int64

    public var downloadBytes: Int64?
    static let previousBotLevel = "The previous level is no longer available for bots. They now use Ask if risky."
    var helpInline: Bool { section == "telemetry" || (id == "computer.level" && help == Self.previousBotLevel) }

    // Settings can come from an environment that still sends the earlier list.
    var forBotSettings: Self {
        guard id == "computer.level", kind == "choice" else { return self }
        var result = self
        // An older engine still enforces the value it sent. Leave that row intact.
        guard value == .text("automatic") || value == .text("ask-risky") else { return self }
        result.choices = choices?.compactMap { choice in
            var shown = choice
            switch choice.value {
            case .text("ask-risky"): shown.title = "Ask if risky"
            case .text("automatic"): shown.confirm = true
            default: return nil
            }
            return shown
        }
        return result
    }

    public var knownKind: SettingKind? { SettingKind(rawValue: kind) }

    public func shown(in app: PhoneApp) -> Bool {
        let key = app == .moss ? "moss" : "moss-code"
        return apps.contains(key)
    }

    public init(
        id: String,
        section: String,
        title: String,
        help: String? = nil,
        apps: [String] = ["moss", "moss-code"],
        kind: String,
        choices: [SettingChoice]? = nil,
        choicesFrom: String? = nil,
        min: Double? = nil,
        max: Double? = nil,
        value: SettingValue? = nil,
        set: Bool? = nil,
        belongs: SettingBelongs = .computer,
        hereLine: String? = nil,
        change: SettingChange = .yes,
        asOf: Int64 = 0, downloadBytes: Int64? = nil
    ) {
        self.id = id
        self.section = section
        self.title = title
        self.help = help
        self.apps = apps
        self.kind = kind
        self.choices = choices
        self.choicesFrom = choicesFrom
        self.min = min
        self.max = max
        self.value = kind == "secret" ? nil : value
        self.set = set
        self.belongs = belongs
        self.hereLine = hereLine
        self.downloadBytes = downloadBytes
        self.change = change
        self.asOf = asOf
    }
}

/// One environment's settings list (`SettingsComputerList`).
public struct SettingsComputerList: Identifiable, Hashable, Sendable {
    public var id: String { device }
    public var computer: String
    public var device: String
    public var isSelf: Bool
    public var online: Bool
    public var older: Bool
    public var asOf: Int64?
    public var entries: [SettingsEntry]

    public init(
        computer: String,
        device: String,
        isSelf: Bool,
        online: Bool,
        older: Bool = false,
        asOf: Int64? = nil,
        entries: [SettingsEntry]
    ) {
        self.computer = computer
        self.device = device
        self.isSelf = isSelf
        self.online = online
        self.older = older
        self.asOf = asOf
        self.entries = entries
    }
}

/// The paired environment runs an older MOSS that does not offer the one settings list (`"settings.list"` feature absent).
public struct SettingsNotOffered: Error, Equatable, Sendable {
    public init() {}
}

/// The environment refused a settings change or choice read; `words` is the engine's own sentence, shown as it is.
public struct SettingsRefused: Error, LocalizedError, Equatable, Sendable {
    public var words: String
    public init(words: String) { self.words = words }
    public var errorDescription: String? { words }
}
