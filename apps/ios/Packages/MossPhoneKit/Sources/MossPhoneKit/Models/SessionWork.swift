import Foundation

/// Only display metadata survives the phone core's transcript projection.
public struct WorkStep: Hashable, Sendable {
    public enum Mark: Hashable, Sendable { case longLabel, starting, started(String), stopped, unsent }
    public let call: String
    public let name: String?
    public var failed: Bool?
    public var mark: Mark?
    public let edited: Bool
    /// A message to another agent or session, and one line of what it is about: its writer's summary, else how it begins, else whom a notice is of.
    public let sends: Bool
    public let summary: String?
    public init(call: String, name: String?, failed: Bool? = nil, mark: Mark? = nil, edited: Bool = false, sends: Bool = false, summary: String? = nil) {
        self.call = call; self.name = name; self.failed = failed; self.mark = mark
        self.edited = edited; self.sends = sends; self.summary = summary
    }
    var starts: Bool { mark == .starting }
    var looksAtPicture: Bool {
        ["read", "view_image", "viewimage", "open_image", "image"].contains(name?.components(separatedBy: "__").last?.lowercased() ?? "")
    }
    var command: Bool { ["bash", "powershell"].contains(name?.components(separatedBy: "__").last?.lowercased() ?? "") }
    var group: String? {
        guard failed == false, let name, mark == nil || mark == .longLabel else { return nil }
        return command ? "commands" : sends ? "messages" : name
    }
    var started: String? { if case .started(let id) = mark { return id }; return nil }
    /// Only the app's own step titles use the language table. Tool names come from the session.
    var displayWords: String {
        if command || sends || name == nil || (mark != nil && mark != .longLabel) { return phoneText(words) }
        return words
    }
    var words: String {
        if sends { return mark == .stopped ? "Messaged an agent (1 stopped)" : failed == nil ? "Messaging an agent" : "Messaged an agent" }
        switch mark {
        case .starting: return failed == nil ? "Starting a session" : failed == true ? "Couldn't start a session" : "Tried to start a session"
        case .started: return "Started a session"
        case .unsent: return "Couldn't send the task to the new session"
        case .stopped: return "Tried to start a session (1 stopped)"
        default: return command ? (failed == true ? "Command failed" : "Command") : name ?? "Agent"
        }
    }
}

public struct WorkProposal: Hashable, Sendable {
    public let id, state, title: String
    public let task, root, session: String?
    public let worktree: Bool
    public private(set) var conversation: Bool
    public init(id: String, state: String, title: String, task: String?, root: String?, session: String?, worktree: Bool, conversation: Bool = false) {
        self.id = id; self.state = state; self.title = title; self.task = task; self.root = root; self.session = session; self.worktree = worktree
        self.conversation = conversation
    }
    var knowledge: String { conversation ? "Knows this conversation" : "Knows only its task" }
    var whereItWorks: String? {
        guard let root else { return nil }
        let parts = root.split(separator: "/")
        let place = parts.count >= 3 && parts.first == "home" ? "\(parts.last!) on \(parts[1])" : root
        return Sealed.visible(place + (worktree ? " · New worktree" : ""))
    }
    func after(_ previous: WorkProposal?) -> WorkProposal {
        // The receipt records the new session's id but does not repeat the original choice.
        var result = self
        if state == "started", previous?.id == id, previous?.conversation == true { result.conversation = true }
        return result
    }
}

struct FinishedStep: Hashable, Sendable, Identifiable {
    let id: String
    let step: WorkStep
    let at: Int64
}

