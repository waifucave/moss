import CryptoKit
import Foundation

/// The files of the bots' characters on this phone, each under its hash: what a character shares with its last version is there already. In the caches: not
/// in a backup, and gone with the app. Nothing is used whose bytes don't have the hash it is kept under.
public enum FigureFiles {
    nonisolated(unsafe) static var folder = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("Characters", isDirectory: true)
    /// Past so much, what wasn't used the longest goes.
    static let most: Int64 = 512 * 1024 * 1024
    private static func place(_ sha256: String) -> URL { folder.appendingPathComponent(sha256) }

    /// The file, when it is here whole. Read through once each time the app runs (`checked`).
    static func at(_ sha256: String) -> URL? {
        guard BotFigure.isHash(sha256) else { return nil }
        let url = place(sha256)
        guard FileManager.default.fileExists(atPath: url.path) else { return nil }
        if checked.has(sha256) { return url }
        guard hash(of: url) == sha256 else { try? FileManager.default.removeItem(at: url); return nil }
        checked.add(sha256)
        return url
    }
    private static let checked = Checked()
    private final class Checked: @unchecked Sendable {
        private let lock = NSLock(); private var known: Set<String> = []
        func has(_ s: String) -> Bool { lock.withLock { known.contains(s) } }
        func add(_ s: String) { lock.withLock { _ = known.insert(s) } }
        func clear() { lock.withLock { known = [] } }
    }
    static func hash(of url: URL) -> String? {
        guard let h = try? FileHandle(forReadingFrom: url) else { return nil }
        defer { try? h.close() }
        var sum = SHA256()
        while let piece = try? h.read(upToCount: 1024 * 1024), !piece.isEmpty { sum.update(data: piece) }
        return sum.finalize().map { String(format: "%02x", $0) }.joined()
    }

    /// One file from the environment, a piece at a time, kept once its bytes have its hash.
    static func fetch(_ file: BotFigure.File, piece: (Int64) async throws -> FigurePiece, came: (Int) -> Void) async throws {
        if at(file.sha256) != nil { came(Int(file.size)); return }
        let files = FileManager.default, part = folder.appendingPathComponent("part-" + UUID().uuidString)
        try files.createDirectory(at: folder, withIntermediateDirectories: true)
        var own = folder, values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? own.setResourceValues(values)
        guard files.createFile(atPath: part.path, contents: nil, attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]) else { throw CocoaError(.fileWriteUnknown) }
        defer { try? files.removeItem(at: part) }
        let h = try FileHandle(forWritingTo: part)
        var sum = SHA256(), next: Int64? = 0, got: Int64 = 0
        do {
            while let from = next {
                try Task.checkCancellation()
                let p = try await piece(from)
                got += Int64(p.bytes.count)
                guard got <= file.size else { throw FigureUnreadable() }
                sum.update(data: p.bytes); try h.write(contentsOf: p.bytes)
                came(p.bytes.count); next = p.next
            }
            try h.close()
        } catch { try? h.close(); throw error }
        guard got == file.size, sum.finalize().map({ String(format: "%02x", $0) }).joined() == file.sha256 else { throw FigureUnreadable() }
        try? files.removeItem(at: place(file.sha256))
        try files.moveItem(at: part, to: place(file.sha256))
        checked.add(file.sha256)
    }

    /// Those of `now` were used now; past `most`, the ones not used the longest go.
    static func keep(_ now: Set<String>) {
        let files = FileManager.default, keys: Set<URLResourceKey> = [.fileSizeKey, .contentModificationDateKey]
        for sha in now { try? files.setAttributes([.modificationDate: Date()], ofItemAtPath: place(sha).path) }
        let all = ((try? files.contentsOfDirectory(at: folder, includingPropertiesForKeys: Array(keys))) ?? []).map { u -> (URL, Int64, Date) in
            let v = try? u.resourceValues(forKeys: keys)
            return (u, Int64(v?.fileSize ?? 0), v?.contentModificationDate ?? .distantPast)
        }
        var held = all.reduce(0) { $0 + $1.1 }
        for (u, size, _) in all.sorted(by: { $0.2 < $1.2 }) where held > most && !now.contains(u.lastPathComponent) { try? files.removeItem(at: u); held -= size }
    }
    /// An environment left this phone: nothing of any stays.
    public static func clear() { checked.clear(); try? FileManager.default.removeItem(at: folder) }
}
