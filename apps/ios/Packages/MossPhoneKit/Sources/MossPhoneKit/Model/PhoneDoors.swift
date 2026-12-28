import Foundation
import Observation
import UIKit
import UniformTypeIdentifiers

// The ways into the apps from outside: Siri and the Shortcuts app, a long press on the app's icon, and a file another app hands over.
// Each only says where the person wants to be. The app holds it until it is paired and its lists are read, and then does what a tap would do.

/// What the person asked for outside the app.
public enum PhoneDoor: Hashable, Sendable {
    /// `host`: the environment it is on; none: the one the app is on.
    case bot(String, host: String?)
    /// The message box of the bot chosen last.
    case newMessage
    case session(String, host: String?)
    /// The start page, with these words in its box. The person sends them.
    case newSession(words: String)
    case file(IncomingFile)
}

/// A file another app handed over: its name at once, and its copy at `url`, in the app's own temporary folder, once it has come (`FileFetch`).
public struct IncomingFile: Identifiable, Hashable, Sendable {
    public let id: UUID
    public let url: URL
    public var name: String { url.lastPathComponent }
    var isPicture: Bool { UTType(filenameExtension: url.pathExtension)?.conforms(to: .image) == true }

    static let folder = FileManager.default.temporaryDirectory.appending(path: "handed-over", directoryHint: .isDirectory)

    init(named name: String, in folder: URL = folder) {
        id = UUID()
        url = folder.appending(path: id.uuidString, directoryHint: .isDirectory).appending(path: name, directoryHint: .notDirectory)
    }
}

/// Fetches a copy of a file another app handed over. The person's own file is never written to or moved, wherever it is; one still in iCloud
/// is fetched first, which can take long: it runs off the main thread, and can be stopped.
final class FileFetch: @unchecked Sendable {
    /// Where the system puts the copies it makes for this app.
    static let inbox = URL.documentsDirectory.appending(path: "Inbox", directoryHint: .isDirectory)
    private let coordinator = NSFileCoordinator()
    /// Whether it came.
    private(set) var came: Task<Bool, Never>!

    init(_ given: URL, as file: IncomingFile, inbox: URL = inbox) {
        // On a queue of its own, one a file: the system's shared one can stand still, and a file in iCloud must not keep the next one.
        came = Task(executorPreference: OwnQueue.link) { [coordinator] in
            await withCheckedContinuation { done in
                DispatchQueue(label: "com.waifucave.moss.file", qos: .userInitiated).async { done.resume(returning: Self.copy(given, to: file.url, inbox: inbox, coordinator)) }
            }
        }
    }
    /// A copy that comes all the same is not used.
    func stop() { coordinator.cancel() }

    /// Made inside the access the system gives to the file. Only the copy the system made for this app (in the app's own Inbox) goes afterwards.
    private static func copy(_ given: URL, to: URL, inbox: URL, _ coordinator: NSFileCoordinator) -> Bool {
        let scoped = given.startAccessingSecurityScopedResource()
        defer { if scoped { given.stopAccessingSecurityScopedResource() } }
        let files = FileManager.default
        let ours = given.deletingLastPathComponent().resolvingSymlinksInPath().path == inbox.resolvingSymlinksInPath().path
        var taken = false
        func take(_ there: URL) {
            var isFolder: ObjCBool = false
            guard files.fileExists(atPath: there.path, isDirectory: &isFolder), !isFolder.boolValue else { return }
            do {
                try files.createDirectory(at: to.deletingLastPathComponent(), withIntermediateDirectories: true)
                try files.copyItem(at: there, to: to)
                taken = true
            } catch {}
        }
        // The system's copy is this app's alone. Anywhere else the file is somebody's: the system says when it can be read, and fetches it first.
        if ours { take(given) } else { coordinator.coordinate(readingItemAt: given, error: nil, byAccessor: take) }
        if taken, ours {
            try? files.removeItem(at: given)
            // The MOSS folder shows in Files (`MossFolder`): an empty Inbox isn't left in it. (`rmdir` takes an empty folder alone.)
            rmdir(inbox.path)
        }
        return taken
    }
}

