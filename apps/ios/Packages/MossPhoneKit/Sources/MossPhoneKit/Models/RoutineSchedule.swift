import Foundation

/// When a routine runs, as a person sets it. The engine keeps one line (`every 6h`, or the five fields of cron); the two plain
/// forms a phone offers are read from it and written back to it, and any other line stays as it is, to be edited as text.
/// Android's `RoutineSchedule` reads and writes the same lines.
public enum RoutineSchedule: Hashable, Sendable {
    public enum Unit: String, CaseIterable, Sendable { case minutes = "m", hours = "h", days = "d"
        func interval(_ n: Int) -> String {
            switch self {
            case .minutes: return n == 1 ? phoneText("Every minute") : phoneText("Every {0} minutes", n)
            case .hours: return n == 1 ? phoneText("Every hour") : phoneText("Every {0} hours", n)
            case .days: return n == 1 ? phoneText("Every day") : phoneText("Every {0} days", n)
            }
        }
    }
    case every(Int, Unit)
    /// Days as the engine counts them: 0 is Sunday.
    case at(hour: Int, minute: Int, days: Set<Int>)
    /// One moment: it runs then, once, and goes from the list.
    case once(Date)
    case written(String)

    public static let everyDay = Set(0...6)
    public static let weekdays: Set<Int> = [1, 2, 3, 4, 5]

    public init(_ spec: String) {
        let line = spec.trimmingCharacters(in: .whitespacesAndNewlines)
        self = Self.interval(line) ?? Self.clock(line) ?? Self.moment(line) ?? .written(line)
    }

    private static func interval(_ line: String) -> RoutineSchedule? {
        let parts = line.split(whereSeparator: \.isWhitespace)
        guard parts.count == 2, parts[0] == "every", let unit = parts[1].last.flatMap({ Unit(rawValue: String($0)) }),
              let n = number(String(parts[1].dropLast()), 1...99_999) else { return nil }
        return .every(n, unit)
    }
    /// `at 2026-12-27T08:00:00Z`: the engine keeps the moment itself, whatever the person's clock said.
    private static func moment(_ line: String) -> RoutineSchedule? {
        guard line.hasPrefix("at ") else { return nil }
        let text = line.dropFirst(3).trimmingCharacters(in: .whitespaces)
        for fraction in [false, true] { if let date = try? Date(text, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: fraction)) { return .once(date) } }
        return nil
    }
    private static func clock(_ line: String) -> RoutineSchedule? {
        let f = line.split(whereSeparator: \.isWhitespace).map(String.init)
        guard f.count == 5, f[2] == "*", f[3] == "*", let minute = number(f[0], 0...59), let hour = number(f[1], 0...23), let days = days(f[4]) else { return nil }
        return .at(hour: hour, minute: minute, days: days)
    }
    private static func number(_ s: String, _ range: ClosedRange<Int>) -> Int? {
        guard !s.isEmpty, s.utf8.allSatisfy({ (48...57).contains($0) }), let n = Int(s), range.contains(n) else { return nil }
        return n
    }
    private static func days(_ field: String) -> Set<Int>? {
        if field == "*" { return everyDay }
        var out = Set<Int>()
        for part in field.split(separator: ",", omittingEmptySubsequences: false) {
            let ends = part.split(separator: "-", omittingEmptySubsequences: false).map { number(String($0), 0...7) }
            guard (1...2).contains(ends.count), let lo = ends.first ?? nil, let hi = ends.last ?? nil, lo <= hi else { return nil }
            out.formUnion((lo...hi).map { $0 % 7 })
        }
        return out
    }

    /// The line the engine keeps.
    public var spec: String {
        switch self {
        case .every(let n, let unit): return "every \(n)\(unit.rawValue)"
        case .at(let hour, let minute, let days):
            let field = days == Self.everyDay ? "*" : days == Self.weekdays ? "1-5" : days.sorted().map(String.init).joined(separator: ",")
            return "\(minute) \(hour) * * \(field)"
        case .once(let date): return "at \(date.formatted(.iso8601))"
        case .written(let line): return line.trimmingCharacters(in: .whitespacesAndNewlines)
        }
    }
    public var complete: Bool {
        switch self {
        case .every(let n, _): return n > 0
        case .at(_, _, let days): return !days.isEmpty
        case .once(let date): return date > .now
        case .written: return !spec.isEmpty
        }
    }

    /// The same in words; a line of any other form is shown as it is written.
    public func words(locale: Locale = .current, zone: String? = nil) -> String {
        switch self {
        case .every(let n, let unit): return unit.interval(n)
        case .at(let hour, let minute, let days):
            var calendar = Calendar(identifier: .gregorian); calendar.locale = locale
            let date = calendar.date(from: DateComponents(year: 2001, month: 1, day: 1, hour: hour, minute: minute)) ?? Date()
            var style = Date.FormatStyle(date: .omitted, time: .shortened); style.locale = locale; style.timeZone = calendar.timeZone
            let names = calendar.shortStandaloneWeekdaySymbols
            let which = days == Self.everyDay ? phoneText("Every day") : days == Self.weekdays ? phoneText("Weekdays") : days == [0, 6] ? phoneText("Weekends")
                : ((days.sorted { ($0 + 6) % 7 < ($1 + 6) % 7 }).map { names[$0] }).joined(separator: PhoneWords.current.language == "ja" ? "、" : ", ")
            return phoneText("{0} at {1}", which, date.formatted(style))
        case .once(let date):
            var style = Date.FormatStyle(date: .abbreviated, time: .shortened); style.locale = locale
            if let zone, let tz = TimeZone(identifier: zone) { style.timeZone = tz }
            return phoneText("Once, {0}", date.formatted(style))
        case .written(let line): return line
        }
    }
}

