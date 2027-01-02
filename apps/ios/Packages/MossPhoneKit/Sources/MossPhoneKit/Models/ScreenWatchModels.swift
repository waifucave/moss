import CoreGraphics
import Foundation
import UIKit

// Watching and driving a display of the person's computer (`screen.displays`, `screen.watch`, `screen.control`; protocol
// `packages/protocol/src/screen.ts`). Everything here is in the watched display's own POINTS from its top-left corner: the
// computer adds the display's origin, so the phone never needs the desktop's layout. The picture's own pixels never
// matter (a still is half size, a Retina display has two pixels a point).

/// The kind of computer a screen belongs to (`os` on `screen.displays`): the modifier keys are named, and ⌘ is sent, by it.
public enum ComputerOs: String, Sendable, Hashable { case macos, windows, linux
    /// A Windows or Linux computer: its keys are not a Mac's.
    public var isPc: Bool { self != .macos }
}

/// One display of the computer (`ScreenDisplay`).
public struct ComputerDisplay: Identifiable, Hashable, Sendable {
    /// The computer's id for it, handed back unchanged to watch it.
    public var id: UInt32
    /// Its top-left corner in the computer's layout, and its size, in points.
    public var x: Double
    public var y: Double
    public var width: Double
    public var height: Double
    public var pixelWidth: Int
    public var pixelHeight: Int
    public var scale: Double
    public var main: Bool
    /// The kind of computer it is on; nil when the computer didn't say (a Mac).
    public var os: ComputerOs?
    public init(id: UInt32, x: Double = 0, y: Double = 0, width: Double, height: Double, pixelWidth: Int = 0, pixelHeight: Int = 0, scale: Double = 1, main: Bool = false, os: ComputerOs? = nil) {
        self.id = id; self.x = x; self.y = y; self.width = width; self.height = height
        self.pixelWidth = pixelWidth; self.pixelHeight = pixelHeight; self.scale = scale; self.main = main; self.os = os
    }
    /// The size input and the cursor are measured in.
    public var size: CGSize { CGSize(width: width, height: height) }
    /// What it is called where one is chosen: the main one, and the others by their place in the list.
    public static func title(_ d: ComputerDisplay, among all: [ComputerDisplay]) -> String {
        d.main ? phoneText("Main display") : phoneText("Display {0}", (all.firstIndex { $0.id == d.id } ?? 0) + 1)
    }
}

/// `screen.displays`' answer: the displays, and the computer's words when the list is empty for a reason.
public struct ComputerDisplays: Hashable, Sendable {
    public var displays: [ComputerDisplay]
    public var reason: String?
    /// What can't be done from elsewhere while no one is at that computer, one sentence each: its own words.
    public var away: [String]
    public init(displays: [ComputerDisplay], reason: String? = nil, away: [String] = []) { self.displays = displays; self.reason = reason; self.away = away }
}

/// The computer's engine doesn't offer its screen to this phone (an older engine).
public struct ScreenNotOffered: Error, Equatable, Sendable { public init() {} }

/// The computer refused a screen call in its own words (no Screen Recording grant, for one). `words` may be empty.
public struct ScreenRefused: Error, Equatable, Sendable {
    public let words: String
    public init(words: String) { self.words = words }
}

public enum ScreenButton: String, Sendable, Hashable, CaseIterable { case left, right, middle }
public enum ScreenModifier: String, Sendable, Hashable, CaseIterable { case shift, control, option, command }

/// The person's input to the display (`ScreenInput`), in the display's points. Keys are the computer's virtual key codes
/// (macOS: Carbon's `kVK_*`), with the held modifiers in `flags`.
public enum ScreenInput: Sendable, Equatable {
    case move(x: Double, y: Double)
    case down(ScreenButton, x: Double, y: Double, clicks: Int)
    case up(ScreenButton, x: Double, y: Double, clicks: Int)
    /// Pixels; a POSITIVE `dy` scrolls the computer's view up (fingers dragged down the glass), as its wheel does.
    case wheel(dx: Double, dy: Double)
    case keyDown(code: UInt16, flags: [ScreenModifier])
    case keyUp(code: UInt16, flags: [ScreenModifier])
    /// Typed characters (the system keyboard's committed text), 1 to 1024 UTF-16 units.
    case text(String)