/// What the person asked for outside, held until the app can do it.
@MainActor @Observable public final class PhoneDoors {
    public static let shared: PhoneDoors = {
        // What an earlier run left there was never sent.
        try? FileManager.default.removeItem(at: IncomingFile.folder)
        return PhoneDoors()
    }()

    public struct Asked: Identifiable, Hashable, Sendable {
        public let id: UUID
        public let door: PhoneDoor
    }
    struct Landing: Identifiable, Hashable {
        let id = UUID()
        let file: IncomingFile
        /// The bot's or the session's id.
        let subject: String
    }
    /// Files in a message box that the person wants in another one.
    struct Moving: Identifiable {
        let id = UUID()
        let files: [IncomingFile]
        let from: String
        let bots: Bool
        /// Takes them out of the box they are in.
        let letGo: @MainActor () -> Void
    }

    private var waiting: [Asked] = []
    public var asked: Asked? { waiting.first }
    private var landings: [Landing] = []
    var moving: Moving?
    /// The bot, the session, or `start` (MOSS Code's start page) whose message box takes the keyboard next.
    var writeIn: String?
    static let start = "#start"
    /// One plain line for the person: why what they asked for could not be opened.
    var note: String?

    /// The app's own client: an intent sends through it, as the message box does.
    @ObservationIgnored public var client: (any EngineClient)?
    /// Told when the names Siri may hear changed.
    @ObservationIgnored public var namesChanged: (@MainActor () -> Void)?
    @ObservationIgnored private var names: [String]?

    public init() {}

    /// A place takes the place of an earlier one, and comes before the files: they land there.
    public func open(_ door: PhoneDoor) {
        let new = Asked(id: UUID(), door: door)
        if case .file = door { waiting.append(new); return }
        waiting.removeAll { if case .file = $0.door { false } else { true } }
        waiting.insert(new, at: 0)
    }
    func finish(_ asked: Asked) { waiting.removeAll { $0.id == asked.id } }

    /// A file the system opened the app with. Its message box opens at once and shows it coming.
    func take(_ url: URL, inbox: URL = FileFetch.inbox) {
        let file = IncomingFile(named: url.lastPathComponent)
        fetches[file.id] = FileFetch(url, as: file, inbox: inbox)
        open(.file(file))
    }
    @ObservationIgnored private var fetches: [UUID: FileFetch] = [:]
    /// Whether the file is here, once that is known.
    func came(_ file: IncomingFile) async -> Bool {
        guard let fetch = fetches[file.id] else { return false }
        return await withTaskExecutorPreference(OwnQueue.link) { await fetch.came.value }
    }
    /// The person doesn't want it any more, or it has no place to go.
    func stop(_ file: IncomingFile) { fetches.removeValue(forKey: file.id)?.stop() }

    // MARK: Files on their way into a message box

    func land(_ file: IncomingFile, in subject: String) { landings.append(Landing(file: file, subject: subject)) }
    func landing(in subject: String) -> Int { landings.count { $0.subject == subject } }
    func takeLandings(in subject: String) -> [IncomingFile] {
        let mine = landings.filter { $0.subject == subject }.map(\.file)
        landings.removeAll { $0.subject == subject }
        return mine
    }
    /// The person picked another place for what `moving` holds.
    func moved(to subject: String) {
        guard let moving else { return }
        self.moving = nil
        guard subject != moving.from else { return }
        moving.letGo()
        for file in moving.files { land(file, in: subject) }
    }

    // MARK: What may be asked for

    /// The app read its list: the long press on its icon shows the last ones, and Siri knows their names. `keep`: also written down for the
    /// next start (not the fake's). `nil`: no environment is paired, so there is nothing to ask for.
    func tell(_ items: [DoorItem]?, app: PhoneApp, keep: Bool) {
        UIApplication.shared.shortcutItems = items.map { QuickActions.items($0, app: app) } ?? []
        guard keep else { return }
        if let items, let host = items.first?.host { DoorList.keep(items, host: host) }
        let now = DoorList.all().map { $0.id + $0.name }
        guard now != names else { return }
        names = now
        namesChanged?()
    }
}

