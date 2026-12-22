#if DEBUG
import Foundation

extension SampleData {
    static var projectSessions: [SessionRow] {
        let group = CodingProject(id: "c5", name: "Settings refresh")
        let roles = ["c5": group.name, "c1": "Pairing", "c2": "Settings", "c3": "Review"]
        return sessions.map { session in
            var row = session
            if let title = roles[row.id] {
                row.title = title
                row.codingProject = group
                row.waiting = nil
            }
            return row
        }
    }
}
#endif
