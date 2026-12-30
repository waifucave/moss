import Foundation
import AppKit
import CoreGraphics

/// Turns the engine's `input` messages into CGEvents. Coordinates are global display points, top-left origin.
///   {"kind":"move","x":,"y":}                       {"kind":"down"|"up","button":"left"|"right"|"middle","x":,"y":,"clicks":1}
///   {"kind":"wheel","dx":,"dy":}   (pixels)         {"kind":"keyDown"|"keyUp","code":,"flags":["shift","control","option","command"]}
///   {"kind":"text","text":"…"}     (Unicode typing)
public final class InputInjector {
    private let source = CGEventSource(stateID: .hidSystemState)
    private let lock = NSLock()
    private var heldButtons = Set<String>()
    private var heldKeys: [Int: CGEventFlags] = [:]
    private var lastPoint = CGPoint.zero

    /// Where a made event goes. Left nil, it is posted to the system; a test sets it to see what would have been posted.
    public var sink: ((CGEvent) -> Void)?

    public init() {}

    /// Nil when it worked, otherwise the reason it did not.
    public func handle(_ m: [String: Any]) -> String? {
        lock.lock(); defer { lock.unlock() }
        guard let kind = m["kind"] as? String else { return "input needs a kind" }
        func num(_ k: String) -> Double? { JSONWire.number(m[k]) }
        switch kind {
        case "move":
            guard let x = num("x"), let y = num("y") else { return "move needs x and y" }
            let p = CGPoint(x: x, y: y)
            lastPoint = p
            let (type, button): (CGEventType, CGMouseButton) =
                heldButtons.contains("left") ? (.leftMouseDragged, .left)
                : heldButtons.contains("right") ? (.rightMouseDragged, .right)
                : heldButtons.contains("middle") ? (.otherMouseDragged, .center) : (.mouseMoved, .left)
            return pointer(CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: p, mouseButton: button))
        case "down", "up":
            let name = (m["button"] as? String) ?? "left"
            let p = CGPoint(x: num("x") ?? lastPoint.x, y: num("y") ?? lastPoint.y)
            lastPoint = p
            let down = kind == "down"
            let type: CGEventType, button: CGMouseButton
            switch name {
            case "right": type = down ? .rightMouseDown : .rightMouseUp; button = .right
            case "middle": type = down ? .otherMouseDown : .otherMouseUp; button = .center
            case "left": type = down ? .leftMouseDown : .leftMouseUp; button = .left
            default: return "unknown button \(name)"
            }
            if down { heldButtons.insert(name) } else { heldButtons.remove(name) }
            let e = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: p, mouseButton: button)
            e?.setIntegerValueField(.mouseEventClickState, value: Int64(num("clicks") ?? 1))
            return pointer(e)
        case "wheel":
            let dx = Int32(num("dx") ?? 0), dy = Int32(num("dy") ?? 0)
            return pointer(CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2, wheel1: dy, wheel2: dx, wheel3: 0))
        case "keyDown", "keyUp":
            guard let code = num("code") else { return "key needs a code" }
            let down = kind == "keyDown", key = Int(code)
            var with = flags(m["flags"])
            if down { heldKeys[key] = with } else { heldKeys[key] = nil }
            // A modifier's own key that goes up is no longer held, whatever the message says, unless its other side is.
            if !down, let own = Self.modifierKeys[key], !heldModifiers.contains(own) { with.remove(own) }
            let e = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(code), keyDown: down)
            e?.flags = with
            if let why = post(e) { return why }
            return down || Self.modifierKeys[key] != nil ? nil : letGo(of: with)
        case "text":
            guard let text = m["text"] as? String else { return "text needs text" }
            let units = Array(text.utf16)
            var i = 0
            while i < units.count {
                var chunk = Array(units[i..<min(i + 16, units.count)])
                i += 16
                for down in [true, false] {
                    guard let e = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down) else { return "could not make a key event" }
                    e.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: &chunk)
                    e.post(tap: .cghidEventTap)
                }
            }
            return nil
        default:
            return "unknown input kind \(kind)"
        }
    }

    /// What is held down by what this injector posted: buttons (with where the pointer is) and keys (with their modifier flags).
    public func held() -> (buttons: [String], keys: [Int]) {
        lock.lock(); defer { lock.unlock() }
        return (heldButtons.sorted(), heldKeys.keys.sorted())
    }

    /// Lets go of everything this injector holds down: the engine that held it is gone (its stream ended, or it died), and a button or
    /// key held for a person who is no longer there would otherwise stay down on this computer.
    /// Returns the reasons any release could not be made (empty when everything held was let go and its up was handed on).
    @discardableResult
    public func releaseAll() -> [String] {
        let (buttons, keys, point, flagsOf): ([String], [Int], CGPoint, [Int: CGEventFlags]) = {
            lock.lock(); defer { lock.unlock() }
            return (heldButtons.sorted(), heldKeys.keys.sorted(), lastPoint, heldKeys)
        }()
        var failed: [String] = []
        for b in buttons { if let why = handle(["kind": "up", "button": b, "x": point.x, "y": point.y, "clicks": 1]) { failed.append(why) } }
        for k in keys {
            let names = ["shift": CGEventFlags.maskShift, "control": .maskControl, "option": .maskAlternate, "command": .maskCommand]
                .filter { flagsOf[k]?.contains($0.value) == true }.map { $0.key }
            if let why = handle(["kind": "keyUp", "code": k, "flags": names]) { failed.append(why) }
        }
        return failed
    }

    /// The modifiers' own keys, both sides.
    private static let modifierKeys: [Int: CGEventFlags] = [56: .maskShift, 60: .maskShift, 59: .maskControl, 62: .maskControl,
                                                            58: .maskAlternate, 61: .maskAlternate, 55: .maskCommand, 54: .maskCommand]

    /// The modifiers whose own keys are down.
    private var heldModifiers: CGEventFlags { heldKeys.keys.reduce(into: []) { if let own = Self.modifierKeys[$1] { $0.insert(own) } } }

    /// The system takes a key's flags for held modifiers until it hears otherwise, and every click after Control-Up would be a secondary one:
    /// those whose own keys aren't down are let go of with the key they came with.
    private func letGo(of flags: CGEventFlags) -> String? {
        let held = heldModifiers
        var left = flags.union(held)
        for (key, own) in [(56, CGEventFlags.maskShift), (59, .maskControl), (58, .maskAlternate), (55, .maskCommand)] where flags.contains(own) && !held.contains(own) {
            left.remove(own)
            let e = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(key), keyDown: false)
            e?.type = .flagsChanged
            e?.flags = left
            if let why = post(e) { return why }
        }
        return nil
    }

    /// A pointer's event has the modifiers held here and no others.
    private func pointer(_ e: CGEvent?) -> String? {
        e?.flags = heldModifiers
        return post(e)
    }

    private func post(_ e: CGEvent?) -> String? {
        guard let e = e else { return "could not make the event" }
        if let sink = sink { sink(e) } else { e.post(tap: .cghidEventTap) }
        return nil
    }

    private func flags(_ v: Any?) -> CGEventFlags {
        var f: CGEventFlags = []
        for name in (v as? [String]) ?? [] {
            switch name {
            case "shift": f.insert(.maskShift)
            case "control": f.insert(.maskControl)
            case "option": f.insert(.maskAlternate)
            case "command": f.insert(.maskCommand)
            default: break
            }
        }
        return f
    }
}

