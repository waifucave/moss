import Foundation

public struct SessionConnection: Decodable, Hashable, Sendable {
    public struct Endpoint: Decodable, Hashable, Sendable {
        public let session: String?
    }
    public let from: Endpoint
    public let to: Endpoint

    /// A remote core.event is the event itself. A person's message has no source block.
    public static func live(_ json: String) -> Self? {
        struct Link: Decodable {
            struct Source: Decodable { let end: String; let session: String? }
            let type: String
            let from: Source
            let to: Endpoint
            let link: String
        }
        guard let event = try? JSONDecoder().decode(Link.self, from: Data(json.utf8)),
              event.type == "session_link", event.from.end == "session",
              ["message", "spawn", "report"].contains(event.link),
              let source = event.from.session, let target = event.to.session, source != target,
              validID(source), validID(target) else { return nil }
        return Self(from: Endpoint(session: source), to: Endpoint(session: target))
    }

    private static func validID(_ value: String) -> Bool {
        (1...128).contains(value.utf8.count) && value.utf8.allSatisfy {
            (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0)
                || [45, 46, 58, 95].contains($0)
        }
    }
}

public struct CodeEnvironment: Decodable, Sendable {
    public let name: String
    public let state: String
}

/// Keep the same bounded number of directed pairs as session.links.
struct CanvasLinks {
    private(set) var pairs: [SessionConnection] = []

    mutating func replace(_ records: [SessionConnection]) {
        var seen = Set<SessionConnection>()
        pairs = Array(records.filter {
            $0.from.session != nil && $0.to.session != nil && $0.from != $0.to && seen.insert($0).inserted
        }.prefix(1024))
    }

    mutating func received(_ link: SessionConnection) {
        pairs.removeAll { $0 == link }
        pairs.insert(link, at: 0)
        if pairs.count > 1024 { pairs.removeLast() }
    }

    mutating func remove(_ id: String) {
        pairs.removeAll { $0.from.session == id || $0.to.session == id }
    }
}
