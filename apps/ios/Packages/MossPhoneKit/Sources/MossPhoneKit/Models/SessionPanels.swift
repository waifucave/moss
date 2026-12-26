import Foundation

/// Panel responses live only for the lifetime of the sheet.
public struct SessionChanges: Decodable, Sendable {
    public struct File: Decodable, Identifiable, Sendable {
        var mark: String?
        var seen: Bool?
        public var id: String { path }
        public let path: String
        public let status: String
        public let from: String?
        public let added: Int
        public let removed: Int
        public let hunks: [Hunk]?
        public let tooLarge: Bool?
        public let binary: Bool?
    }
    public struct Hunk: Decodable, Sendable {
        public let header: String
        public let lines: [Line]
    }
    public struct Line: Decodable, Sendable {
        var old, new: Int?
        public let kind: String
        public let text: String
    }
    public let files: [File]
    public let notice: String?
    var base, target: String?
    var bases, targets: [String]?
}

public struct SessionFilePage: Decodable, Sendable {
    public struct Entry: Decodable, Identifiable, Sendable {
        public var id: String { name }
        public let name: String
        public let folder: Bool
    }
    public let entries: [Entry]?
    public let data: Data?
    public let size: Int?
    public let modified: Int64?
    public let next: Int?
}

public struct SessionPanelUnavailable: Error, Sendable { public init() {} }