/// Where a routine runs, as the engine names it, with what the person reads: the desktop has the same words.
public enum RoutineThread: String, CaseIterable, Decodable, Sendable { case main, fork, new
    var title: String { switch self { case .main: "In the chat"; case .fork: "On the side, knows the chat"; case .new: "On the side, starts fresh" } }
    var says: String {
        switch self {
        case .main: "Wakes {0} in your conversation, as a message would."
        case .fork: "Starts as a copy of your conversation. {0} tells you only what matters."
        case .new: "Starts with the words above alone. {0} tells you only what matters."
        }
    }
    /// One this app doesn't know yet runs on its own.
    public init(from decoder: any Decoder) throws { self = Self(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .new }
}

/// What the person changed on a routine; only that is sent (`routine.edit`).
public struct RoutinePatch: Hashable, Sendable {
    public var name: String?
    public var schedule: String?
    public var instructions: String?
    public var paused: Bool?
    public var thread: RoutineThread?
    /// Other values for the fields of a plugin's trigger; an empty one takes the field out.
    public struct Trigger: Hashable, Sendable { public var type: String; public var fields: [String: String]; public init(type: String, fields: [String: String]) { self.type = type; self.fields = fields } }
    public var trigger: Trigger?
    public init(name: String? = nil, schedule: String? = nil, instructions: String? = nil, paused: Bool? = nil, thread: RoutineThread? = nil, trigger: Trigger? = nil) {
        self.name = name; self.schedule = schedule; self.instructions = instructions; self.paused = paused; self.thread = thread; self.trigger = trigger
    }
    public var isEmpty: Bool { self == RoutinePatch() }
    var json: [String: Any] {
        var o: [String: Any] = [:]
        o["name"] = name; o["schedule"] = schedule; o["instructions"] = instructions; o["paused"] = paused; o["thread"] = thread?.rawValue
        if let trigger { o["trigger"] = ["type": trigger.type, "fields": trigger.fields] }
        return o
    }
}
/// What starts a routine where a plugin's trigger does (`routine.get`): its text fields as the plugin describes them, and what stands in them.
public struct RoutineTrigger: Codable, Hashable, Sendable {
    public struct Field: Codable, Hashable, Sendable { public let key, title: String; public let required: Bool?; public let example: String?; public let max: Int?
        /// It has this one value or none: a switch.
        public var only: String?
    }
    public let type, title: String
    public let fields: [String: String]
    /// What a field's value is called, where the value is an id; none from an older environment.
    public var names: [String: String]?
    /// How it works now, in the plugin's words; none from an older environment.
    public var note: String?
    public let form: [Field]
    /// What stands in the fields: a person's or a channel's name in place of its id.
    public var shown: [String: String] { fields.merging(names ?? [:]) { _, name in name } }
}
/// One thing beside a time that can start a routine (`routine.starts`): its fields, in its plugin's words. `webhook`, a call of the routine's own web address, has none.
public struct RoutineStart: Codable, Hashable, Sendable {
    /// Its service has to be connected first. `card`: one of the Mac's own apps, which is connected on the environment alone.
    public struct Connect: Codable, Hashable, Sendable { public let plugin, name: String; public var card: Bool? }
    public static let webhook = "webhook"
    public let type, title: String
    public let form: [RoutineTrigger.Field]
    public var connect: Connect?
}
/// What can start a bot's routines beside a time, on the environment it runs on.
public struct RoutineStarts: Sendable { public let computer: String; public let starts: [RoutineStart] }
/// A routine with what it does, as its file has it now (`routine.get`). `trigger`: none from an environment from before 2026-12-28.
public struct RoutineText: Sendable { public let routine: PhoneRoutine; public let instructions: String; public var trigger: RoutineTrigger?
    /// One a call of its web address starts, and the address once there is one; its key never comes to a phone.
    public var webhook: RoutineAddress?
}
public struct RoutineAddress: Decodable, Hashable, Sendable { public let url: String? }

private struct RoutineAnswer: Decodable {
    let routine: PhoneRoutine; let instructions: String?; let trigger: RoutineTrigger?; let webhook: RoutineAddress?
    enum CodingKeys: CodingKey { case routine, instructions, trigger, webhook }
    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        routine = try c.decode(PhoneRoutine.self, forKey: .routine); instructions = try c.decodeIfPresent(String.self, forKey: .instructions)
        // One this app can't read is as one that isn't there: the rest can still be changed.
        trigger = try? c.decodeIfPresent(RoutineTrigger.self, forKey: .trigger)
        webhook = try? c.decodeIfPresent(RoutineAddress.self, forKey: .webhook)
    }
}
extension HostRequest where Answer == RoutineText {
    public static func routine(_ id: String, bot: String) -> Self {
        make("routine.get", ["bot": bot, "id": id]) { data, _ in
            let a = try JSONDecoder().decode(RoutineAnswer.self, from: data)
            guard let text = a.instructions, a.routine.id == id, a.routine.bot == bot else { throw NotSaved() }
            return RoutineText(routine: a.routine, instructions: text, trigger: a.trigger, webhook: a.webhook)
        }
    }
}
/// One this app can't read is left out; the others can still be used.
private struct StartsAnswer: Decodable {
    struct One: Decodable { let start: RoutineStart?; init(from decoder: any Decoder) throws { start = try? RoutineStart(from: decoder) } }
    let computer: String, starts: [One]
}
extension HostRequest where Answer == RoutineStarts {
    public static func routineStarts(bot: String) -> Self {
        make("routine.starts", ["bot": bot]) { data, visible in
            let read = try JSONDecoder().decode(StartsAnswer.self, from: data)
            return RoutineStarts(computer: visible(read.computer), starts: read.starts.compactMap(\.start))
        }
    }
}
extension HostRequest where Answer == PhoneRoutine {
    public static func editRoutine(_ id: String, bot: String, _ patch: RoutinePatch) -> Self {
        make("routine.edit", ["bot": bot, "id": id, "patch": patch.json]) { data, _ in try JSONDecoder().decode(RoutineAnswer.self, from: data).routine }
    }
    /// A routine the person makes: its name, what starts it (a schedule or a trigger, never both) and what it does.
    public static func createRoutine(bot: String, _ routine: RoutinePatch) -> Self {
        make("routine.create", routine.json.merging(["bot": bot]) { _, new in new }) { data, _ in try JSONDecoder().decode(RoutineAnswer.self, from: data).routine }
    }
}
extension HostRequest where Answer == Void {
    public static func runRoutine(_ id: String) -> Self { make("routine.runNow", ["id": id]) { _, _ in } }
    public static func removeRoutine(_ id: String, bot: String) -> Self { make("routine.remove", ["bot": bot, "id": id]) { _, _ in } }
}