/// Keep both records in the log so a result whose call is on an earlier page can still resolve it.
func workRows(_ messages: [ChatMessage], style: String = "standard", agentCall: String? = nil) -> [ChatMessage] {
    guard style == "short" || messages.contains(where: { $0.step != nil || $0.proposal != nil || $0.failedTurn }) else { return messages }
    var calls: [String: Int] = [:], offers: [String: Int] = [:], rows: [ChatMessage] = []
    let completed = Set(messages.compactMap { m -> String? in
        guard let step = m.step, step.name == nil, let failed = step.failed, style == "standard" || failed else { return nil }
        return step.call
    })
    var edits = [String](), turnStart = 0
    func finishTurn() {
        if !edits.isEmpty, rows.count > turnStart { rows[rows.count - 1].changedCalls = edits }
        edits.removeAll(keepingCapacity: true)
        turnStart = rows.count
    }
    for (index, m) in messages.enumerated() {
        // A failure and its completion describe one turn. Keep the error detail and the completion's retry identity.
        if m.failedTurn, index > 0, messages[index - 1].error,
           var failure = rows.last, failure.id == messages[index - 1].id, !failure.failedTurn {
            failure.failedTurn = true
            failure.id = m.id
            rows[rows.count - 1] = failure
            continue
        }
        if m.role == .user { finishTurn() }
        if let step = m.step {
            if step.name == nil {
                if step.edited && !edits.contains(step.call) { edits.append(step.call) }
                if let index = calls.removeValue(forKey: step.call) {
                    if rows[index].step?.starts == true { rows[index].step?.mark = step.mark ?? .starting }
                    rows[index].step?.failed = step.failed
                }
                // A connector result retires the call and leaves its page visible, even with short steps.
                if m.page != nil {
                    var page = m
                    page.step = nil
                    rows.append(page)
                }
                continue
            }
            guard style == "all" || step.call == agentCall || step.starts || step.command || step.mark == .longLabel || completed.contains(step.call) else { continue }
            calls[step.call] = rows.count
        } else if let proposal = m.proposal {
            if let index = offers[proposal.id] {
                let updated = proposal.after(rows[index].proposal)
                rows[index].proposal = updated
                continue
            }
            offers[proposal.id] = rows.count
        } else if m.role == .note && m.text == DeliveryWords.interrupted {
            for i in calls.values where rows[i].step?.starts == true || rows[i].step?.sends == true { rows[i].step?.mark = .stopped }
            calls.removeAll()
        }
        if style != "short" || m.thinking == nil { rows.append(m) }
    }
    finishTurn()
    guard style != "all" else { return rows }
    // Keep an unfinished step, a failure, a proposed session and a turn boundary on their own lines.
    // The full list remains available by expanding the summary or choosing Every step.
    var folded = [ChatMessage]()
    for row in rows {
        if let step = row.step, step.call != agentCall, let group = step.group, let prior = folded.indices.last,
           let previous = folded[prior].step, previous.call != agentCall, previous.group == group, folded[prior].changedCalls.isEmpty {
            if folded[prior].stepsTogether.isEmpty {
                let first = FinishedStep(id: folded[prior].id, step: previous, at: folded[prior].at)
                folded[prior].stepsTogether.append(first)
            }
            folded[prior].stepsTogether.append(FinishedStep(id: row.id, step: step, at: row.at))
            folded[prior].changedCalls = row.changedCalls
        } else { folded.append(row) }
    }
    return folded
}

public struct SessionWork: Decodable, Equatable, Sendable {
    public struct Row: Identifiable, Decodable, Equatable, Sendable {
        public struct Group: Decodable, Equatable, Sendable { let running, finished: Int }
        public struct Server: Decodable, Equatable, Sendable { let url, computer: String; let inside: Bool? }
        public let id, kind, title: String
        public var state: String
        public let startedAt: Int64
        public var endedAt: Int64?
        public var failed = 0
        public var canStop: Bool
        public var session, step, note, of: String?
        public var steps, output, connector: Bool?
        public var many: Group?
        public var server: Server?
        var running: Bool { state == "running" && endedAt == nil }
        var labelKey: String? { session == nil && (title.utf16.count > 40 || title.contains("\n")) ? "task:" + id : nil }
        var status: String {
            switch state { case "done": "Done"; case "failed": "Failed"; case "running": "Running"; default: "Unknown" }
        }
        var detail: String {
            var words = running && many != nil ? [] : [phoneText(status)]
            if let many { words.append(phoneText("{0} running · {1} finished", many.running, many.finished)) }
            if failed > 0 { words.append(phoneText("Failed") + " · \(failed)") }
            if let note { words.append(Sealed.visible(note)) }
            return words.joined(separator: " · ")
        }
    }
    public var tasks: [Row]
    public var running, finished: Int
    var activeCommands: Int { tasks.filter { $0.running && $0.kind == "command" }.count }
    var commandCount: String? {
        let count = activeCommands
        guard count > 0 else { return nil }
        return count == 1 ? phoneText("1 command") : phoneText("{0} commands", count)
    }
    var ended: [Row] {
        let rows = top.filter { !$0.running }
        return rows.filter { $0.state == "failed" || $0.failed > 0 } + rows.filter { $0.state != "failed" && $0.failed == 0 }
    }
    var top: [Row] {
        let groups = Set(tasks.filter { $0.many != nil }.map(\.id))
        return tasks.filter { !groups.contains($0.of ?? "") }
    }
    // Tasks identify a group by task id, not transcript call. If several run, open the list to choose.
    var activeGroup: Row? {
        let groups = tasks.filter { $0.many != nil && $0.running }
        return groups.count == 1 ? groups.first : nil
    }
    func agents(of group: String) -> [Row] { tasks.filter { $0.of == group } }
    func live(_ call: String) -> Row? {
        tasks.first { $0.step == call && $0.running && $0.output == true && $0.kind == "command" }
    }
}

public struct TaskPrint: Decodable, Equatable, Sendable {
    public let command: String?
    public let text: String
    public let cut: Bool
}
public struct TaskSteps: Decodable, Sendable {
    public struct Step: Identifiable, Decodable, Sendable { let title, state: String; public let id: String }
    public let steps: [Step]
    public let more: Int
}
public struct WorkLabels: Decodable, Sendable {
    public struct Entry: Decodable, Sendable { let of, label: String }
    public let labels: [Entry]
    public let making: [String]
}
public struct SessionOutputs: Decodable, Sendable {
    public struct Item: Identifiable, Decodable, Sendable { public let id: String; let name, kind: String }
    let items: [Item]
    let more: Int
    var away: String?
}
public struct AnswerPins: Decodable, Sendable {
    public struct Pin: Decodable, Sendable { let seq: Int64; let text: String }
    let pins: [Pin]
}