    /// A press after which the picture should change.
    var asksForAPicture: Bool {
        switch self {
        case .down, .keyDown, .wheel, .text: true
        case .move, .up, .keyUp: false
        }
    }

    /// The input as the protocol's JSON object, one line of the control stream without its newline.
    public var json: String {
        var o: [String: Any]
        switch self {
        case .move(let x, let y): o = ["kind": "move", "x": x, "y": y]
        case .down(let b, let x, let y, let clicks): o = ["kind": "down", "button": b.rawValue, "x": x, "y": y, "clicks": clicks]
        case .up(let b, let x, let y, let clicks): o = ["kind": "up", "button": b.rawValue, "x": x, "y": y, "clicks": clicks]
        case .wheel(let dx, let dy): o = ["kind": "wheel", "dx": dx, "dy": dy]
        case .keyDown(let code, let flags):
            o = ["kind": "keyDown", "code": Int(code)]
            if !flags.isEmpty { o["flags"] = flags.map(\.rawValue) }
        case .keyUp(let code, let flags):
            o = ["kind": "keyUp", "code": Int(code)]
            if !flags.isEmpty { o["flags"] = flags.map(\.rawValue) }
        case .text(let t): o = ["kind": "text", "text": t]
        }
        guard let data = try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys]), let s = String(data: data, encoding: .utf8) else { return "{}" }
        return s
    }
}

/// What the computer says beside its pictures (`ScreenControlEvent`): its pointer, and the watch itself.
public enum ScreenCursorEvent: Sendable, Equatable {
    /// Where the pointer is, in the display's points (it may lie outside the display), and its shape's id.
    case cursor(x: Double, y: Double, shapeId: String)
    /// A shape's picture (PNG; `scale` of its pixels are a point of the display) and its hotspot in points, once, before the first `cursor` naming it.
    case shape(id: String, png: Data, hotspot: CGPoint, scale: CGFloat = 1)
    /// One plain sentence from the computer (input it can't carry out, for one): shown until the next one or the end; a brief one for a moment.
    case notice(String, brief: Bool = false)
    /// What it offers and what is on its screen, when that changes.
    case session(ScreenSession)
    /// The stream's time when `mark` arrived.
    case mark(id: UInt32, at: Int64)
    /// What the person copied there.
    case copied(ScreenClip)
}

/// A display being watched (`ScreenWatch` in the core). Every frame is acknowledged, shown or dropped, in order.
public protocol ScreenWatching: AnyObject, Sendable {
    /// The next thing the watch brings (a config, a frame, the end), waiting for it; nil once it has ended or was stopped.
    func nextPiece() async -> TabPiece?
    /// The link goes through a slow relay: the computer sends still pictures, no video.
    var relayed: Bool { get }
    func ack(timestamp: Int64)
    /// A frame couldn't be decoded: ask the computer for a keyframe (acknowledge that frame with `ack` as usual).
    func requestKeyframe()
    /// The decoder failed on the video that came: the computer is asked again with these, and a new config follows. Throws when it can't be asked.
    func nameCodecs(_ codecs: [ScreenCodec]) async throws
    /// The control stream is open: `sendInput` reaches the computer.
    var canControl: Bool { get }
    /// Throws when the input isn't one or the control stream isn't open. Moves and wheel steps may be dropped when the link
    /// is slow; clicks, keys and text never are.
    func sendInput(_ input: ScreenInput) throws
    /// The next thing the computer says about its pointer or the watch; nil once the watch has ended or was stopped.
    func nextCursorEvent() async -> ScreenCursorEvent?
    // What follows is only for a computer that said it knows it (`ScreenSession`).
    /// The next Opus packet of what the computer plays, waiting while the sound is off; nil once the watch has ended or was stopped.
    func nextSound() async -> Data?
    func setSound(_ on: Bool)
    /// Hears one app there, or with nil whichever is in front, in place of what was heard. Only where it said that it can (`soundFrom`).
    func hear(_ app: String?)
    /// This phone puts what is copied there on the person's clipboard: the computer sends it from now on, after his own press.
    func takeCopies()
    /// Something the person pastes: on the computer's clipboard before what is sent after it. Throws `ScreenRefused` with the words that say why not.
    func paste(_ clip: ScreenClip) throws
    /// Asks for the stream's time, right after an input.
    func mark(_ id: UInt32)
    /// This phone's figures, for the computers' logs.
    func report(_ numbers: ScreenNumbers)
    /// Takes the screen over from a bot or a coding session, through this watch: it stops there until it is given back.
    func takeFrom(_ worker: ScreenWorker) async throws
    /// Stops watching: what was queued is written, then the computer is told; `nextPiece` returns nil.
    func stop()
}

