import Foundation
import Observation

/// The files on their way to this phone: each is fetched once at a time, whoever asks. A second press, in another message, in the library's page or after the
/// conversation was left and opened again, joins the one under way.
@MainActor @Observable
final class Fetches {
    static let shared = Fetches()
    /// How far a file is. `waits`: the link is gone; it goes on when that is back.
    struct Coming: Hashable, Sendable { var got: Int64 = 0, size: Int64? = nil, waits = false }
    enum Got: Sendable {
        case here(URL)
        /// Why it isn't here, for the person.
        case refused(String)
        /// The library says it: it was deleted, or its environment went off.
        case gone
        case stopped
    }
    /// A very large one on mobile data: asked once before it comes, where it was pressed last.
    struct Large: Identifiable { let id: String, name: String, size: Int64; fileprivate(set) var by: ObjectIdentifier }
    /// How one is fetched, by who asks first.
    struct Way { var client: any EngineClient, metered: () async -> Bool, pause: Duration }

    private(set) var coming: [String: Coming] = [:]
    /// The library's ids of those this phone has.
    var here: Set<String> = []
    private(set) var asks: [Large] = []
    @ObservationIgnored private var jobs: [String: Task<Got, Never>] = [:]
    @ObservationIgnored private var answers: [String: CheckedContinuation<Bool, Never>] = [:]
    @ObservationIgnored private var pressed: [String: ObjectIdentifier] = [:]
    static let large: Int64 = 100 * 1024 * 1024
    /// Whether a moving picture nobody pressed comes by itself. On mobile data only a small one of a known size does: else its first
    /// frame stands until it is pressed.
    static func byItself(_ size: Int64?, metered: Bool) -> Bool { metered ? (size ?? .max) <= 3 * 1024 * 1024 : (size ?? 0) <= large }

    /// `key`: what the file is told by: its id in the library, `kept`, for one it keeps.
    func fetch(_ key: String, kept: Bool, name: String, at: FileAt, by: ObjectIdentifier, _ way: Way) async -> Got {
        pressed[key] = by
        if let i = asks.firstIndex(where: { $0.id == key }) { asks[i].by = by }
        while let job = jobs[key] {
            // (One that was just stopped ends first; then it begins again, from what is there.)
            if job.isCancelled { _ = await job.value } else { return await job.value }
        }
        // One the library doesn't keep may have changed since: it is got anew each time, in a place of its own, beside what is open.
        let place = kept ? key : "one-" + UUID().uuidString
        coming[key] = Coming(got: FetchedFiles.begun(place))
        let job = Task {
            let got = await get(key, kept: kept, place: place, name: name, at: at, way)
            if case .here = got { if kept { here.insert(key) } } else if !kept { FetchedFiles.drop(place) }
            jobs[key] = nil; coming[key] = nil; pressed[key] = nil
            return got
        }
        jobs[key] = job
        return await job.value
    }
    #if DEBUG
    /// For pictures: files on their way that stand still, and those this phone has.
    func pose(_ coming: [String: Coming], here: Set<String>) { self.coming = coming; self.here = here }
    #endif
    func stop(_ key: String) { jobs[key]?.cancel(); decide(key, false) }
    func stopAll() { for key in jobs.keys { stop(key) }; here = [] }
    func decide(_ key: String, _ yes: Bool) {
        asks.removeAll { $0.id == key }
        answers.removeValue(forKey: key)?.resume(returning: yes)
    }

    private func get(_ key: String, kept: Bool, place: String, name: String, at: FileAt, _ way: Way) async -> Got {
        let client = way.client
        var got = FetchedFiles.begun(place), size: Int64?, tries = 0, asked = false
        while !Task.isCancelled {
            do {
                let piece = try await client.filePiece(at, offset: got)
                if Task.isCancelled { return .stopped }
                // What came before was of another content, or of another size.
                if got > piece.size || (size != nil && size != piece.size) { FetchedFiles.restart(place); got = 0; size = nil; continue }
                if size == nil {
                    let left = piece.size - got
                    if FetchedFiles.room() < left + FetchedFiles.leaves { return .refused(phoneText("No room on this phone. It takes {0} more.", KeptFiles.words(left))) }
                    if left > Self.large, !asked, await way.metered() { asked = true; if !(await allows(key, name, left)) { return .stopped } }
                    if Task.isCancelled { return .stopped }
                    size = piece.size
                }
                try FetchedFiles.add(piece.bytes, to: place, at: got)
                got += Int64(piece.bytes.count)
                coming[key] = Coming(got: got, size: piece.size)
                if piece.next == nil { return .here(try FetchedFiles.whole(place, name: name, size: piece.size)) }
                tries = 0
            } catch let why as EnvironmentRefused { return .refused(why.words) } catch {
                if Task.isCancelled { return .stopped }
                // (It goes on from what is there, whatever became of it.)
                got = FetchedFiles.begun(place)
                if await client.connectionState() == .connected {
                    if kept, let state = (try? await client.keptFiles([key]))?.first?.state, state == .deleted || state == .away { return .gone }
                    tries += 1
                    if tries >= 3 { return .refused("Couldn't get it. Press to go on.") }
                    try? await Task.sleep(for: way.pause)
                } else {
                    coming[key]?.waits = true
                    while !Task.isCancelled, await client.connectionState() != .connected { try? await Task.sleep(for: way.pause) }
                    coming[key]?.waits = false
                }
            }
        }
        return .stopped
    }
    private func allows(_ key: String, _ name: String, _ size: Int64) async -> Bool {
        if Task.isCancelled { return false }
        return await withCheckedContinuation { answers[key] = $0; asks.append(Large(id: key, name: name, size: size, by: pressed[key] ?? ObjectIdentifier(self))) }
    }
}
