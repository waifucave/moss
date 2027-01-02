import CoreGraphics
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
    public var icon: String?
    public var width: Int
    public var height: Int
    /// The person holds the tab in the computer's browser view: the bot's commands are refused meanwhile.
    public var heldByUser: Bool
    public init(id: String, computer: String, owner: Owner, title: String, url: String, width: Int = 1280, height: Int = 800, heldByUser: Bool = false, icon: String? = nil) {
        self.id = id; self.computer = computer; self.owner = owner; self.title = title; self.url = url
        self.width = width; self.height = height; self.heldByUser = heldByUser; self.icon = icon
    }
    /// What the screen names it by: its title, else its address's host.
    public var name: String {
        if let file = URL(string: url), file.isFileURL, !file.lastPathComponent.isEmpty { return file.lastPathComponent }
        if !title.isEmpty { return title }
        return URL(string: url)?.host ?? phoneText("Browser tab")
    }
}

/// One picture of a tab, a JPEG; `number` only grows.
public struct TabPicture: Equatable, Sendable {
    public let number: UInt64
    public let jpeg: Data
    public init(number: UInt64, jpeg: Data) { self.number = number; self.jpeg = jpeg }
}
/// The page the tab is on has no picture yet: one had before is of another page.
public struct TabPageLoading: Error, Equatable, Sendable { public init() {} }
/// The tab isn't there any more.
public struct TabGone: Error, Equatable, Sendable { public init() {} }
/// An older engine, which gives a phone no single pictures of a tab.
public struct TabPicturesNotOffered: Error, Equatable, Sendable { public init() {} }

/// How the computer encoded a watched tab (`TabCodec`).
public enum TabVideoCodec: String, Sendable, Equatable {
    /// Annex B, the SPS and PPS in band before each keyframe.
    case h264
    /// Annex B too, with the VPS before them: a watched screen's, where this phone named it.
    case hevc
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
    /// The computer says the page isn't taking the person's input right now (once for a run of failures): its sentence is
    /// shown briefly; the tab stays held.
    case inputFailed(message: String, code: String)
}

/// A tab being watched (`TabWatch` in the core). Every frame is acknowledged, shown or dropped, in order: the computer
/// sends no more than a few frames ahead of the acks.
public protocol TabWatching: AnyObject, Sendable {
    /// The next thing the watch brings, waiting for it; nil once it has ended or was stopped.
    func nextPiece() async -> TabPiece?
    /// The link to the computer goes through a slow relay: the computer sends no video, only pictures at a low rate.
    var relayed: Bool { get }
    /// The stream's own id: the page's size is chosen for this watch (`browser.device`).
    var stream: String { get }
    func ack(timestamp: Int64)
    /// A frame couldn't be decoded: ask the computer for a keyframe (acknowledge that frame with `ack` as usual).
    func requestKeyframe()
    /// Stops watching: the computer is told, and `nextPiece` returns nil.
    func stop()

    // Taking the tab over (the bot pauses while the person holds it).
    /// Takes the tab over; throws when the computer won't let this phone.
    func take() async throws
    /// Gives the tab back: what was queued is written first, then the bot goes on.
    func giveBack() async throws
    /// The person's input, in the tab's own coordinates. Throws unless the tab is held from here. Moves may be dropped
    /// when the link is slow; clicks and keys never are.
    func sendInput(_ event: TabInput) throws
}

/// The person's input to a tab they hold (`TabInputEvent`), in the tab's own coordinates (the stream config's size).
public enum TabInput: Sendable, Equatable {
    public enum MouseAction: Sendable, Equatable { case down, up, move, enter, leave }
    public enum KeyAction: Sendable, Equatable { case down, up, char }
    /// A mouse event; `clicks` is 1 for a press (2 for a double click).
    case mouse(MouseAction, x: Double, y: Double, clicks: Int?)
    /// A wheel step in the engine's sign: NEGATIVE `dy` scrolls the page down (fingers dragged up the screen), as MOSS Code's
    /// browser view sends it.
    case wheel(x: Double, y: Double, dx: Double, dy: Double)
    case key(KeyAction, key: String)
    /// Text from the system keyboard.
    case ime(String)
}

/// What the touch surface over the picture reports, in the surface's own points.
public enum TabGesture: Sendable, Equatable {
    case tap(CGPoint)
    case dragBegan(CGPoint)
    case dragMoved(CGPoint)
    case dragEnded(CGPoint)
    /// A two-finger pan at a point, by a translation since the last report.
    case scroll(at: CGPoint, dx: Double, dy: Double)
}
