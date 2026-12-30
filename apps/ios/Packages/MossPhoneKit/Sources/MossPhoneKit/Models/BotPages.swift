import Foundation

/// One file of what a bot remembers (`memory.list`), by its path in the bot's memory. Its words are read when it is opened.
public struct BotMemoryFile: Identifiable, Hashable, Sendable {
    public var path: String, at: Int64
    public var id: String { path }
    /// Without its type, and without the folder it is in.
    public var name: String { ((path as NSString).lastPathComponent as NSString).deletingPathExtension }
    public init(path: String, at: Int64) { self.path = path; self.at = at }
}
/// What a bot does on an environment's screen now (`screen.bot`): in which app, and the newest picture it took there itself.
public struct BotScreenNow: Hashable, Sendable {
    /// The whole screen, or the part of it the bot looked at; false: one app's window.
    public var whole: Bool
    public var app: String?
    /// What it does, in its own words.
    public var doing: String?
    /// The newest picture's number, and the picture where it is a new one.
    public var number: UInt64?, picture: Data?
    /// The bot's own pointer in the picture, as parts of its width and height.
    public var pointer: CGPoint?
    /// One of the person's devices has the screen, and the bot waits.
    public var taken: Bool
    /// The same as the environments tell of it for the card (`screen.work`), where it was asked so: it says which device has it.
    public var work: ScreenWork?
    public init(whole: Bool = false, app: String? = nil, doing: String? = nil, number: UInt64? = nil, picture: Data? = nil, pointer: CGPoint? = nil, taken: Bool = false, work: ScreenWork? = nil) {
        self.work = work; self.whole = whole; self.app = app; self.doing = doing; self.number = number; self.picture = picture; self.pointer = pointer; self.taken = taken
    }
}

/// Whose work on a computer it is.
public enum ScreenWorker: Hashable, Sendable {
    case bot(String), session(String)
    public var id: String { switch self { case .bot(let id), .session(let id): id } }
}
/// A computer in use (`screen.works`, `screen_work_changed`): what a bot or a coding session does there now.
public struct ScreenWork: Hashable, Sendable {
    public enum On: Sendable { case app, screen, browser }
    /// One of the person's devices has it, and the agent waits: this one, or another by its name where that is known.
    public struct Taken: Hashable, Sendable {
        public var mine: Bool, by: String?
        public init(mine: Bool = false, by: String? = nil) { self.mine = mine; self.by = by }
    }
    public var worker: ScreenWorker
    /// The environment it is on, by its name.
    public var computer: String
    public var on: On
    public var app: String?
    /// What it does, in the words the agent gave its step.
    public var doing: String?
    /// The newest picture's number; nil: there is none yet.
    public var picture: UInt64?
    /// The agent's own pointer in that picture, as parts of its width and height.
    public var pointer: CGPoint?
    /// The browser's tab, on that environment.
    public var tab: String?
    public var taken: Taken?
    public init(worker: ScreenWorker, computer: String, on: On = .screen, app: String? = nil, doing: String? = nil, picture: UInt64? = nil, pointer: CGPoint? = nil, tab: String? = nil, taken: Taken? = nil) {
        self.worker = worker; self.computer = computer; self.on = on; self.app = app; self.doing = doing; self.picture = picture; self.pointer = pointer; self.tab = tab; self.taken = taken
    }
}
/// The newest picture of one, a JPEG, with its number.
public struct ScreenPicture: Hashable, Sendable {
    public var number: UInt64, jpeg: Data
    public init(number: UInt64, jpeg: Data) { self.number = number; self.jpeg = jpeg }
}