// MARK: Touches

public enum ScreenGesturePhase: Sendable, Equatable { case began, changed, ended, cancelled }

/// What the touch surface over the picture reports, in the surface's own points.
public enum ScreenGesture: Sendable, Equatable {
    /// A one-finger tap.
    case tap(CGPoint)
    /// A two-finger tap.
    case twoFingerTap(CGPoint)
    /// A one-finger drag, by the movement since the last report.
    case pan(ScreenGesturePhase, at: CGPoint, delta: CGVector)
    /// A finger held still, then moved: a drag with the button held.
    case press(ScreenGesturePhase, at: CGPoint, delta: CGVector)
    /// A two-finger drag (or a trackpad's or mouse's scroll), by the movement since the last report.
    case scroll(at: CGPoint, delta: CGVector)
    /// An iPad pointer over the picture, and its buttons.
    case hover(CGPoint)
    case pointerDown(CGPoint, ScreenButton)
    case pointerUp(CGPoint, ScreenButton)
    /// The system took the touches away (a call, a system gesture): everything held is let go.
    case cancelled
}

/// The picture's place on the phone and the display's points, both ways.
public enum ScreenGeometry {
    /// A point of the surface as a point of the display, brought to the display's edge. A surface or display with no size
    /// has no point.
    public static func displayPoint(_ p: CGPoint, in surface: CGSize, display: CGSize) -> CGPoint? {
        guard surface.width > 0, surface.height > 0, display.width > 0, display.height > 0 else { return nil }
        let x = Double(p.x / surface.width) * Double(display.width)
        let y = Double(p.y / surface.height) * Double(display.height)
        return CGPoint(x: min(max(x, 0), Double(display.width)), y: min(max(y, 0), Double(display.height)))
    }

    /// A point of the display as a point of the surface (not brought to its edge: a pointer on another display is outside).
    public static func surfacePoint(_ d: CGPoint, in surface: CGSize, display: CGSize) -> CGPoint? {
        guard display.width > 0, display.height > 0 else { return nil }
        return CGPoint(x: d.x / display.width * surface.width, y: d.y / display.height * surface.height)
    }

    /// Surface points to display points: how far a finger's movement goes on the display.
    public static func ratio(surface: CGSize, display: CGSize) -> CGFloat {
        surface.width > 0 && display.width > 0 ? display.width / surface.width : 1
    }

    /// Where the cursor's picture goes on the surface: its pixels are display points, so the picture and its hotspot are
    /// scaled by the surface's points per display point, and the hotspot lands on the pointer. Never smaller than
    /// `least` a point: where a whole desktop fits a phone, the pointer would be a speck.
    public static func cursorFrame(at cursor: CGPoint, hotspot: CGPoint, picture: CGSize, surface: CGSize, display: CGSize, least: CGFloat = 0) -> CGRect? {
        guard let p = surfacePoint(cursor, in: surface, display: display), display.width > 0 else { return nil }
        let r = max(surface.width / display.width, least)
        return CGRect(x: p.x - hotspot.x * r, y: p.y - hotspot.y * r, width: picture.width * r, height: picture.height * r)
    }
}

