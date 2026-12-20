import Foundation

/// A named group is identified by its main session, independent of folders and display names.
public struct CodingProject: Identifiable, Codable, Hashable, Sendable {
    public let id: String
    public let name: String

    public init(id: String, name: String) {
        self.id = id
        self.name = name
    }

    struct Group: Identifiable {
        let project: CodingProject
        var rows: [SessionRow]
        var id: String { project.id }
        var lead: SessionRow? { rows.first(where: { $0.id == id }) }
    }

    /// Keep the list's current sort and filters. A member can be visible while its lead is filtered out.
    static func groups(_ ordered: [SessionRow]) -> [Group] {
        var groups: [Group] = []
        var indices: [String: Int] = [:]
        for row in ordered {
            guard let project = row.codingProject else { continue }
            let index = indices[project.id] ?? groups.count
            if index == groups.count {
                indices[project.id] = index
                groups.append(Group(project: project, rows: []))
            }
            if row.isProjectLead { groups[index].rows.insert(row, at: 0) }
            else { groups[index].rows.append(row) }
        }
        return groups
    }
}

public extension SessionRow {
    var isProjectLead: Bool { codingProject?.id == id }

    func projectState(hasCard: Bool) -> String {
        if hasCard || (needsYou?.cards ?? 0) > 0 { return "Approval needed" }
        switch badge {
        case .needsYou: return "Waiting for you"
        case .running: return "Working"
        case .waiting: return "Waiting"
        case .failed: return failure == "sign-in" ? "Needs sign-in" : "Failed"
        case .stopped: return "Stopped"
        case .none: return status == .idle ? "Done" : "Ready"
        }
    }
}

public extension ChatMessage {
    var memberActivityLine: String? {
        guard role == .agent || role == .user || role == .bot else { return nil }
        guard let line = text.split(whereSeparator: { $0.isNewline }).first else { return nil }
        let visible = line.trimmingCharacters(in: .whitespaces)
        return visible.isEmpty ? nil : String(visible.prefix(180))
    }
}
