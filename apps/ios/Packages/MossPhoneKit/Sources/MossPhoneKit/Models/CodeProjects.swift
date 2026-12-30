import Foundation

public struct ProjectList: Decodable, Sendable {
    let projects: [ProjectInfo]
}

public struct ProjectInfo: Identifiable, Decodable, Equatable, Sendable {
    struct State: Decodable, Equatable, Sendable { let sessions, working, needsYou: Int }
    public let id: String
    var name: String
    let computer, root, backend: String
    var icon, colour, goal, instructions: String?
    var folders: [String]?
    var pinned, offline: Bool?
    var finishedAt: Int64?
    var state: State?

    var valid: Bool {
        !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && name.utf16.count <= 120 &&
        !name.contains(where: \.isNewline) && (goal?.utf16.count ?? 0) <= 2000 &&
        (instructions?.utf16.count ?? 0) <= 16_000 && (folders?.count ?? 0) <= 20
    }

    /// Edit just the fields the person changed. Never send a stale copy of the rest of the project.
    public func patch(from original: Self) throws -> Data {
        guard id == original.id, valid else { throw SessionPanelUnavailable() }
        var changes: [String: Any] = [:]
        if name != original.name { changes["name"] = name }
        if pinned != original.pinned { changes["pinned"] = pinned == true }
        if folders != original.folders { changes["folders"] = folders ?? [] }
        for (key, old, new) in [("goal", original.goal, goal), ("instructions", original.instructions, instructions),
                                ("icon", original.icon, icon), ("colour", original.colour, colour)] where old != new {
            if let new, !new.isEmpty { changes[key] = new } else { changes[key] = NSNull() }
        }
        return try JSONSerialization.data(withJSONObject: ["id": id, "patch": changes])
    }
}

public struct ProjectPage: Decodable, Sendable {
    struct Member: Identifiable, Decodable, Sendable {
        let id, computer, status: String
        var title: String?
        var archived: Bool?
    }
    struct Suggestion: Decodable, Sendable { let title, text: String }
    let project: ProjectInfo
    let sessions: [Member]
    let suggestions: [Suggestion]
    var looking: Bool?
}

public struct ProjectDelivery: Decodable, Sendable {
    struct Missed: Decodable, Sendable {
        let session, environment, why: String
        var title, words: String?
    }
    let told: Int
    let missed: [Missed]
}

public struct AgentInstructions: Decodable, Sendable {
    struct Folder: Identifiable, Decodable, Sendable {
        let project, name: String
        var file: String?
        var notes: [String]
        var id: String { project }
    }
    let projects: [Folder]
}

public protocol CodeProjectClient: Sendable {
    func codeProjects() async throws -> ProjectList
    func codeProject(_ id: String) async throws -> ProjectPage
    func editProject(_ original: ProjectInfo, to updated: ProjectInfo) async throws
    func openMember(_ id: String, session: String) async throws
    func moveMember(_ session: String, to project: String?) async throws
    func tellMembers(_ id: String, words: String, message: String) async throws -> ProjectDelivery
    func instructionFolders() async throws -> AgentInstructions
    func instructionText(project: String?, note: String?) async throws -> String
    func saveInstructions(project: String?, note: String?, text: String?) async throws
}

public extension CodeProjectClient {
    func codeProjects() async throws -> ProjectList { throw SessionPanelUnavailable() }
    func codeProject(_ id: String) async throws -> ProjectPage { throw SessionPanelUnavailable() }
    func editProject(_ original: ProjectInfo, to updated: ProjectInfo) async throws { throw SessionPanelUnavailable() }
    func openMember(_ id: String, session: String) async throws { throw SessionPanelUnavailable() }
    func moveMember(_ session: String, to project: String?) async throws { throw SessionPanelUnavailable() }
    func tellMembers(_ id: String, words: String, message: String) async throws -> ProjectDelivery { throw SessionPanelUnavailable() }
    func instructionFolders() async throws -> AgentInstructions { throw SessionPanelUnavailable() }
    func instructionText(project: String?, note: String?) async throws -> String { throw SessionPanelUnavailable() }
    func saveInstructions(project: String?, note: String?, text: String?) async throws { throw SessionPanelUnavailable() }
}
