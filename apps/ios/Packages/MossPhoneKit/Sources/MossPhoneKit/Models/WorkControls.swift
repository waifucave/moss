import Foundation

public struct PhoneControls: Decodable, Sendable {
    public let features, privateChats: [String]
}

/// Optional controls from the environment, read independently of the composer's required fields.
public struct WorkControls: Decodable, Equatable, Sendable {
    public struct Many: Decodable, Equatable, Sendable { public var on: Bool; public let atOnce: Int; public let helpers: Bool? }
    public struct Style: Decodable, Equatable, Sendable {
        public struct Choice: Decodable, Equatable, Sendable { public let name: String }
        public var now: String
        public let list: [Choice]
    }
    public struct Compact: Decodable, Equatable, Sendable {
        public struct Place: Decodable, Equatable, Sendable { public let limit, room: Int }
        public var size: Int?
        public let auto: Place
        public let sizes: [Place]
    }
    public var manyAgents: Many?
    public var style: Style?
    public var compactAt: Compact?
    public let changesFolder: Bool?
    public let plans: Bool?
}

public struct CodeContext: Decodable, Sendable {
    public struct Fill: Decodable, Sendable {
        struct Item: Decodable, Sendable { let name: String; let server: String?; let tokens: Int }
        let parts: [String: Int]
        let deferred: [String: Int]?
        let items: [String: [Item]]?
    }
    let used: Double?
    let tokens, window: Int?
    let measured: Bool?
    let fill: Fill?
}

public struct AgentGroup: Codable, Hashable, Sendable {
    public let call: String?
    public let running, finished: Int64
    public let tokens: Int64?
    public init(call: String? = nil, running: Int64, finished: Int64, tokens: Int64?) {
        self.call = call
        self.running = running; self.finished = finished; self.tokens = tokens
    }
}
public struct SessionTab: Codable, Identifiable, Hashable, Sendable {
    public let id, title: String
    public let running, away: Bool
    public init(id: String, title: String, running: Bool, away: Bool) {
        self.id = id; self.title = title; self.running = running; self.away = away
    }
}
public enum WorkChange: Sendable { case many(Bool), style(String), compactAt(Int?), folder(String) }
