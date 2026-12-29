import Foundation
import Network

/// What this phone got of the files the library keeps: each under its id there, whose content never changes, so it opens at once the next time, with its
/// environment off too. In the caches, which the system may empty when it runs out of room. What came of a file that isn't whole yet stays beside, to go on from.
public enum FetchedFiles {
    /// Past so much the ones that weren't opened the longest go, but none that was opened within the last day.
    static let most: Int64 = 2 * 1024 * 1024 * 1024
    static let fresh: TimeInterval = 24 * 3600
    /// What stays free on the phone.
    static let leaves: Int64 = 200 * 1024 * 1024
    nonisolated(unsafe) static var folder = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("Files", isDirectory: true)
    /// Tests: what is free.
    nonisolated(unsafe) static var room: () -> Int64 = {
        let v = try? FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
        return v?.volumeAvailableCapacityForImportantUsage ?? .max
    }

    /// A file's name as one of a folder's: an engine's words never make a path.
    static func safe(_ name: String) -> String {
        let last = name.split(whereSeparator: { $0 == "/" || $0 == "\\" || $0 == ":" || $0 == "\0" }).last.map(String.init) ?? ""
        if last.isEmpty || last.allSatisfy({ $0 == "." }) { return "file" }
        // The phone's file system (APFS) takes 255 UTF-16 units of a name, whatever they weigh in bytes: a Japanese letter is one, most
        // emoji are two. The end of a longer one's stem goes, never the ending.
        let kind = (last as NSString).pathExtension
        let ending = kind.isEmpty || kind.utf16.count > 20 ? "" : "." + kind
        var stem = String(last.dropLast(ending.count))
        // Counted as the disk gets it, taken apart: が is two units, 한 three, é two.
        func taken(_ s: String) -> Int { s.decomposedStringWithCanonicalMapping.utf16.count }
        var units = taken(stem)
        while !stem.isEmpty, units + taken(ending) > 255 { units -= taken(String(stem.removeLast())) }
        // (One letter with hundreds of marks on it goes whole, and may leave nothing, or dots alone.)
        let cut = stem + ending
        return cut.allSatisfy({ $0 == "." }) ? "file" : cut
    }
    private static func place(_ id: String) -> URL { folder.appendingPathComponent(safe(id), isDirectory: true) }
    private static let part = "part"

    static func at(_ id: String) -> URL? {
        (try? FileManager.default.contentsOfDirectory(at: place(id).appendingPathComponent("whole"), includingPropertiesForKeys: nil))?.first
    }
    /// The small picture of one the person sent, beside the file itself: it goes with it.
    static func small(_ id: String) -> Data? { try? Data(contentsOf: place(id).appendingPathComponent("small")) }
    static func keep(small bytes: Data, of id: String) {
        try? FileManager.default.createDirectory(at: place(id), withIntermediateDirectories: true)
        try? bytes.write(to: place(id).appendingPathComponent("small"), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
    /// It was opened now.
    static func touch(_ url: URL) { try? FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: url.path) }
    /// How much of it came before.
    static func begun(_ id: String) -> Int64 { ((try? FileManager.default.attributesOfItem(atPath: place(id).appendingPathComponent(part).path))?[.size] as? NSNumber)?.int64Value ?? 0 }
    static func restart(_ id: String) { try? FileManager.default.removeItem(at: place(id).appendingPathComponent(part)) }
    static func add(_ bytes: Data, to id: String, at offset: Int64) throws {
        let own = place(id), url = own.appendingPathComponent(part), files = FileManager.default
        if offset == 0, !files.fileExists(atPath: url.path) {
            try files.createDirectory(at: own, withIntermediateDirectories: true)
            guard files.createFile(atPath: url.path, contents: nil, attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]) else { throw CocoaError(.fileWriteUnknown) }
        }
        let h = try FileHandle(forWritingTo: url)
        defer { try? h.close() }
        // A piece goes right after what is there: never past its end, which would leave a hole.
        guard try h.seekToEnd() >= UInt64(offset) else { throw CocoaError(.fileWriteUnknown) }
        try h.truncate(atOffset: UInt64(offset))
        try h.write(contentsOf: bytes)
    }
    /// It is whole: only with every byte of its `size`.
    static func whole(_ id: String, name: String, size: Int64) throws -> URL {
        guard begun(id) == size else { restart(id); throw CocoaError(.fileReadCorruptFile) }
        let files = FileManager.default, own = place(id), home = own.appendingPathComponent("whole", isDirectory: true), url = home.appendingPathComponent(safe(name))
        try? files.removeItem(at: home)
        try files.createDirectory(at: home, withIntermediateDirectories: true)
        try files.moveItem(at: own.appendingPathComponent(part), to: url)
        touch(url)
        trim()
        return url
    }
    static func drop(_ id: String) { try? FileManager.default.removeItem(at: place(id)) }
    /// An environment left this phone: nothing of any stays, and nothing goes on coming.
    public static func clear() {
        let gone = folder
        try? FileManager.default.removeItem(at: gone)
        Task { @MainActor in Fetches.shared.stopAll(); try? FileManager.default.removeItem(at: gone) }
    }

    static func trim(now: Date = Date()) {
        let files = FileManager.default, keys: Set<URLResourceKey> = [.fileSizeKey, .contentModificationDateKey]
        let all = ((try? files.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []).map { own -> (URL, Int64, Date) in
            var size: Int64 = 0, date = Date.distantPast
            for case let f as URL in files.enumerator(at: own, includingPropertiesForKeys: Array(keys)) ?? .init() {
                guard let v = try? f.resourceValues(forKeys: keys), let n = v.fileSize else { continue }
                size += Int64(n); date = max(date, v.contentModificationDate ?? .distantPast)
            }
            return (own, size, date)
        }
        var held = all.reduce(0) { $0 + $1.1 }
        for (own, size, date) in all.sorted(by: { $0.2 < $1.2 }) where held > most && now.timeIntervalSince(date) > fresh {
            try? files.removeItem(at: own); held -= size
        }
    }

    /// Whether what comes now is paid for by its size (mobile data, or a hotspot).
    static func metered() async -> Bool {
        let monitor = NWPathMonitor()
        defer { monitor.cancel() }
        return await withCheckedContinuation { k in
            let once = OSAllocatedOnce()
            monitor.pathUpdateHandler = { path in if once.first() { k.resume(returning: path.isExpensive) } }
            monitor.start(queue: .global())
        }
    }
    private final class OSAllocatedOnce: @unchecked Sendable {
        private let lock = NSLock(); private var done = false
        func first() -> Bool { lock.withLock { if done { return false }; done = true; return true } }
    }
}
