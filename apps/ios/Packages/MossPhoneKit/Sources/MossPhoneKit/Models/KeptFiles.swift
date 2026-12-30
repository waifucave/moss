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
    /// The files on their way to this phone, whoever asked for them.
    @ObservationIgnored private let fetches: Fetches
    var coming: [String: Fetches.Coming] { fetches.coming }
    /// The library's ids of those this phone has.
    public var here: Set<String> { fetches.here }
    @ObservationIgnored var metered: () async -> Bool = FetchedFiles.metered
    /// Between two looks at a link that is gone, and before a piece that failed is asked for again.
    @ObservationIgnored var pause: Duration = .seconds(1)
    /// The small pictures of those the person sent, by their id, as far as they were on screen; and those that have none now.
    public private(set) var small: [String: UIImage] = [:]
    private(set) var without: Set<String> = []
    /// Why the last press didn't get it, by the same key.
    public private(set) var refused: [String: String] = [:]
    init(client: any EngineClient, fetches: Fetches = .shared) { self.client = client; self.fetches = fetches }

    /// An older MOSS keeps none and says nothing: every file is then opened as ever.
    func ask(_ ids: [String]) async {
        // (The system may have emptied the caches.)
        for id in ids { let has = FetchedFiles.at(id) != nil; if has != here.contains(id) { if has { fetches.here.insert(id) } else { fetches.here.remove(id) } } }
        // A library page or a joined row of pictures can be longer than one call.
        for start in stride(from: 0, to: ids.count, by: Self.asked) {
            let batch = Array(ids[start...].prefix(Self.asked))
            guard !Task.isCancelled, let said = try? await client.keptFiles(batch) else { return }
            for f in said where states[f.id] != f { states[f.id] = f }
            // A thumbnail can be on disk from a previous visit even before this conversation has looked at it.
            for f in said where f.state == .deleted { FetchedFiles.drop(f.id); fetches.here.remove(f.id); small[f.id] = nil }
        }
    }

    /// Whether a picture the person sent stands here as one: its small picture, or the place it takes until that comes.
    func pictured(_ file: ChatReplyFile) -> Bool {
        guard file.picture, let id = file.file, let shown = file.shown, shown.width > 0, shown.height > 0 else { return false }
        return small[id] != nil || (!without.contains(id) && word(file) == nil)
    }
    /// It is on screen: its small picture is brought, once, and stays on this phone. While the link is gone it is waited for; one there is none
    /// of now keeps the sign of a file.
    func look(_ file: ChatReplyFile) async {
        // (A film that came without its still: made late, or lying on another environment. An older engine has none, and it stays a card.)
        guard let id = file.file, states[id]?.state != .deleted, small[id] == nil, ZoomedFile.kind(file) == .film ? file.preview == nil : file.picture && (file.shown != nil || file.preview == nil) else { return }
        if let had = FetchedFiles.small(id).flatMap(UIImage.init(data:)) { small[id] = had; return }
        while !Task.isCancelled {
            do {
                guard let bytes = try await client.libraryPreview("k." + id), let image = UIImage(data: bytes) else { without.insert(id); return }
                guard states[id]?.state != .deleted else { return }
                FetchedFiles.keep(small: bytes, of: id)
                small[id] = image; without.remove(id)
                return
            } catch {
                if Task.isCancelled { return }
                if await client.connectionState() == .connected { without.insert(id); return }
                while !Task.isCancelled, await client.connectionState() != .connected { try? await Task.sleep(for: pause) }
            }
        }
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

    /// What a file is told by: its id in the library, so it is one wherever it stands; else its place in its message.
    static func key(_ file: ChatReplyFile, _ message: ChatMessage) -> String { file.file ?? "\(file.of ?? message.id)/\(file.n)" }
    func isGetting(_ file: ChatReplyFile, in message: ChatMessage) -> Bool { coming[Self.key(file, message)] != nil }

    /// Gets a file onto this phone's disk, a piece at a time, and says where it is. It goes on from what came before, waits while the link is gone, and ends
    /// when the person stops it. nil: it isn't here; `refused` says why, unless it was stopped. `kept`: the library keeps it, and `key` is its id there.
    func fetch(_ key: String, kept: Bool, name: String, at: FileAt) async -> URL? {
        if kept, states[key]?.state != .deleted, let here = FetchedFiles.at(key) { FetchedFiles.touch(here); fetches.here.insert(key); return here }
        refused[key] = nil
        switch await fetches.fetch(key, kept: kept, name: name, at: at, by: ObjectIdentifier(self), .init(client: client, metered: metered, pause: pause)) {
        case .here(let url): return url
        case .refused(let words): refused[key] = words
        case .gone, .stopped: break
        }
        // Its card says it, when the library knows: its environment went off, or the person deleted it.
        if kept { await ask([key]) }
        return nil
    }
    func stop(_ key: String) { fetches.stop(key) }
    /// The very large one the person is asked about here.
    var asks: Fetches.Large? { fetches.asks.first { $0.by == ObjectIdentifier(self) } }
    func decide(_ yes: Bool) { if let key = asks?.id { fetches.decide(key, yes) } }

    /// "61 of 96 MB": the unit once, where both have the same. (Japanese writes it "61 / 96 MB": its sentence for "{0} of {1}" counts pieces.)
    static func words(_ got: Int64, of all: Int64) -> String {
        let a = words(got), b = words(all), unit = b.split(separator: " ").last.map { " " + $0 } ?? ""
        return (!unit.isEmpty && a.hasSuffix(unit) ? String(a.dropLast(unit.count)) : a) + (PhoneWords.current.language == "ja" ? " / " : " of ") + b
    }
    static func words(_ size: Int64) -> String { ByteCountFormatter.string(fromByteCount: size, countStyle: .file) }

    /// Why it can't be opened now, as its card says it; nil: it can.
    func word(_ file: ChatReplyFile) -> String? {
        guard let kept = file.file.flatMap({ states[$0] }) else { return nil }
        switch kept.state {
        case .deleted: return phoneText("Deleted from the library")
        case .away: return here.contains(kept.id) ? nil : kept.on.map { phoneText("On {0}, which is off", $0) } ?? phoneText("On an environment that is off")
        case .ready: return nil
        // (A reply's is opened from its place, as ever; what the person attached has only the library's copy.)
        case .none: return file.state == "attached" ? phoneText("This file wasn't kept") : nil
        }
    }

    func size(_ file: ChatReplyFile) -> Int64? { file.size ?? file.file.flatMap { states[$0]?.size } }
    /// No press gets it: not to be had now, or one that isn't in the library and is too large or was sent before it kept any.
    func shut(_ file: ChatReplyFile) -> Bool { word(file) != nil || (file.file == nil && (file.state == "too_large" || file.state == "attached")) }
    /// The line under its name: how it stands, else where it is and how large.
    func line(_ file: ChatReplyFile, in message: ChatMessage) -> String? {
        if file.state == "too_large", file.file == nil { return phoneText("Too large for this device") }
        if let word = word(file) { return word }
        return line(Self.key(file, message), kept: file.file != nil, size: size(file))
    }
    func line(_ key: String, kept: Bool, size: Int64?) -> String? {
        if let c = coming[key] {
            let waits = c.waits ? phoneText("Waiting for {0}", states[key]?.on ?? phoneText("your environment")) : nil
            guard let all = c.size, all > 2_000_000 else { return waits ?? phoneText("Getting it") }
            return [waits, Self.words(c.got, of: all)].compactMap { $0 }.joined(separator: " · ")
        }
        if let words = refused[key] { return phoneText(words) }
        let on = !kept ? nil : here.contains(key) ? phoneText("On this phone") : states[key]?.on.map { phoneText("On {0}", $0) }
        let parts = [on, size.map(Self.words)].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
}

extension EnvironmentValues {
    /// What the library says of the files in the conversation shown.
    @Entry var keptFiles: KeptFiles? = nil
}
