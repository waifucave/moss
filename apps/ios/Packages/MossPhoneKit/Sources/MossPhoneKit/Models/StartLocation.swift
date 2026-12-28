import Foundation

/// The folder and repository pickers use paths returned by the selected environment.
public struct StartDirectory: Decodable, Sendable {
    public struct Folder: Decodable, Identifiable, Sendable {
        public var id: String { root }
        let root, name: String
        var repository: Bool?
        var branch: String?
    }
    public struct Git: Decodable, Sendable {
        struct Branch: Decodable, Sendable { let name: String }
        let repository: String
        var branch: String?
        let branches: [Branch]
    }
    let root, name: String
    var parent: String?
    let folders: [Folder]
    var recent: [Folder]?
    let more: Bool
    var git: Git?
}
public struct StartRepositories: Decodable, Sendable {
    struct Repository: Decodable, Identifiable, Sendable {
        var id: String { repo }
        let repo: String
        var root: String?
    }
    let signedIn: Bool
    let repositories: [Repository]
    let more: Bool
}
public struct RepositoryClone: Decodable, Sendable {
    let state: String
    var step: String?
    var percent: Int?
    var folder: StartDirectory.Folder?
    var why: String?
}

public protocol StartLocationClient: Sendable {
    func startDirectory(on computer: String, root: String?) async throws -> StartDirectory
    func repositories(on computer: String, refresh: Bool) async throws -> StartRepositories
    func clone(on computer: String, repo: String) async throws -> String
    func cloneStatus(on computer: String, id: String) async throws -> RepositoryClone
    func stopClone(on computer: String, id: String) async throws
}
public extension StartLocationClient {
    func startDirectory(on computer: String, root: String?) async throws -> StartDirectory { throw SessionPanelUnavailable() }
    func repositories(on computer: String, refresh: Bool) async throws -> StartRepositories { throw SessionPanelUnavailable() }
    func clone(on computer: String, repo: String) async throws -> String { throw SessionPanelUnavailable() }
    func cloneStatus(on computer: String, id: String) async throws -> RepositoryClone { throw SessionPanelUnavailable() }
    func stopClone(on computer: String, id: String) async throws { throw SessionPanelUnavailable() }
}
