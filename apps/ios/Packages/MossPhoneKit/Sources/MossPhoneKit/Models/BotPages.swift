import Foundation

/// One file of what a bot remembers (`memory.list`), by its path in the bot's memory. Its words are read when it is opened.
public struct BotMemoryFile: Identifiable, Hashable, Sendable {
    public var path: String, at: Int64
    public var id: String { path }
    /// Without its type, and without the folder it is in.
    public var name: String { ((path as NSString).lastPathComponent as NSString).deletingPathExtension }
    public init(path: String, at: Int64) { self.path = path; self.at = at }
}
/// What a bot is looking at now: the picture of its page (base64), the page's title and address.
public struct BotScreenNow: Hashable, Sendable {
    public var picture: String, title: String, address: String
    public init(picture: String, title: String, address: String) { self.picture = picture; self.title = title; self.address = address }
}
