import Foundation

/// The one folder of files on this phone that the person's bots and agents may use: MOSS, as the Files app shows it under On My iPhone.
/// It is the app's own documents folder, all of which the person sees there, so nothing of the app's own is ever kept in it: caches,
/// keys and what is still arriving have places of their own. Only the MOSS app has one (two apps can't share a folder).
public enum MossFolder {
    public static let root = URL.documentsDirectory
    /// Files still arriving, until each is whole.
    public static let arriving = URL.applicationSupportDirectory.appending(path: "Arriving", directoryHint: .isDirectory)
    /// The system's own at the top of a documents folder: a file another app handed over, and what the person deleted in Files.
    public static let systems = ["Inbox", ".Trash"]

    /// What the folder holds, for Settings: the files in it, however deep, and their bytes.
    public struct Holds: Equatable, Sendable {
        public var files = 0
        public var bytes: Int64 = 0
        public init(files: Int = 0, bytes: Int64 = 0) { self.files = files; self.bytes = bytes }
        public var words: String {
            if files == 0 { return phoneText("Empty") }
            let size = bytes.formatted(.byteCount(style: .file).locale(PhoneWords.current.locale))
            return files == 1 ? phoneText("1 file, {0}", size) : phoneText("{0} files, {1}", files, size)
        }
    }

    /// Read off the main thread; the system's own folders are left out.
    public static func holds(_ root: URL = root) async -> Holds {
        await Task.detached(priority: .utility) {
            var out = Holds()
            let keys: Set<URLResourceKey> = [.isRegularFileKey, .fileSizeKey]
            let top = (try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: Array(keys))) ?? []
            for first in top where !systems.contains(first.lastPathComponent) {
                let below = FileManager.default.enumerator(at: first, includingPropertiesForKeys: Array(keys))
                for url in [first] + (below?.compactMap { $0 as? URL } ?? []) {
                    guard let v = try? url.resourceValues(forKeys: keys), v.isRegularFile == true else { continue }
                    out.files += 1
                    out.bytes += Int64(v.fileSize ?? 0)
                }
            }
            return out
        }.value
    }

    /// The Files app, at this folder.
    static var inFiles: URL? {
        var c = URLComponents(url: root, resolvingAgainstBaseURL: false)
        c?.scheme = "shareddocuments"
        return c?.url
    }
}
