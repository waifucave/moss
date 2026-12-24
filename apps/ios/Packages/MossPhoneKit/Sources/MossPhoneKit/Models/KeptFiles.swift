import Foundation
import Observation
import SwiftUI

/// Whether a file of a conversation can be opened now (`library.files`).
public struct KeptFile: Hashable, Sendable {
    /// `away`: only on `on`, which is off. `deleted`: from the library, by the person. `none`: not kept, so it is opened as ever.
    public enum State: String, Sendable { case ready, away, deleted, none }
    public var id: String
    public var state: State
    public var on: String?
    public init(id: String, state: State, on: String? = nil) { self.id = id; self.state = state; self.on = on }
}

/// What the library says of the files in one conversation, asked when they are shown.
@MainActor @Observable
public final class KeptFiles {
    /// One call asks about so many.
    static let asked = 40
    @ObservationIgnored private let client: any EngineClient
    /// How long until one whose environment is off is asked after again.
    @ObservationIgnored var again: Duration = .seconds(20)
    public private(set) var states: [String: KeptFile] = [:]
    /// The entries whose bytes are on their way: the message's id and the entry's place.
    public private(set) var getting: Set<String> = []
    init(client: any EngineClient) { self.client = client }

    /// An older MOSS keeps none and says nothing: every file is then opened as ever.
    func ask(_ ids: [String]) async {
        guard !ids.isEmpty, let said = try? await client.keptFiles(Array(ids.prefix(Self.asked))) else { return }
        for f in said where states[f.id] != f { states[f.id] = f }
    }
    /// Asks, and while one of them lies only on an environment that is off, again, so its card changes when that is back.
    func follow(_ ids: [String]) async {
        await ask(ids)
        while !Task.isCancelled {
            let away = ids.filter { states[$0]?.state == .away }
            guard !away.isEmpty, (try? await Task.sleep(for: again)) != nil else { return }
            await ask(away)
        }
    }

    static func key(_ file: ChatReplyFile, _ message: ChatMessage) -> String { "\(message.id)/\(file.n)" }
    func gets(_ file: ChatReplyFile, in message: ChatMessage, _ on: Bool) {
        if on { getting.insert(Self.key(file, message)) } else { getting.remove(Self.key(file, message)) }
    }
    func isGetting(_ file: ChatReplyFile, in message: ChatMessage) -> Bool { getting.contains(Self.key(file, message)) }

    /// Why it can't be opened now, as its card says it; nil: it can.
    func word(_ file: ChatReplyFile) -> String? {
        guard let kept = file.file.flatMap({ states[$0] }) else { return nil }
        switch kept.state {
        case .deleted: return "Deleted from the library"
        case .away: return kept.on.map { "On \($0), which is off" } ?? "On an environment that is off"
        case .ready, .none: return nil
        }
    }
}

extension EnvironmentValues {
    /// What the library says of the files in the conversation shown.
    @Entry var keptFiles: KeptFiles? = nil
}