public struct DisplayInfo {
    public let id: UInt32
    public let x: Double
    public let y: Double
    public let width: Double
    public let height: Double
    public let pixelWidth: Int
    public let pixelHeight: Int
    public let scale: Double
    public let main: Bool

    public var json: [String: Any] {
        ["id": id, "x": x, "y": y, "width": width, "height": height, "pixelWidth": pixelWidth,
         "pixelHeight": pixelHeight, "scale": scale, "main": main]
    }

    /// The display's own pixels. `CGDisplayPixelsWide` answers a Retina display's points, so the mode is asked.
    static func pixels(_ id: CGDirectDisplayID) -> (width: Int, height: Int) {
        guard let mode = CGDisplayCopyDisplayMode(id), mode.pixelWidth > 0, mode.pixelHeight > 0 else { return (CGDisplayPixelsWide(id), CGDisplayPixelsHigh(id)) }
        // A turned display's mode is the panel's own; the picture is as it stands.
        let b = CGDisplayBounds(id)
        return (b.width < b.height) == (mode.pixelWidth < mode.pixelHeight) ? (mode.pixelWidth, mode.pixelHeight) : (mode.pixelHeight, mode.pixelWidth)
    }

    public static func list() -> [DisplayInfo] {
        var n: UInt32 = 0
        CGGetActiveDisplayList(0, nil, &n)
        var ids = [CGDirectDisplayID](repeating: 0, count: Int(n))
        CGGetActiveDisplayList(n, &ids, &n)
        return ids.prefix(Int(n)).map { id in
            let b = CGDisplayBounds(id)
            let (pw, ph) = pixels(id)
            return DisplayInfo(id: id, x: Double(b.minX), y: Double(b.minY), width: Double(b.width), height: Double(b.height),
                               pixelWidth: pw, pixelHeight: ph, scale: b.width > 0 ? Double(pw) / Double(b.width) : 1,
                               main: id == CGMainDisplayID())
        }
    }
}