/// The phone's idea of the pointer, and what each touch becomes. Trackpad mode (the default): a drag moves the pointer by
/// the finger's movement, a tap clicks where it is, a two-finger tap right-clicks, a two-finger drag scrolls, a finger held
/// still and then moved drags with the button down. Direct touch: the pointer goes where the finger is. An iPad pointer acts
/// where it points in both. A cancelled touch lets go of every button held.
public struct ScreenPointer: Sendable, Equatable {
    public var display: CGSize
    /// The pointer, in display points.
    public var position: CGPoint
    public var direct = false
    public private(set) var held: Set<ScreenButton> = []
    /// A drag is under way: the computer's cursor reports don't move the phone's pointer meanwhile (they lag behind it).
    public private(set) var dragging = false
    /// Two clicks of a button this close in time and place are a double click (and three a triple).
    public var clickWindow: Double = 0.4
    public var clickSlop: CGFloat = 8
    private var lastClick: (button: ScreenButton, at: CGPoint, time: Double, count: Int)?
    private var lastScroll: Double?

    public init(display: CGSize) {
        self.display = display
        position = CGPoint(x: display.width / 2, y: display.height / 2)
    }

    public static func == (a: ScreenPointer, b: ScreenPointer) -> Bool {
        a.display == b.display && a.position == b.position && a.direct == b.direct && a.held == b.held && a.dragging == b.dragging
    }

    /// The computer's cursor moved: the phone's pointer follows it (brought onto the display), unless a drag is under way.
    public mutating func follow(_ cursor: CGPoint) {
        guard !dragging, held.isEmpty else { return }
        position = clamped(cursor)
    }

    private func clamped(_ p: CGPoint) -> CGPoint {
        CGPoint(x: min(max(p.x, 0), display.width), y: min(max(p.y, 0), display.height))
    }

    private mutating func moveBy(_ d: CGVector, ratio k: CGFloat) -> ScreenInput {
        position = clamped(CGPoint(x: position.x + d.dx * k, y: position.y + d.dy * k))
        return .move(x: Double(position.x), y: Double(position.y))
    }

    private mutating func moveTo(_ p: CGPoint, surface: CGSize) -> ScreenInput? {
        guard let d = ScreenGeometry.displayPoint(p, in: surface, display: display) else { return nil }
        position = d
        return .move(x: Double(d.x), y: Double(d.y))
    }

    private mutating func clicks(_ b: ScreenButton, now: Double) -> Int {
        var n = 1
        if let l = lastClick, l.button == b, now - l.time <= clickWindow, abs(l.at.x - position.x) <= clickSlop, abs(l.at.y - position.y) <= clickSlop {
            n = min(l.count + 1, 3)
        }
        lastClick = (b, position, now, n)
        return n
    }

    private mutating func press(_ b: ScreenButton, now: Double) -> ScreenInput {
        held.insert(b)
        return .down(b, x: Double(position.x), y: Double(position.y), clicks: clicks(b, now: now))
    }

    private mutating func release(_ b: ScreenButton) -> ScreenInput? {
        guard held.remove(b) != nil else { return nil }
        let n = lastClick?.button == b ? (lastClick?.count ?? 1) : 1
        return .up(b, x: Double(position.x), y: Double(position.y), clicks: n)
    }

    private mutating func click(_ b: ScreenButton, now: Double) -> [ScreenInput] {
        let down = press(b, now: now)
        guard let up = release(b) else { return [down] }
        return [down, up]
    }

    /// Lets go of every button held, in a fixed order.
    public mutating func releaseAll() -> [ScreenInput] {
        dragging = false
        var out: [ScreenInput] = []
        for b in ScreenButton.allCases {
            if let up = release(b) { out.append(up) }
        }
        return out
    }

