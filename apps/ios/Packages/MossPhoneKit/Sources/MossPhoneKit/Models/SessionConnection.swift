import Foundation

public struct SessionConnection: Decodable, Sendable {
    public struct Endpoint: Decodable, Sendable {
        public let session: String?
    }
    public let from: Endpoint
    public let to: Endpoint
}

public struct CodeEnvironment: Decodable, Sendable {
    public let name: String
    public let state: String
}
