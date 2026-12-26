import Foundation

public struct CodeSchedules: Decodable, Sendable {
    let routines: [CodeSchedule]
    var away: [String]?
}
public struct CodeRun: Identifiable, Decodable, Sendable {
    let session, outcome: String
    let startedAt: Int64
    var endedAt: Int64?
    var summary: String?
    var passedOver: Int?
    public var id: String { session }
}
public struct CodeSchedule: Identifiable, Decodable, Sendable {
    public let id, computer: String
    var name, schedule, backend, root, state: String
    var model, effort, level, running: String?
    var nextRunAt: Int64?
    var last: CodeRun?
    var offline, needsYou: Bool?
    var paused: Bool { state == "paused" }
    var key: String { computer + "/" + id }
}
public struct CodeSchedulePage: Decodable, Sendable {
    let routine: CodeSchedule
    let instructions: String
    var runs: [CodeRun]
}

public struct CodeScheduleDraft: Equatable, Sendable {
    var name = ""
    var computer = ""
    var root = ""
    var backend = "moss-code"
    var instructions = ""
    var schedule = "0 9 * * 1-5"
    var model = ""
    var effort = ""
    init() {}
    init(_ page: CodeSchedulePage) {
        let r = page.routine
        name = r.name; computer = r.computer; root = r.root; backend = r.backend
        instructions = page.instructions; schedule = r.schedule; model = r.model ?? ""; effort = r.effort ?? ""
    }

    var valid: Bool {
        let required = [name, computer, root, backend, instructions, schedule]
        return required.allSatisfy { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty } &&
            !name.contains(where: \.isNewline) && name.utf16.count <= 120 && root.utf16.count <= 4096 &&
            instructions.utf16.count <= 32_000 && schedule.utf16.count <= 200 && model.utf16.count <= 200 &&
            effort.utf16.count <= 32 && backend.utf16.count <= 128
    }

    public func request(editing previous: CodeSchedulePage?) throws -> Data {
        guard valid else { throw SessionPanelUnavailable() }
        var values: [String: Any] = [:]
        let was = previous.map(CodeScheduleDraft.init)
        if was?.name != name { values["name"] = name }
        if was?.root != root { values["root"] = root }
        if was?.backend != backend { values["backend"] = backend }
        if was?.instructions != instructions { values["instructions"] = instructions }
        if was?.schedule != schedule { values["schedule"] = schedule }
        for (key, field, old) in [("model", model, was?.model), ("effort", effort, was?.effort)] where field != old {
            if !field.isEmpty { values[key] = field } else if previous != nil { values[key] = NSNull() }
        }
        if let previous {
            guard previous.routine.computer == computer else { throw SessionPanelUnavailable() }
            return try JSONSerialization.data(withJSONObject: ["id": previous.routine.id, "computer": computer, "patch": values])
        }
        values["computer"] = computer
        return try JSONSerialization.data(withJSONObject: values)
    }
}

public enum ScheduleAction: Sendable { case pause(Bool), run, stop, remove, open(String) }

public protocol CodeScheduleClient: Sendable {
    func codeSchedules() async throws -> CodeSchedules
    func codeSchedule(_ row: CodeSchedule) async throws -> CodeSchedulePage
    func saveSchedule(_ draft: CodeScheduleDraft, editing: CodeSchedulePage?) async throws -> CodeSchedule
    func scheduleAction(_ row: CodeSchedule, _ action: ScheduleAction) async throws -> String?
}
public extension CodeScheduleClient {
    func codeSchedules() async throws -> CodeSchedules { throw SessionPanelUnavailable() }
    func codeSchedule(_ row: CodeSchedule) async throws -> CodeSchedulePage { throw SessionPanelUnavailable() }
    func saveSchedule(_ draft: CodeScheduleDraft, editing: CodeSchedulePage?) async throws -> CodeSchedule { throw SessionPanelUnavailable() }
    func scheduleAction(_ row: CodeSchedule, _ action: ScheduleAction) async throws -> String? { throw SessionPanelUnavailable() }
}
