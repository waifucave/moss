import Foundation

/// A tab on the person's computer that this phone may watch (`browser.watchable`): a bot's, a coding session's, or their own.
public struct ViewableTab: Identifiable, Hashable, Sendable {
    public enum Owner: Hashable, Sendable {
        case bot(String)
        case session(String)
        /// A plugin's tab or the person's own: watchable, but not under a conversation.
        case other
    }
    /// The computer's id for it, handed back unchanged to watch it.
    public var id: String
    public var computer: String
    public var owner: Owner
    public var title: String
    public var url: String
    public var width: Int
    public var height: Int
    /// The person holds the tab in the computer's browser view: the bot's commands are refused meanwhile.
    public var heldByUser: Bool
    public init(id: String, computer: String, owner: Owner, title: String, url: String, width: Int = 1280, height: Int = 800, heldByUser: Bool = false) {
        self.id = id; self.computer = computer; self.owner = owner; self.title = title; self.url = url
        self.width = width; self.height = height; self.heldByUser = heldByUser
    }
    /// What the screen names it by: its title, else its address's host.
    public var name: String {
        if !title.isEmpty { return title }
        return URL(string: url)?.host ?? "Browser tab"
    }
}

/// How the computer encoded a watched tab (`TabCodec`).
public enum TabVideoCodec: String, Sendable, Equatable {
    /// Annex B, the SPS and PPS in band before each keyframe.
    case h264
    /// iPhones have no decoder for it.
    case vp8
    /// Every frame is a whole picture.
    case jpeg
}

/// Why a watch ended (`TabEnd`).
public enum TabEndReason: Sendable, Equatable { case stopped, closed, failed, linkLost, broken }

/// What a watch brings, in order: a config, then frames (a keyframe first), then the end (`TabFrame`).
public enum TabPiece: Sendable, Equatable {
    case config(codec: TabVideoCodec, width: Int, height: Int, codecString: String)
    /// Acknowledge it with `ack(timestamp:)` once it is decoded or dropped.
    case frame(key: Bool, timestamp: Int64, data: Data)
    case ended(reason: TabEndReason, message: String?)
}

/// A tab being watched (`TabWatch` in the core). Every frame is acknowledged, shown or dropped, in order: the computer
/// sends no more than a few frames ahead of the acks.
public protocol TabWatching: AnyObject, Sendable {
    /// The next thing the watch brings, waiting for it; nil once it has ended or was stopped.
    func nextPiece() async -> TabPiece?
    /// The link to the computer goes through a slow relay: the computer sends no video, only pictures at a low rate.
    var relayed: Bool { get }
    func ack(timestamp: Int64)
    /// A frame couldn't be decoded: ask the computer for a keyframe (acknowledge that frame with `ack` as usual).
    func requestKeyframe()
    /// Stops watching: the computer is told, and `nextPiece` returns nil.
    func stop()
}
