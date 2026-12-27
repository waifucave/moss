import Foundation

public struct RepositoryChanges: Decodable, Sendable {
    struct Pull: Identifiable, Decodable, Sendable {
        struct Counts: Decodable, Sendable { let total, done, failed: Int }
        var id: String { url }
        let number: Int
        let title, url, state, repo: String
        let checks: String?
        let counts: Counts?
        let added, removed: Int?
        let linked: Bool?
    }
    let label: String
    let base, repository: String?
    let added, removed, files, uncommitted: Int
    let prs: [Pull]
    let canCreatePr: Bool
}

public struct BranchList: Decodable, Sendable {
    struct Branch: Decodable, Sendable { let name: String; let elsewhere, remote: Bool? }
    let current: String?
    let branches: [Branch]
}

public struct FilePoints: Decodable, Sendable {
    public struct Point: Decodable, Identifiable, Sendable { public let id: String; let at: Int64; let text: String }
    let git: Bool
    let points: [Point]
}
public struct RestorePreview: Decodable, Sendable {
    struct File: Decodable, Sendable { let path, what: String; let after: Bool? }
    let now: String
    let total, after, largeTotal: Int
    let files: [File]
    let large: [String]
}

public enum RepositoryAction: Sendable {
    case seen(path: String, mark: String, seen: Bool)
    case branch(String, create: Bool)
    case createPR(title: String?, body: String, base: String?, draft: Bool)
    case unlinkPR(String)
    case restore(point: String, now: String)
}

public protocol RepositoryClient: Sendable {
    func compare(_ id: String, base: String?, target: String?) async throws -> SessionChanges
    func unchanged(_ id: String, path: String, base: String?, target: String?, from: Int, to: Int) async throws -> [String]
    func repositoryChanges(_ id: String) async throws -> RepositoryChanges?
    func branches(_ id: String) async throws -> BranchList
    func filePoints(_ id: String) async throws -> FilePoints
    func restorePreview(_ id: String, point: String) async throws -> RestorePreview
    func repositoryAction(_ id: String, _ action: RepositoryAction) async throws
}
public extension RepositoryClient {
    func compare(_ id: String, base: String?, target: String?) async throws -> SessionChanges { throw SessionPanelUnavailable() }
    func unchanged(_ id: String, path: String, base: String?, target: String?, from: Int, to: Int) async throws -> [String] { throw SessionPanelUnavailable() }
    func repositoryChanges(_ id: String) async throws -> RepositoryChanges? { throw SessionPanelUnavailable() }
    func branches(_ id: String) async throws -> BranchList { throw SessionPanelUnavailable() }
    func filePoints(_ id: String) async throws -> FilePoints { throw SessionPanelUnavailable() }
    func restorePreview(_ id: String, point: String) async throws -> RestorePreview { throw SessionPanelUnavailable() }
    func repositoryAction(_ id: String, _ action: RepositoryAction) async throws { throw SessionPanelUnavailable() }
}
