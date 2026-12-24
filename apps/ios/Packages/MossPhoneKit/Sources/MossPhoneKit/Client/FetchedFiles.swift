import Foundation

/// What this phone got of the files the library keeps: each under its id there, whose content never changes, so it opens at once the next time, with its
/// environment off too. In the caches, which the system may empty; the oldest go past `most`.
public enum FetchedFiles {
    static let most: Int64 = 512 * 1024 * 1024
    nonisolated(unsafe) static var folder = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("Files", isDirectory: true)

    /// A file's name as one of a folder's: an engine's words never make a path.
    static func safe(_ name: String) -> String {
        let last = name.split(whereSeparator: { $0 == "/" || $0 == "\\" || $0 == ":" || $0 == "\0" }).last.map(String.init) ?? ""
        return last.isEmpty || last.allSatisfy({ $0 == "." }) ? "file" : String(last.suffix(180))
    }
    private static func place(_ id: String) -> URL { folder.appendingPathComponent(safe(id), isDirectory: true) }

    static func at(_ id: String) -> URL? {
        (try? FileManager.default.contentsOfDirectory(at: place(id), includingPropertiesForKeys: nil))?.first
    }
    static func keep(_ data: Data, id: String, name: String) throws -> URL {
        let files = FileManager.default, own = place(id), url = own.appendingPathComponent(safe(name))
        try files.createDirectory(at: own, withIntermediateDirectories: true)
        try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        trim(keeping: own)
        return url
    }
    static func drop(_ id: String) { try? FileManager.default.removeItem(at: place(id)) }
    /// An environment left this phone: nothing of any stays.
    public static func clear() { try? FileManager.default.removeItem(at: folder) }

    private static func trim(keeping: URL) {
        let files = FileManager.default, keys: Set<URLResourceKey> = [.fileSizeKey, .contentModificationDateKey]
        let all = ((try? files.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []).compactMap { own -> (URL, Int64, Date)? in
            guard let f = (try? files.contentsOfDirectory(at: own, includingPropertiesForKeys: Array(keys)))?.first, let v = try? f.resourceValues(forKeys: keys) else { return nil }
            return (own, Int64(v.fileSize ?? 0), v.contentModificationDate ?? .distantPast)
        }
        var held = all.reduce(0) { $0 + $1.1 }
        for (own, size, _) in all.sorted(by: { $0.2 < $1.2 }) where held > most && own.lastPathComponent != keeping.lastPathComponent {
            try? files.removeItem(at: own); held -= size
        }
    }
}
