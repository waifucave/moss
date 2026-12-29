import Foundation

/// One file of what a bot remembers (`memory.list`), by its path in the bot's memory. Its words are read when it is opened.
public struct BotMemoryFile: Identifiable, Hashable, Sendable {
    public var path: String, at: Int64
    public var id: String { path }
    /// Without its type, and without the folder it is in.
    public var name: String { ((path as NSString).lastPathComponent as NSString).deletingPathExtension }
    public init(path: String, at: Int64) { self.path = path; self.at = at }
}
/// What a bot or a coding session does on an environment's screen now (`screen.bot`): in which app, and the newest picture it took there itself.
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
    /// The other device that has it, by its name; nil: this one, or it isn't told.
    public var holder: String?
    /// It has a browser of its own there, no desktop.
    public var browser: Bool
    public init(whole: Bool = false, app: String? = nil, doing: String? = nil, number: UInt64? = nil, picture: Data? = nil, pointer: CGPoint? = nil, taken: Bool = false, holder: String? = nil, browser: Bool = false) {
        self.whole = whole; self.app = app; self.doing = doing; self.number = number; self.picture = picture; self.pointer = pointer; self.taken = taken; self.holder = holder; self.browser = browser
    }
}
