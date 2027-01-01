import Foundation

public struct SessionMatches: Decodable, Sendable {
    struct Hit: Decodable, Sendable { let session, text, by: String; let seq: Int64? }
    struct Old: Decodable, Sendable { let id: String; let title: String? }
    let hits: [Hit]
    let old: [Old]
    let reading, cut: Bool
    var away: [String]?
}
public struct SessionArchive: Decodable, Sendable {
    struct Row: Identifiable, Decodable, Sendable { let id: String; let title, project: String?; let messages: Int }
    let sessions: [Row]
    let cursor: String?
}
public struct ArchivedMessages: Decodable, Sendable {
    struct Row: Decodable, Sendable { let type: String; let seq: Int64; let text: String? }
    let events: [Row]
    let cursor: String?
}
public struct OutsideSessions: Decodable, Sendable {
    struct Row: Identifiable, Decodable, Sendable {
        let token, folder, title: String
        let backend: String?
        var id: String { token }
    }
    let sessions: [Row]
    let failed: [String]?
}
public struct PlanUsage: Decodable, Sendable {
    struct Reading: Decodable, Sendable {
        let source, computer, plan, window: String
        let usedPercent: Double
        var resetsAt: Int64?
        var readAt: Int64?
        var note: String?
    }
    /// The windows running now.
    let readings: [Reading]
    /// The last known windows that are over, and the apps that are there and whose plan was never read. An environment from before them tells neither.
    var last: [Reading]?
    var unread: [String]?
    /// The apps that wait for something; one never read is in `unread` too.
    var waits: [Wait]?
    /// `not-opened`: macOS still has to ask about it before its first start. `slow`: it ran out of time again and again, and is asked again at `nextAt`.
    struct Wait: Decodable, Sendable {
        let source, computer, why: String
        var nextAt: Int64?
    }
}
public struct UsageTotals: Decodable, Sendable {
    struct Total: Decodable, Sendable {
        let key: String
        let inputTokens, outputTokens: Int64
        let costUsd: Double?
        /// Of a model, how fast it usually answers the bots.
        var speed: Speed? = nil
        /// The part of the cost that the provider reported; the rest was reckoned.
        var reportedUsd: Double? = nil
        /// No price is missing: what has no cost comes with a plan.
        var inPlan: Bool? = nil
    }
    /// The medians of the last four weeks, whatever the period, and how many answers they rest on.
    struct Speed: Decodable, Sendable {
        var tokensPerSecond: Double?
        var firstWordMs: Int64?
        var answers: Int64
    }
    let groups: [Total]
}
public struct CodeUsageRows: Decodable, Sendable {
    struct Row: Decodable, Identifiable, Sendable {
        let id, computer, source: String
        let at, inputTokens, outputTokens: Int64
        let model: String?
        let costUsd: Double?
        var reportedUsd: Double? = nil
        var inPlan: Bool? = nil
    }
    let rows: [Row]
    let next: String?
}
public protocol CodeDirectoryClient: Sendable {
    func findSessions(_ query: String) async throws -> SessionMatches
    func earlierSessions(_ query: String, cursor: String?) async throws -> SessionArchive
    func earlierMessages(_ id: String, cursor: String?) async throws -> ArchivedMessages
    func outsideSessions() async throws -> OutsideSessions
    func openOutside(_ token: String) async throws -> String
    /// `opened`: the person opened the page just now, so an app left alone for its time-outs is asked at once.
    func planUsage(on computer: String?, opened: Bool) async throws -> PlanUsage
    func usageTotals(on computer: String?, from: Int64, to: Int64, group: String, bot: String?) async throws -> UsageTotals
    func usageForSession(on computer: String?, from: Int64, to: Int64, session: String) async throws -> UsageTotals
    func usageRows(on computer: String?, from: Int64, to: Int64, cursor: String?) async throws -> CodeUsageRows
}
public extension CodeDirectoryClient {
    func findSessions(_ query: String) async throws -> SessionMatches { throw SessionPanelUnavailable() }
    func earlierSessions(_ query: String, cursor: String?) async throws -> SessionArchive { throw SessionPanelUnavailable() }
    func earlierMessages(_ id: String, cursor: String?) async throws -> ArchivedMessages { throw SessionPanelUnavailable() }
    func outsideSessions() async throws -> OutsideSessions { throw SessionPanelUnavailable() }
    func openOutside(_ token: String) async throws -> String { throw SessionPanelUnavailable() }
    func planUsage(on computer: String?, opened: Bool) async throws -> PlanUsage { throw SessionPanelUnavailable() }
    func planUsage(on computer: String?) async throws -> PlanUsage { try await planUsage(on: computer, opened: false) }
    func usageTotals(on computer: String?, from: Int64, to: Int64, group: String, bot: String?) async throws -> UsageTotals { throw SessionPanelUnavailable() }
    func usageForSession(on computer: String?, from: Int64, to: Int64, session: String) async throws -> UsageTotals { throw SessionPanelUnavailable() }
    func usageRows(on computer: String?, from: Int64, to: Int64, cursor: String?) async throws -> CodeUsageRows { throw SessionPanelUnavailable() }
}
