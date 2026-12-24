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

/// One piece of a file that is fetched. `next`: where the next one begins, none after the last.
public struct FilePiece: Hashable, Sendable {
    public var size: Int64
    public var bytes: Data
    public var next: Int64?
    public init(size: Int64, bytes: Data, next: Int64?) { self.size = size; self.bytes = bytes; self.next = next }
}
/// What names a file to the environment that hands it out: a reply's entry, one the person attached to their message, or one of the library's list.
public enum FileAt: Hashable, Sendable {
    case reply(session: String, seq: Int64, n: Int), attached(session: String, seq: Int64, file: String), library(id: String)
}

/// What the library says of the files in one conversation, or in its list, asked when they are shown; and what this phone gets of them.
@MainActor @Observable
public final class KeptFiles {
    /// One call asks about so many.
    static let asked = 40
    @ObservationIgnored private let client: any EngineClient
    /// How long until one whose environment is off is asked after again.
    @ObservationIgnored var again: Duration = .seconds(20)
    public private(set) var states: [String: KeptFile] = [:]
    /// How far a file is that is on its way. `waits`: the link is gone; it goes on when that is back.
    public struct Coming: Hashable, Sendable { public var got: Int64 = 0, size: Int64? = nil, waits = false }
    /// The files on their way, by what they stand for: a message's id and the entry's place, or a library id.
    public private(set) var coming: [String: Coming] = [:]
    public var getting: Set<String> { Set(coming.keys) }
    @ObservationIgnored private var jobs: [String: Task<URL?, Never>] = [:]
    /// A very large one on mobile data: asked once before it comes.
    public struct Large: Identifiable { public let id: String, name: String, size: Int64 }
    public private(set) var asks: Large?
    @ObservationIgnored private var answer: CheckedContinuation<Bool, Never>?
    static let large: Int64 = 100 * 1024 * 1024
    @ObservationIgnored var metered: () async -> Bool = FetchedFiles.metered
    /// Between two looks at a link that is gone, and before a piece that failed is asked for again.
    @ObservationIgnored var pause: Duration = .seconds(1)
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
    func isGetting(_ file: ChatReplyFile, in message: ChatMessage) -> Bool { coming[Self.key(file, message)] != nil }

    /// Gets a file onto this phone's disk, a piece at a time, and says where it is. It goes on from what came before, waits while the link is gone, and ends
    /// when the person stops it. nil: it isn't here; `refused` says why, unless it was stopped. `id`: the library's, for one it keeps.
    func fetch(_ key: String, id: String?, name: String, at: FileAt) async -> URL? {
        if let id, states[id]?.state != .deleted, let here = FetchedFiles.at(id) { FetchedFiles.touch(here); return here }
        guard jobs[key] == nil else { return nil }
        refused[key] = nil
        let place = id ?? "one-" + key
        // (One the library doesn't keep may have changed since: it is got anew each time.)
        if id == nil { FetchedFiles.drop(place) }
        coming[key] = Coming(got: FetchedFiles.begun(place))
        let job = Task { await get(key, id: id, place: place, name: name, at: at) }
        jobs[key] = job
        let url = await job.value
        jobs[key] = nil; coming[key] = nil
        if url != nil, let id { here.insert(id) }
        return url
    }
    func stop(_ key: String) {
        jobs[key]?.cancel()
        if asks?.id == key { decide(false) }
    }
    func decide(_ yes: Bool) { asks = nil; answer?.resume(returning: yes); answer = nil }

    private func get(_ key: String, id: String?, place: String, name: String, at: FileAt) async -> URL? {
        var got = FetchedFiles.begun(place), size: Int64?, tries = 0
        while !Task.isCancelled {
            do {
                let piece = try await client.filePiece(at, offset: got)
                if Task.isCancelled { return nil }
                tries = 0
                // What came before was of another content, or of another size.
                if got > piece.size || (size != nil && size != piece.size) { FetchedFiles.restart(place); got = 0; size = nil; continue }
                if size == nil {
                    let left = piece.size - got
                    if FetchedFiles.room() < left + FetchedFiles.leaves {
                        refused[key] = "No room on this phone. It takes \(Self.words(left)) more."
                        return nil
                    }
                    if left > Self.large, await metered(), !(await allows(key, name, left)) { return nil }
                    size = piece.size
                }
                try FetchedFiles.add(piece.bytes, to: place, at: got)
                got += Int64(piece.bytes.count)
                coming[key] = Coming(got: got, size: piece.size)
                if piece.next == nil { return try FetchedFiles.whole(place, name: name) }
            } catch let why as EnvironmentRefused {
                refused[key] = why.words
                // Its card says it, when the library knows: its environment went off, or the person deleted it.
                if let id { await ask([id]) }
                return nil
            } catch {
                if Task.isCancelled { return nil }
                if await client.connectionState() == .connected {
                    if let id { await ask([id]); if gone(id) { return nil } }
                    tries += 1
                    if tries >= 3 { refused[key] = "Couldn't get it. Press to go on."; return nil }
                    try? await Task.sleep(for: pause)
                } else {
                    coming[key]?.waits = true
                    while !Task.isCancelled, await client.connectionState() != .connected { try? await Task.sleep(for: pause) }
                    coming[key]?.waits = false
                }
            }
        }
        return nil
    }
    private func gone(_ id: String) -> Bool { states[id]?.state == .deleted || states[id]?.state == .away }
    private func allows(_ key: String, _ name: String, _ size: Int64) async -> Bool {
        decide(false)
        return await withCheckedContinuation { answer = $0; asks = Large(id: key, name: name, size: size) }
    }
    static func words(_ size: Int64) -> String { ByteCountFormatter.string(fromByteCount: size, countStyle: .file) }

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

    func size(_ file: ChatReplyFile) -> Int64? { file.size ?? file.file.flatMap { states[$0]?.size } }
    /// No press gets it: not to be had now, or one that isn't in the library and is too large or was sent before it kept any.
    func shut(_ file: ChatReplyFile) -> Bool { word(file) != nil || (file.file == nil && (file.state == "too_large" || file.state == "attached")) }
    /// The line under its name: how it stands, else where it is and how large.
    func line(_ file: ChatReplyFile, in message: ChatMessage) -> String? {
        if file.state == "too_large", file.file == nil { return "Too large to fetch" }
        if let word = word(file) { return word }
        return line(Self.key(file, message), id: file.file, size: size(file))
    }
    func line(_ key: String, id: String?, size: Int64?) -> String? {
        if let c = coming[key] {
            guard let all = c.size, all > 2_000_000 else { return c.waits ? "Waiting for the link" : "Getting it" }
            return (c.waits ? "Waiting for the link · " : "") + "\(Self.words(c.got)) of \(Self.words(all))"
        }
        if let words = refused[key] { return words }
        let on = id.flatMap { here.contains($0) ? "On this phone" : states[$0]?.on.map { "On \($0)" } }
        let parts = [on, size.map(Self.words)].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
}

extension EnvironmentValues {
    /// What the library says of the files in the conversation shown.
    @Entry var keptFiles: KeptFiles? = nil
}
