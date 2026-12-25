import Foundation

/// In-memory store of unsent composer drafts, scoped per `(hostID, sessionID)` so switching hosts keeps each
/// host's drafts separate and never mixes drafts across hosts even when two hosts share a session id.
@MainActor
public final class HostDraftStore {
    private var drafts: [String: [String: String]] = [:]
    /// What the person has picked and written on the question that waits in a session, for as long as it waits.
    private var works: [String: [String: QuestionWork]] = [:]

    public init() {}

    public func draft(host: String, session: String) -> String {
        drafts[host]?[session] ?? ""
    }

    public func setDraft(_ text: String, host: String, session: String) {
        if text.isEmpty {
            drafts[host]?[session] = nil
            if drafts[host]?.isEmpty == true { drafts[host] = nil }
        } else {
            drafts[host, default: [:]][session] = text
        }
    }

    func work(host: String, session: String) -> QuestionWork? { works[host]?[session] }
    func setWork(_ work: QuestionWork?, host: String, session: String) {
        works[host, default: [:]][session] = work
        if works[host]?.isEmpty == true { works[host] = nil }
    }

    public func clear(host: String) {
        works[host] = nil
        drafts[host] = nil
    }
}
