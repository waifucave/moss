import Foundation
import Observation

/// An environment's settings file as the person changes it here: its words, whether they are saved, and what the environment said to the last save.
/// The same rules as a session's file (`FileEdit`): nothing is written over unseen, and unsaved words are never dropped without a question.
@MainActor @Observable
final class SettingsFileEdit {
    /// The largest file the environment takes (`SETTINGS_FILE_MAX`), in its UTF-8 bytes.
    static let most = 262_144
    enum Problem: Equatable { case unread, unsaved, tooLong, refused(String), invalid(String?) }

    let environment: String
    var text = "" { didSet { if problem != .unread { problem = nil } } }
    private(set) var loaded = false
    private(set) var busy = false
    private(set) var problem: Problem?
    /// The file on the environment isn't the one that was opened: the person chooses.
    var clash = false
    /// How many keys the file holds back.
    private(set) var hidden = 0
    /// Another version was put in the editor: it stands at its start.
    private(set) var version = 0

    @ObservationIgnored private let client: EngineClient
    @ObservationIgnored private var saved = ""
    @ObservationIgnored private var was: FileStamp?

    init(client: EngineClient, environment: String) { self.client = client; self.environment = environment }

    /// By the letters as they are written: two spellings of one letter are a change too.
    var dirty: Bool { loaded && !(text as NSString).isEqual(to: saved) }
    var maySave: Bool { dirty && !busy }

    /// The file as it is now. What was typed and not saved is given up: asked before.
    func load() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            let file = try await client.host(.settingsFile(on: environment))
            saved = file.text; text = file.text; was = file.stamp; hidden = file.hidden
            loaded = true; problem = nil; clash = false; version += 1
        } catch let said as SettingsRefused { problem = .refused(said.words) } catch { problem = loaded ? .unsaved : .unread }
    }

    /// `replace`: over whatever is there, by the person's own choice.
    @discardableResult
    func save(replace: Bool = false) async -> Bool {
        guard loaded, !busy else { return false }
        guard text.utf8.count <= Self.most else { problem = .tooLong; return false }
        busy = true; clash = false
        defer { busy = false }
        let going = text
        do {
            switch try await client.host(.saveSettingsFile(on: environment, going, was: replace ? nil : was)) {
            case .saved(let stamp): was = stamp; saved = going; problem = nil; return true
            case .changed: clash = true
            case .invalid(let why): problem = .invalid(why)
            }
        } catch let said as SettingsRefused { problem = .refused(said.words) } catch { problem = .unsaved }
        return false
    }
}