/// A bot or a session that can be asked for from outside.
public struct DoorItem: Codable, Hashable, Identifiable, Sendable {
    public var host: String
    public var subject: String
    public var name: String
    /// The environment's name.
    public var place: String
    /// When something last happened there (epoch ms).
    public var at: Int64
    public var id: String { host + "::" + subject }
    public init(host: String, subject: String, name: String, place: String, at: Int64) {
        self.host = host; self.subject = subject; self.name = name; self.place = place; self.at = at
    }
}

/// The names Siri, Spotlight and the Shortcuts app offer, kept in the app's own settings: they are asked for while the app has no link.
/// An environment's names go with its pairing.
public enum DoorList {
    static let key = "moss.doors"
    static let most = 50

    public static func all(_ defaults: UserDefaults = .standard) -> [DoorItem] {
        defaults.data(forKey: key).flatMap { try? JSONDecoder().decode([DoorItem].self, from: $0) } ?? []
    }
    /// One environment's list in place of what was known of it. The one the app is on stands first.
    static func keep(_ items: [DoorItem], host: String, _ defaults: UserDefaults = .standard) {
        save(Array(items.prefix(most)) + all(defaults).filter { $0.host != host }, defaults)
    }
    static func clear(host: String, _ defaults: UserDefaults = .standard) { save(all(defaults).filter { $0.host != host }, defaults) }
    static func clear(_ defaults: UserDefaults = .standard) { defaults.removeObject(forKey: key) }

    private static func save(_ items: [DoorItem], _ defaults: UserDefaults) {
        if items.isEmpty { clear(defaults) } else { defaults.set(try? JSONEncoder().encode(items), forKey: key) }
    }
    static func last(_ n: Int, of items: [DoorItem]) -> [DoorItem] { Array(items.sorted { $0.at > $1.at }.prefix(n)) }

    /// The ones a person means by these words.
    public static func matching(_ words: String, _ defaults: UserDefaults = .standard) -> [DoorItem] {
        all(defaults).filter { $0.name.localizedCaseInsensitiveContains(words) }
    }
}

/// The long press on the app's icon.
@MainActor enum QuickActions {
    /// Something new first, then the last three; none while there is nothing to open.
    static func items(_ list: [DoorItem], app: PhoneApp) -> [UIApplicationShortcutItem] {
        guard !list.isEmpty || app == .code else { return [] }
        let new = UIApplicationShortcutItem(type: app == .moss ? "new-message" : "new-session", localizedTitle: app == .moss ? "New message" : "New session",
                                            localizedSubtitle: nil, icon: UIApplicationShortcutIcon(type: .compose))
        return [new] + DoorList.last(3, of: list).map { item in
            UIApplicationShortcutItem(type: app == .moss ? "bot" : "session", localizedTitle: item.name, localizedSubtitle: nil,
                                      icon: UIApplicationShortcutIcon(type: .message),
                                      userInfo: ["host": item.host as NSString, "subject": item.subject as NSString])
        }
    }
    static func door(_ item: UIApplicationShortcutItem) -> PhoneDoor? {
        let host = item.userInfo?["host"] as? String, subject = item.userInfo?["subject"] as? String
        switch item.type {
        case "new-message": return .newMessage
        case "new-session": return .newSession(words: "")
        case "bot": return subject.map { .bot($0, host: host) }
        case "session": return subject.map { .session($0, host: host) }
        default: return nil
        }
    }
    @discardableResult static func take(_ item: UIApplicationShortcutItem) -> Bool {
        guard let door = door(item) else { return false }
        PhoneDoors.shared.open(door)
        return true
    }
}

/// What UIKit tells a window of its own: here only the long press on the icon. SwiftUI keeps the window.
final class PhoneSceneDelegate: NSObject, UIWindowSceneDelegate {
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        if let item = options.shortcutItem { QuickActions.take(item) }
    }
    func windowScene(_ windowScene: UIWindowScene, performActionFor shortcutItem: UIApplicationShortcutItem, completionHandler: @escaping (Bool) -> Void) {
        completionHandler(QuickActions.take(shortcutItem))
    }
}