    /// What a touch becomes, in order. `now` is a time in seconds (for double clicks).
    public mutating func handle(_ g: ScreenGesture, surface: CGSize, now: Double) -> [ScreenInput] {
        let k = ScreenGeometry.ratio(surface: surface, display: display)
        switch g {
        case .tap(let p):
            if direct {
                guard let m = moveTo(p, surface: surface) else { return [] }
                return [m] + click(.left, now: now)
            }
            return click(.left, now: now)
        case .twoFingerTap(let p):
            if direct {
                guard let m = moveTo(p, surface: surface) else { return [] }
                return [m] + click(.right, now: now)
            }
            return click(.right, now: now)
        case .pan(let phase, let p, let d):
            return direct ? directDrag(phase, p, surface: surface, now: now) : trackpadMove(phase, d, ratio: k)
        case .press(let phase, let p, let d):
            return direct ? directDrag(phase, p, surface: surface, now: now) : trackpadDrag(phase, d, ratio: k, now: now)
        case .scroll(let p, let d):
            if d.dx == 0, d.dy == 0 { return [] }
            // What scrolls is what lies under the pointer: with direct touch the fingers bring it there first.
            let begins = direct && lastScroll.map { now - $0 > 0.4 } ?? true
            lastScroll = now
            return (direct && begins ? [moveTo(p, surface: surface)].compactMap { $0 } : []) + [.wheel(dx: Double(d.dx * k), dy: Double(d.dy * k))]
        case .hover(let p):
            guard let m = moveTo(p, surface: surface) else { return [] }
            return [m]
        case .pointerDown(let p, let b):
            guard let m = moveTo(p, surface: surface) else { return [] }
            return [m, press(b, now: now)]
        case .pointerUp(let p, let b):
            guard let m = moveTo(p, surface: surface) else { return releaseAll() }
            return [m] + [release(b)].compactMap { $0 }
        case .cancelled:
            return releaseAll()
        }
    }

    private mutating func trackpadMove(_ phase: ScreenGesturePhase, _ d: CGVector, ratio k: CGFloat) -> [ScreenInput] {
        switch phase {
        case .began:
            dragging = true
            return d.dx == 0 && d.dy == 0 ? [] : [moveBy(d, ratio: k)]
        case .changed:
            dragging = true
            return d.dx == 0 && d.dy == 0 ? [] : [moveBy(d, ratio: k)]
        case .ended:
            dragging = false
            return d.dx == 0 && d.dy == 0 ? [] : [moveBy(d, ratio: k)]
        case .cancelled:
            return releaseAll()
        }
    }

    private mutating func trackpadDrag(_ phase: ScreenGesturePhase, _ d: CGVector, ratio k: CGFloat, now: Double) -> [ScreenInput] {
        switch phase {
        case .began:
            dragging = true
            return [press(.left, now: now)]
        case .changed:
            return d.dx == 0 && d.dy == 0 ? [] : [moveBy(d, ratio: k)]
        case .ended:
            var out: [ScreenInput] = d.dx == 0 && d.dy == 0 ? [] : [moveBy(d, ratio: k)]
            out += [release(.left)].compactMap { $0 }
            dragging = false
            return out
        case .cancelled:
            return releaseAll()
        }
    }

    private mutating func directDrag(_ phase: ScreenGesturePhase, _ p: CGPoint, surface: CGSize, now: Double) -> [ScreenInput] {
        switch phase {
        case .began:
            guard let m = moveTo(p, surface: surface) else { return [] }
            dragging = true
            return [m, press(.left, now: now)]
        case .changed:
            guard let m = moveTo(p, surface: surface) else { return [] }
            return [m]
        case .ended:
            var out: [ScreenInput] = []
            if let m = moveTo(p, surface: surface) { out.append(m) }
            out += [release(.left)].compactMap { $0 }
            dragging = false
            return out
        case .cancelled:
            return releaseAll()
        }
    }
}

// MARK: Keys

/// Keys as the computer's virtual key codes (macOS: Carbon's `kVK_*`). A hardware key comes as its USB HID usage
/// (`UIKey.keyCode`), which names the physical key: the computer's own layout turns the position into a character, as the
/// desktop's viewer does with `KeyboardEvent.code`. A key this table doesn't have is not sent.
public enum ScreenKeys {
    public static let c: UInt16 = 8
    public static let v: UInt16 = 9
    /// Insert, on a Mac's keyboard Help.
    public static let insert: UInt16 = 114
    public static let returnKey: UInt16 = 36
    public static let tab: UInt16 = 48
    public static let space: UInt16 = 49
    public static let delete: UInt16 = 51
    public static let escape: UInt16 = 53
    public static let forwardDelete: UInt16 = 117
    public static let left: UInt16 = 123
    public static let right: UInt16 = 124
    public static let down: UInt16 = 125
    public static let up: UInt16 = 126

