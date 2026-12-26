import Foundation

/// A short piece of mono, signed little-endian 16-bit audio. It lives only in the open conversation.
public struct VoiceAudio: Decodable, Sendable {
    public var pcm: Data?
    public var cut: Bool?
    public var ended: Bool?
    public init(pcm: Data? = nil, cut: Bool? = nil, ended: Bool? = nil) {
        self.pcm = pcm; self.cut = cut; self.ended = ended
    }
    public static let rate = 24_000
    public static func accepts(_ bytes: Data) -> Bool { !bytes.isEmpty && bytes.count <= 24_000 && bytes.count.isMultiple(of: 2) }
}

public protocol VoiceTalkClient: Sendable {
    func voiceReady() async throws -> Bool
    func startVoice(_ session: String) async throws -> String
    func writeVoice(_ id: String, pcm: Data) async throws
    func readVoice(_ id: String) async throws -> VoiceAudio
    func endVoice(_ id: String) async
}
public extension VoiceTalkClient {
    func voiceReady() async throws -> Bool { false }
    func startVoice(_ session: String) async throws -> String { throw SessionPanelUnavailable() }
    func writeVoice(_ id: String, pcm: Data) async throws { throw SessionPanelUnavailable() }
    func readVoice(_ id: String) async throws -> VoiceAudio { throw SessionPanelUnavailable() }
    func endVoice(_ id: String) async {}
}
