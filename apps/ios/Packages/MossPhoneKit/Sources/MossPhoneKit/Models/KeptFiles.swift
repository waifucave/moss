import Foundation
import Observation
import SwiftUI

/// Whether a file of a conversation can be opened now (`library.files`).
public struct KeptFile: Hashable, Sendable {
    /// `away`: only on `on`, which is off. `deleted`: from the library, by the person. `none`: not kept, so it is opened as ever.
    public enum State: String, Sendable { case ready, away, deleted, none }
    public var id: String
    public var state: State
    /// Where it lies; an older MOSS says it only of one that is away.
    public var on: String?
    public var size: Int64?
    public init(id: String, state: State, on: String? = nil, size: Int64? = nil) { self.id = id; self.state = state; self.on = on; self.size = size }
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
    /// Why the last press didn't get it, by the same key.
    public private(set) var refused: [String: String] = [:]
    /// The library's ids of those this phone has.
    public private(set) var here: Set<String> = []
    init(client: any EngineClient) { self.client = client }

    /// An older MOSS keeps none and says nothing: every file is then opened as ever.
    func ask(_ ids: [String]) async {
        for id in ids where !here.contains(id) && FetchedFiles.at(id) != nil { here.insert(id) }
        guard !ids.isEmpty, let said = try? await client.keptFiles(Array(ids.prefix(Self.asked))) else { return }
        for f in said where states[f.id] != f { states[f.id] = f }
        // Deleted for every device of the person's.
        for f in said where f.state == .deleted && here.contains(f.id) { FetchedFiles.drop(f.id); here.remove(f.id) }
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
        if on { getting.insert(Self.key(file, message)); refused[Self.key(file, message)] = nil } else { getting.remove(Self.key(file, message)) }
    }
    func refuse(_ file: ChatReplyFile, in message: ChatMessage, _ words: String) { refused[Self.key(file, message)] = words }
    /// This phone's own copy.
    func copy(_ file: ChatReplyFile) -> URL? { file.file.flatMap { states[$0]?.state == .deleted ? nil : FetchedFiles.at($0) } }
    func keep(_ data: Data, _ file: ChatReplyFile) throws -> URL? {
        guard let id = file.file else { return nil }
        let url = try FetchedFiles.keep(data, id: id, name: file.name)
        here.insert(id)
        return url
    }
    func isGetting(_ file: ChatReplyFile, in message: ChatMessage) -> Bool { getting.contains(Self.key(file, message)) }

    /// Why it can't be opened now, as its card says it; nil: it can.
    func word(_ file: ChatReplyFile) -> String? {
        guard let kept = file.file.flatMap({ states[$0] }) else { return nil }
        switch kept.state {
        case .deleted: return "Deleted from the library"
        case .away: return here.contains(kept.id) ? nil : kept.on.map { "On \($0), which is off" } ?? "On an environment that is off"
        case .ready: return nil
        // (A reply's is opened from its place, as ever; what the person attached has only the library's copy.)
        case .none: return file.state == "attached" ? "This file wasn't kept" : nil
        }
    }

    /// The most a phone gets of one file, as the engine has it.
    static let most: Int64 = 64 * 1024 * 1024
    func size(_ file: ChatReplyFile) -> Int64? { file.size ?? file.file.flatMap { states[$0]?.size } }
    /// No press gets it: too large, not to be had now, or one sent before the library kept any.
    func shut(_ file: ChatReplyFile) -> Bool {
        file.state == "too_large" || word(file) != nil || (file.state == "attached" && file.file == nil) || (size(file) ?? 0) > Self.most
    }
    /// The line under its name: how it stands, else where it is and how large.
    func line(_ file: ChatReplyFile, in message: ChatMessage) -> String? {
        if file.state == "too_large" || (size(file) ?? 0) > Self.most { return "Too large to fetch" }
        if let word = word(file) { return word }
        if isGetting(file, in: message) { return "Getting it" }
        if let words = refused[Self.key(file, message)] { return words }
        let on = file.file.flatMap { here.contains($0) ? "On this phone" : states[$0]?.on.map { "On \($0)" } }
        let parts = [on, size(file).map { ByteCountFormatter.string(fromByteCount: $0, countStyle: .file) }].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
}

extension EnvironmentValues {
    /// What the library says of the files in the conversation shown.
    @Entry var keptFiles: KeptFiles? = nil
}
