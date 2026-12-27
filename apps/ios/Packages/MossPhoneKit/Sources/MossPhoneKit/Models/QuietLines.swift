import Foundation

/// A background task of a coding session that is over.
public struct FinishedTask: Hashable, Sendable {
    /// Stopped is neither a success nor a failure.
    public enum End: Hashable, Sendable { case completed, failed, stopped }
    public var title: String
    public var end: End
    /// What the environment told the agent of it afterwards; plain text.
    public var report: String?
    /// Its id among the session's tasks, where it was told with one: its output is opened by it while it can still be had.
    public var id: String?
    public init(title: String, end: End, report: String? = nil, id: String? = nil) { self.title = title; self.end = end; self.report = report; self.id = id }
}

/// What a coding session's conversation says in one quiet line, as the desktop does (`project.ts`).
public enum QuietLine: Hashable, Sendable {
    /// The model was out of reach: one line each time, however often it was asked again.
    case connection
    /// Background tasks that ended with nothing between them share one line.
    case tasks([FinishedTask])
    /// The session was made shorter; `tokens`: what it held before, where that is known.
    case compacted(tokens: Int64?)
    /// No lines, only what the ones above go by: a task's end by its id as it is told, a turn that began, and a step the phone draws nothing of.
    case ended(FinishedTask, task: String?)
    case began
    case worked
}

extension ChatMessage {
    public static func quiet(_ line: QuietLine, id: String, at: Int64) -> ChatMessage {
        var m = ChatMessage(id: id, role: .note, text: "", at: at)
        m.quiet = line
        return m
    }
    /// It is never drawn: the lines go by it.
    public var isSign: Bool { quiet == .began || quiet == .worked }
    /// The turn ended because the model couldn't be reached.
    var lostConnection: Bool { error && (failureCode == "network" || failureCode == "connection_closed") }
    var isTasks: Bool { if case .tasks = quiet { return true }; return false }
}

enum QuietLines {
    /// The conversation with its quiet lines, from all that is held of it: the same whether it was heard, read again, or read page by page.
    /// `coding`: a session of the person's own; another agent's keeps the plain line of a turn that failed.
    static func fold(_ all: [ChatMessage], coding: Bool) -> [ChatMessage] {
        guard all.contains(where: { $0.quiet != nil || coding && $0.lostConnection }) else { return all }
        var out: [ChatMessage] = []
        out.reserveCapacity(all.count)
        // The line of the time the model is out of reach now, the line of tasks nothing came after yet, and each task's place by its id.
        var outage: Int?
        var group: Int?
        var places: [String: (row: Int, task: Int)] = [:]
        for m in all {
            switch m.quiet {
            case .began, .worked: outage = nil
            case .connection:
                if outage == nil { outage = out.count; group = nil; out.append(m) }
            case .ended(let task, let id):
                var tasks = [task]
                tasks[0].id = id
                let row = group ?? out.count
                if group == nil { out.append(m) } else if case .tasks(let before)? = out[row].quiet { tasks = before + tasks }
                out[row].quiet = .tasks(tasks)
                group = row
                if let id { places[id] = (row, tasks.count - 1) }
            default:
                if let id = m.reportOf, m.approval == nil, let place = places[id], case .tasks(var tasks)? = out[place.row].quiet, tasks[place.task].report == nil {
                    tasks[place.task].report = m.text
                    out[place.row].quiet = .tasks(tasks)
                } else if coding, m.lostConnection {
                    // Why the turn ended stands in the line of the same time, with what can be done about it.
                    if outage == nil { outage = out.count; group = nil; out.append(.quiet(.connection, id: m.id, at: m.at)) }
                    if let outage { out[outage].text = m.text; out[outage].failureCode = m.failureCode; out[outage].failureDetails = m.failureDetails }
                } else if m.failedTurn, let row = outage, out[row].failureCode != nil {
                    // The turn's end: that line can be tried again from. It stays the same line on the screen.
                    out[row].row = out[row].rowID
                    out[row].id = m.id
                    out[row].failedTurn = true
                } else if m.step != nil, m.step?.name == nil, m.page == nil {
                    // A step's end stands in that step's line.
                    out.append(m)
                } else {
                    if m.step != nil || m.role == .agent || m.role == .thinking { outage = nil }
                    group = nil
                    out.append(m)
                }
            }
        }
        return out
    }
}