    /// The keys the software keyboard has no key for, offered as buttons over it.
    public enum Soft: String, CaseIterable, Sendable {
        case escape, tab, left, up, down, right, forwardDelete, home, end, pageUp, pageDown
        case f1, f2, f3, f4, f5, f6, f7, f8, f9, f10, f11, f12
        public var code: UInt16 {
            switch self {
            case .escape: return ScreenKeys.escape
            case .tab: return ScreenKeys.tab
            case .left: return ScreenKeys.left
            case .up: return ScreenKeys.up
            case .down: return ScreenKeys.down
            case .right: return ScreenKeys.right
            case .forwardDelete: return ScreenKeys.forwardDelete
            case .home: return 115
            case .end: return 119
            case .pageUp: return 116
            case .pageDown: return 121
            case .f1: return 122
            case .f2: return 120
            case .f3: return 99
            case .f4: return 118
            case .f5: return 96
            case .f6: return 97
            case .f7: return 98
            case .f8: return 100
            case .f9: return 101
            case .f10: return 109
            case .f11: return 103
            case .f12: return 111
            }
        }
        public var label: String {
            switch self {
            case .escape: return "esc"
            case .tab: return "tab"
            case .left: return "←"
            case .up: return "↑"
            case .down: return "↓"
            case .right: return "→"
            case .forwardDelete: return "del"
            case .home: return "home"
            case .end: return "end"
            case .pageUp: return "pg up"
            case .pageDown: return "pg dn"
            default: return rawValue.uppercased()
            }
        }
        public var accessibilityName: String {
            switch self {
            case .escape: return "Escape"
            case .tab: return "Tab"
            case .left: return "Left arrow"
            case .up: return "Up arrow"
            case .down: return "Down arrow"
            case .right: return "Right arrow"
            case .forwardDelete: return "Delete forward"
            case .home: return "Home"
            case .end: return "End"
            case .pageUp: return "Page up"
            case .pageDown: return "Page down"
            default: return rawValue.uppercased()
            }
        }
    }

    /// The key a character is on, and whether with Shift, on the layout the codes are named after: a character typed while a modifier is held goes as its
    /// key, so ⌘C is one. Nil for a character no key has.
    public static func key(for character: Character) -> (code: UInt16, shift: Bool)? {
        if let hid = plain[character], let code = byHID[hid] { return (code, false) }
        if let hid = shifted[character], let code = byHID[hid] { return (code, true) }
        let lower = Character(character.lowercased())
        return lower == character ? nil : plain[lower].flatMap { byHID[$0] }.map { ($0, true) }
    }
    private static let plain: [Character: Int] = {
        var m: [Character: Int] = [" ": 0x2C]
        for (i, c) in "abcdefghijklmnopqrstuvwxyz1234567890".enumerated() { m[c] = 0x04 + i }
        for (c, hid) in zip("-=[]\\;'`,./", [0x2D, 0x2E, 0x2F, 0x30, 0x31, 0x33, 0x34, 0x35, 0x36, 0x37, 0x38]) { m[c] = hid }
        return m
    }()
    private static let shifted: [Character: Int] = Dictionary(uniqueKeysWithValues: zip("!@#$%^&*()_+{}|:\"~<>?", [0x1E, 0x1F, 0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x2D, 0x2E, 0x2F, 0x30, 0x31, 0x33, 0x34, 0x35, 0x36, 0x37, 0x38]))

    /// A modifier's own key, and its name on a computer of kind `os`, in the order they are offered.
    public static func modifiers(_ os: ComputerOs?) -> [(modifier: ScreenModifier, code: UInt16, label: String, name: String)] {
        os?.isPc == true
            ? [(.control, 59, "ctrl", "Control"), (.option, 58, "alt", "Alt"), (.shift, 56, "shift", "Shift"), (.command, 55, "super", os == .windows ? "Windows key" : "Super")]
            : [(.command, 55, "⌘", "Command"), (.option, 58, "⌥", "Option"), (.control, 59, "⌃", "Control"), (.shift, 56, "⇧", "Shift")]
    }