public protocol SessionWorkClient: Sendable {
    func retryFailedTurn(_ id: String) async throws -> Int64
    func simulators(_ id: String) async throws -> SimulatorList
    func watchSimulator(_ id: String, udid: String) async throws -> String
    func simulatorFrames(_ watch: String) async throws -> SimulatorStreamPart
    func stopSimulator(_ watch: String) async
    func turnChanges(_ id: String, calls: [String]) async throws -> TurnChanges
    func nextMessages(_ id: String) async throws -> [String]
    func exportMessages(_ id: String) async throws -> [ChatMessage]
    func toolPictures(_ id: String, call: String, after: Int64) async throws -> ToolPictures
    func servers(_ id: String) async throws -> ServedPages
    func openPage(_ id: String, url: String) async throws -> ViewableTab
    func phoneControls() async throws -> PhoneControls
    func beginPrivate(computer: String, model: String?, effort: String?) async throws -> String
    func endPrivate(_ id: String) async throws
    func context(_ id: String) async throws -> CodeContext
    func changeWork(_ id: String, _ change: WorkChange) async throws
    func overviewOrder() async throws -> String
    func saveOverviewOrder(_ order: String) async throws
    func work(_ id: String) async throws -> SessionWork
    func taskPrint(_ id: String, task: String) async throws -> TaskPrint
    func taskSteps(_ id: String, task: String) async throws -> TaskSteps
    func labels(_ id: String, of: [String], make: Bool) async throws -> WorkLabels
    func stopTask(_ id: String, task: String?) async throws -> Int
    func clearTasks(_ id: String) async throws
    func answerProposal(_ id: String, proposal: String, start: Bool) async throws -> String?
    func putAway(_ id: String, card: String) async throws
    func outputs(_ id: String) async throws -> SessionOutputs
    func pins(_ id: String) async throws -> AnswerPins
    func pin(_ id: String, seq: Int64, on: Bool) async throws
}

public extension SessionWorkClient {
    func retryFailedTurn(_ id: String) async throws -> Int64 { throw SessionPanelUnavailable() }
    func simulators(_ id: String) async throws -> SimulatorList { throw SessionPanelUnavailable() }
    func watchSimulator(_ id: String, udid: String) async throws -> String { throw SessionPanelUnavailable() }
    func simulatorFrames(_ watch: String) async throws -> SimulatorStreamPart { throw SessionPanelUnavailable() }
    func stopSimulator(_ watch: String) async {}
    func turnChanges(_ id: String, calls: [String]) async throws -> TurnChanges { throw SessionPanelUnavailable() }
    func nextMessages(_ id: String) async throws -> [String] { throw SessionPanelUnavailable() }
    func exportMessages(_ id: String) async throws -> [ChatMessage] { throw SessionPanelUnavailable() }
    func toolPictures(_ id: String, call: String, after: Int64) async throws -> ToolPictures { throw SessionPanelUnavailable() }
    func servers(_ id: String) async throws -> ServedPages { throw SessionPanelUnavailable() }
    func openPage(_ id: String, url: String) async throws -> ViewableTab { throw SessionPanelUnavailable() }
    func phoneControls() async throws -> PhoneControls { throw SessionPanelUnavailable() }
    func beginPrivate(computer: String, model: String?, effort: String?) async throws -> String { throw SessionPanelUnavailable() }
    func endPrivate(_ id: String) async throws { throw SessionPanelUnavailable() }
    func context(_ id: String) async throws -> CodeContext { throw SessionPanelUnavailable() }
    func changeWork(_ id: String, _ change: WorkChange) async throws { throw SessionPanelUnavailable() }
    func overviewOrder() async throws -> String { throw SessionPanelUnavailable() }
    func saveOverviewOrder(_ order: String) async throws { throw SessionPanelUnavailable() }
    func work(_ id: String) async throws -> SessionWork { throw SessionPanelUnavailable() }
    func taskPrint(_ id: String, task: String) async throws -> TaskPrint { throw SessionPanelUnavailable() }
    func taskSteps(_ id: String, task: String) async throws -> TaskSteps { throw SessionPanelUnavailable() }
    func labels(_ id: String, of: [String], make: Bool) async throws -> WorkLabels { throw SessionPanelUnavailable() }
    func stopTask(_ id: String, task: String?) async throws -> Int { throw SessionPanelUnavailable() }
    func clearTasks(_ id: String) async throws { throw SessionPanelUnavailable() }
    func answerProposal(_ id: String, proposal: String, start: Bool) async throws -> String? { throw SessionPanelUnavailable() }
    func putAway(_ id: String, card: String) async throws { throw SessionPanelUnavailable() }
    func outputs(_ id: String) async throws -> SessionOutputs { throw SessionPanelUnavailable() }
    func pins(_ id: String) async throws -> AnswerPins { throw SessionPanelUnavailable() }
    func pin(_ id: String, seq: Int64, on: Bool) async throws { throw SessionPanelUnavailable() }
}
