import Foundation
import Observation

/// How a file stood on its environment when it was read.
public struct FileStamp: Equatable, Sendable {
    public let size: Int, modified: Int64
    public init(size: Int, modified: Int64) { self.size = size; self.modified = modified }
}

/// What the environment says to a save.
public enum FileSaved: Equatable, Sendable {
    case saved(FileStamp)
    /// The file isn't the one that was opened any more, and nothing was written.
    case changed
    /// It isn't there any more, and nothing was written.
    case gone
    /// No answer came: a card may still wait for the person.
    case unanswered
}

/// A text file of a session's folder the person changes here: its words, whether they are saved, and what the environment said to the last
/// save. How the file ends its lines, and what stands before its first word, stay as they are.
@MainActor @Observable
final class FileEdit: Identifiable {
    /// The largest file the environment takes from a phone (`SESSION_SAVE_FILE_MAX_BYTES`).
    static let most = 512 * 1024
    struct Words: Equatable, Sendable {
        let text: String, mark: Bool, windows: Bool
        init?(_ data: Data) {
            guard data.count <= FileEdit.most, !data.contains(0), let all = String(data: data, encoding: .utf8) else { return nil }
            // (By its bytes: a string leaves the mark out of what it compares.)
            mark = data.starts(with: [0xef, 0xbb, 0xbf])
            let body = mark ? String(decoding: data.dropFirst(3), as: UTF8.self) : all
            // Only where every line ends so: a file that ends some lines another way is shown and saved as it is.
            let ends = body.unicodeScalars, rest = body.replacingOccurrences(of: "\r\n", with: "")
            windows = ends.contains("\r") && !rest.unicodeScalars.contains("\n") && !rest.unicodeScalars.contains("\r")
            text = windows ? body.replacingOccurrences(of: "\r\n", with: "\n") : body
        }
        func data(_ text: String) -> Data {
            (mark ? Data([0xef, 0xbb, 0xbf]) : Data()) + Data((windows ? text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\n", with: "\r\n") : text).utf8)
        }
    }

    let session, path: String
    /// The file, as it was read, holds characters that are not seen; they stay as they are.
    private(set) var hidden = false
    nonisolated var id: String { session + "\n" + path }
    var name: String { (path as NSString).lastPathComponent }
    /// What stands in the editor now.
    var text: String { didSet { dirty = Self.differ(text, saved) } }
    private(set) var dirty = false
    private(set) var saving = false
    /// The last save, or the look at the new version, wasn't confirmed.
    private(set) var failed = false
    /// Why the environment didn't take the last save, in its own words.
    private(set) var refused: String?
    /// No answer came in all that time: a card may still wait for the person.
    private(set) var unanswered = false
    /// The file on the environment isn't the one that was opened: the person chooses.
    var clash: Clash?
    enum Clash: Equatable { case changed, gone }
    /// Another version was put in the editor: it stands at its start.
    private(set) var version = 0

    @ObservationIgnored private var saved: String
    @ObservationIgnored private var words: Words
    @ObservationIgnored private var was: FileStamp
    @ObservationIgnored private let client: EngineClient

    /// nil for a file that is no text, or is too large to be saved from here.
    init?(_ client: EngineClient, session: String, path: String, data: Data, stamp: FileStamp) {
        guard let words = Words(data) else { return nil }
        self.client = client; self.session = session; self.path = path; self.words = words
        text = words.text; saved = words.text; was = stamp
        hidden = Sealed.visible(words.text) != words.text
    }

    /// By their letters as they are written: two spellings of one letter are a change too.
    private static func differ(_ a: String, _ b: String) -> Bool { !(a as NSString).isEqual(to: b) }

    var tooLarge: Bool { text.utf8.count > Self.most / 2 && words.data(text).count > Self.most }
    var maySave: Bool { dirty && !saving && !tooLarge }
    /// The file as it was last saved or read, for the view beside the editor.
    var kept: Data { words.data(saved) }

    /// What isn't saved is given up.
    func drop() { text = saved; dirty = false; clash = nil; failed = false; refused = nil; unanswered = false; version += 1 }

    /// Saves the words as they are now; what is typed meanwhile stays unsaved. `replace`: over whatever is there, by the person's own choice.
    @discardableResult
    func save(replace: Bool = false) async -> Bool {
        guard !saving, !tooLarge else { return false }
        saving = true; failed = false; refused = nil; unanswered = false; clash = nil
        defer { saving = false }
        let going = text
        do {
            switch try await client.saveFile(session: session, path: path, data: words.data(going), was: replace ? nil : was) {
            case .saved(let stamp):
                was = stamp; saved = going; dirty = Self.differ(text, going)
                return true
            case .changed: clash = .changed
            case .gone: clash = .gone
            case .unanswered: unanswered = true
            }
        } catch let said as EnvironmentRefused { refused = said.words } catch { failed = true }
        return false
    }

    /// The environment's version in place of the person's.
    func reload() async {
        guard !saving else { return }
        saving = true; failed = false; refused = nil; unanswered = false; clash = nil
        defer { saving = false }
        do {
            let (data, stamp) = try await client.wholeFile(session: session, path: path, most: Self.most)
            guard let now = Words(data) else { throw SessionPanelUnavailable() }
            take(now, stamp)
        } catch { failed = true }
    }
    private func take(_ now: Words, _ stamp: FileStamp) {
        hidden = Sealed.visible(now.text) != now.text
        words = now; saved = now.text; was = stamp; text = now.text; dirty = false; version += 1
    }

    /// The desktop's editor shows a file that changed underneath as it is now, as long as nothing here is unsaved. (A dirty one is asked about at its save.)
    func look() async {
        guard !dirty, !saving else { return }
        // Its end alone: nothing is read, and the answer says how the file stands.
        if let page = try? await client.files(session: session, path: path, offset: was.size), page.size == was.size, page.modified == was.modified { return }
        guard !dirty, !saving, let (data, stamp) = try? await client.wholeFile(session: session, path: path, most: Self.most), stamp != was,
              let now = Words(data), !dirty, !saving else { return }
        take(now, stamp)
    }
}

extension EngineClient {
    /// One file of a session's folder in its pieces, and how it stood; a file that changes while it is read is refused.
    func wholeFile(session: String, path: String, most: Int) async throws -> (Data, FileStamp) {
        var data = Data(), stamp: FileStamp?
        while true {
            try Task.checkCancellation()
            let page = try await files(session: session, path: path, offset: data.count)
            if let size = page.size, size > most { throw FileOverLimit() }
            guard let bytes = page.data, let total = page.size, let modified = page.modified else { throw SessionPanelUnavailable() }
            let now = FileStamp(size: total, modified: modified)
            guard stamp == nil || stamp == now, bytes.count <= total - data.count else { throw SessionPanelUnavailable() }
            stamp = now
            data.append(bytes)
            if page.next == nil { break }
            guard !bytes.isEmpty, page.next == data.count else { throw SessionPanelUnavailable() }
        }
        guard let stamp, data.count == stamp.size else { throw SessionPanelUnavailable() }
        return (data, stamp)
    }
}
struct FileOverLimit: Error {}
