import Foundation

/// In-memory store of unsent composer drafts, scoped per `(hostID, sessionID)` so switching hosts keeps each
/// host's drafts separate and never mixes drafts across hosts even when two hosts share a session id.
@MainActor
public final class HostDraftStore {
    private var drafts: [String: [String: String]] = [:]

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

    public func clear(host: String) {
        drafts[host] = nil
    }
}