/// The words of a line of finished tasks. The one that failed is named, and "failed" alone wears the red.
struct FinishedWords: Equatable {
    /// What stands before "failed": the task's name, or how many; `nil`: none failed.
    var before: String?
    /// It is a task's own name, which gives way where the line is short.
    var named = false
    var rest = ""

    init(_ tasks: [FinishedTask]) {
        let failed = tasks.filter { $0.end == .failed }, stopped = tasks.count { $0.end == .stopped }, done = tasks.count - failed.count - stopped
        if failed.count == 1 { before = Sealed.visible(failed[0].title); named = true } else if !failed.isEmpty { before = phoneText("{0} tasks", failed.count) }
        func add(_ words: String) { rest += before == nil && rest.isEmpty ? words : phoneText(", {0}", words) }
        if done > 0 { add(done == 1 ? phoneText("1 task completed") : phoneText("{0} tasks completed", done)) }
        if stopped > 0 { add(stopped == 1 ? phoneText("1 task stopped") : phoneText("{0} tasks stopped", stopped)) }
    }
    static var failed: String { phoneText("failed") }
    /// The whole line, as it is read aloud.
    var line: String { before.map { "\($0) \(Self.failed)\(rest)" } ?? rest }
}

extension FinishedTask.End {
    var words: String {
        switch self { case .completed: phoneText("finished"); case .failed: phoneText("failed"); case .stopped: phoneText("was stopped") }
    }
}

enum CompactedWords {
    /// "317.8K"; under a thousand as it is.
    static func size(_ n: Int64) -> String {
        if n < 1000 { return "\(n)" }
        let tenths = Int64((Double(n) / 100).rounded())
        return tenths % 10 == 0 ? "\(tenths / 10)K" : "\(tenths / 10).\(tenths % 10)K"
    }
    static func line(_ tokens: Int64?) -> String {
        guard let tokens, tokens > 0 else { return phoneText("Compacted session") }
        return phoneText("Compacted session · from {0} tokens", size(tokens))
    }
}

/// The provider is asked again for the turn that runs: the `attempt`th time of `most`.
public struct TurnRetry: Hashable, Sendable {
    public var attempt: Int
    public var most: Int
    /// The wait before it, in milliseconds.
    public var wait: Int64
    public init(attempt: Int, most: Int, wait: Int64) { self.attempt = attempt; self.most = most; self.wait = wait }
    /// With no newer one this long after the wait, the provider answers (the desktop's `RETRY_ANSWERS_MS`).
    static let answers: Int64 = 5_000
    /// A wait nobody would believe is no reason to say it for ever.
    func holds(_ answers: Int64 = Self.answers) -> Int64 { min(max(0, wait), 600_000) + answers }
    var line: String { phoneText("Request failed · Retrying ({0}/{1})", attempt, most) }
}

/// The steps of a coding session the phone draws nothing of, as far as its quiet lines go by them: the first one after the model was out of reach says
/// that it answered again. One sign is enough, however many steps follow.
public struct QuietSigns: Sendable {
    private var said = false
    public init() {}
    public mutating func began() { said = true }
    /// The model was out of reach again: the next step counts.
    public mutating func drawn(_ m: ChatMessage) { if m.quiet == .connection || m.lostConnection { said = false } }
    /// A step of the agent's; `nil`: it was said already.
    public mutating func worked(id: String) -> ChatMessage? {
        if said { return nil }
        said = true
        return .quiet(.worked, id: id, at: 0)
    }
}