/// A pointer as it is drawn on this Mac: its picture at its own size, one pixel a point, and a sharp one with two.
public struct CursorPicture {
    /// The size and the hot spot in points, the person's larger pointer (Accessibility, Display) included.
    public let width: Int, height: Int
    public let hotspotX: Double, hotspotY: Double
    public let png: [UInt8]
    public let sharp: [UInt8]
    public static let sharpScale = 2

    /// A cursor's image holds several versions of itself, up to ten times its size; the size in points is the image's own.
    public init?(image: NSImage, hotSpot: NSPoint, larger: Double = 1) {
        let k = max(1, min(4, larger.isFinite ? larger : 1))
        let w = Int((image.size.width * k).rounded()), h = Int((image.size.height * k).rounded())
        guard w > 0, h > 0, w <= 512, h <= 512, let one = CursorPicture.png(image, w, h), let two = CursorPicture.png(image, w * 2, h * 2) else { return nil }
        width = w; height = h
        hotspotX = hotSpot.x * k; hotspotY = hotSpot.y * k
        png = one; sharp = two
    }

    /// The version that has at least that many pixels, or the largest, drawn at exactly that size.
    private static func png(_ image: NSImage, _ w: Int, _ h: Int) -> [UInt8]? {
        let versions = image.representations.sorted { $0.pixelsWide < $1.pixelsWide }
        guard let v = versions.first(where: { $0.pixelsWide >= w }) ?? versions.last,
              let out = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: w, pixelsHigh: h, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                                         colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0), let c = NSGraphicsContext(bitmapImageRep: out) else { return nil }
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = c
        c.imageInterpolation = .high
        v.draw(in: NSRect(x: 0, y: 0, width: w, height: h))
        NSGraphicsContext.restoreGraphicsState()
        return out.representation(using: .png, properties: [:]).map { [UInt8]($0) }
    }

    /// A name for the shape by what it looks like: several of macOS's shapes have one size and one hot spot (the open and the closed hand).
    public static func id(image: NSImage, hotSpot: NSPoint, larger: Double) -> String {
        var hash: UInt64 = 0xcbf29ce484222325
        if let small = image.representations.min(by: { $0.pixelsWide < $1.pixelsWide }) as? NSBitmapImageRep, let p = small.bitmapData {
            for i in 0..<min(small.bytesPerPlane, 1 << 16) { hash = (hash ^ UInt64(p[i])) &* 0x100000001b3 }
        }
        return "c\(Int(image.size.width))x\(Int(image.size.height))h\(Int(hotSpot.x)),\(Int(hotSpot.y))k\(Int((larger * 100).rounded()))-\(String(hash, radix: 16))"
    }

    /// How much larger the person has their pointer, 1 to 4; macOS draws it so, and gives the plain size to a program that asks.
    public static func larger() -> Double {
        let v = CFPreferencesCopyAppValue("mouseDriverCursorSize" as CFString, "com.apple.universalaccess" as CFString) as? Double ?? 1
        return max(1, min(4, v))
    }
}

/// Reads the real cursor (position and shape) at the caller's pace. A shape's picture is offered once per shape.
public final class CursorTracker {
    public struct Shape {
        public let id: String
        public let picture: CursorPicture
    }
    private var lastX = Double.nan
    private var lastY = Double.nan
    private var lastShape = ""
    private var seen = Set<String>()
    private var larger = 1.0
    private var polls = 0

    public init() {}

    /// Call on the main thread. The move is nil when nothing changed; the shape is non-nil the first time it is seen.
    public func poll() -> (move: (x: Double, y: Double, shapeId: String)?, newShape: Shape?) {
        let loc = CGEvent(source: nil)?.location ?? .zero
        var id = "unknown"
        var shape: Shape? = nil
        // The person's own setting, looked at every two seconds or so.
        if polls % 60 == 0 { larger = CursorPicture.larger() }
        polls += 1
        if let c = NSCursor.currentSystem {
            let image = c.image, hot = c.hotSpot
            id = CursorPicture.id(image: image, hotSpot: hot, larger: larger)
            if !seen.contains(id) {
                // One that gave no picture is tried again with the next look.
                if let p = CursorPicture(image: image, hotSpot: hot, larger: larger) {
                    seen.insert(id)
                    shape = Shape(id: id, picture: p)
                }
            }
        }
        let x = Double(loc.x), y = Double(loc.y)
        var move: (x: Double, y: Double, shapeId: String)? = nil
        if x != lastX || y != lastY || id != lastShape { move = (x, y, id) }
        lastX = x; lastY = y; lastShape = id
        return (move, shape)
    }
}