    /// HID usage (keyboard page) to virtual key code.
    public static let byHID: [Int: UInt16] = [
        // Letters
        0x04: 0, 0x05: 11, 0x06: 8, 0x07: 2, 0x08: 14, 0x09: 3, 0x0A: 5, 0x0B: 4, 0x0C: 34, 0x0D: 38, 0x0E: 40, 0x0F: 37, 0x10: 46,
        0x11: 45, 0x12: 31, 0x13: 35, 0x14: 12, 0x15: 15, 0x16: 1, 0x17: 17, 0x18: 32, 0x19: 9, 0x1A: 13, 0x1B: 7, 0x1C: 16, 0x1D: 6,
        // Digits
        0x1E: 18, 0x1F: 19, 0x20: 20, 0x21: 21, 0x22: 23, 0x23: 22, 0x24: 26, 0x25: 28, 0x26: 25, 0x27: 29,
        // Return, escape, backspace, tab, space, punctuation
        0x28: 36, 0x29: 53, 0x2A: 51, 0x2B: 48, 0x2C: 49, 0x2D: 27, 0x2E: 24, 0x2F: 33, 0x30: 30, 0x31: 42, 0x32: 42, 0x33: 41,
        0x34: 39, 0x35: 50, 0x36: 43, 0x37: 47, 0x38: 44, 0x39: 57,
        // F1 to F12
        0x3A: 122, 0x3B: 120, 0x3C: 99, 0x3D: 118, 0x3E: 96, 0x3F: 97, 0x40: 98, 0x41: 100, 0x42: 101, 0x43: 109, 0x44: 103, 0x45: 111,
        // Insert (Help), home, page up, forward delete, end, page down, arrows
        0x49: 114, 0x4A: 115, 0x4B: 116, 0x4C: 117, 0x4D: 119, 0x4E: 121, 0x4F: 124, 0x50: 123, 0x51: 125, 0x52: 126,
        // Keypad
        0x53: 71, 0x54: 75, 0x55: 67, 0x56: 78, 0x57: 69, 0x58: 76, 0x59: 83, 0x5A: 84, 0x5B: 85, 0x5C: 86, 0x5D: 87, 0x5E: 88,
        0x5F: 89, 0x60: 91, 0x61: 92, 0x62: 82, 0x63: 65, 0x67: 81,
        // The ISO key beside left shift
        0x64: 10,
        // F13 to F20
        0x68: 105, 0x69: 107, 0x6A: 113, 0x6B: 106, 0x6C: 64, 0x6D: 79, 0x6E: 80, 0x6F: 90,
        // Mute, volume up, volume down
        0x7F: 74, 0x80: 72, 0x81: 73,
        // Japanese keyboards: ro, yen, kana, eisu
        0x87: 94, 0x89: 93, 0x90: 104, 0x91: 102,
        // Modifiers: left control, shift, option, command; right control, shift, option, command
        0xE0: 59, 0xE1: 56, 0xE2: 58, 0xE3: 55, 0xE4: 62, 0xE5: 60, 0xE6: 61, 0xE7: 54,
    ]

    /// The virtual key code of a hardware key's HID usage, or nil for a key with none.
    public static func code(hid: Int) -> UInt16? { byHID[hid] }

    /// The code to send to a computer of kind `os`: the codes stay a Mac's whatever the computer is (its helper maps them), but the
    /// Command keys are the Control keys on a Windows or Linux computer, so ⌘C copies there.
    public static func code(hid: Int, os: ComputerOs?) -> UInt16? {
        guard let code = byHID[hid] else { return nil }
        guard os?.isPc == true else { return code }
        switch code {
        case 55: return 59
        case 54: return 62
        default: return code
        }
    }

    /// The modifiers held, as the input's `flags`: shift, control, option, command, in that order. For a Windows or Linux computer a held
    /// ⌘ is sent as control (once, with the real Control too).
    public static func flags(_ m: UIKeyModifierFlags, os: ComputerOs? = nil) -> [ScreenModifier] {
        let pc = os?.isPc == true
        var out: [ScreenModifier] = []
        if m.contains(.shift) { out.append(.shift) }
        if m.contains(.control) || (pc && m.contains(.command)) { out.append(.control) }
        if m.contains(.alternate) { out.append(.option) }
        if m.contains(.command) && !pc { out.append(.command) }
        return out
    }
}
