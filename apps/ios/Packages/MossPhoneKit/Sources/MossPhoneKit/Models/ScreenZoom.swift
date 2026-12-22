import CoreGraphics

/// How large the watched screen is drawn, and which part of it is seen. At first it fits; two fingers make it larger, up to six times, and move it. While it is
/// larger than the room for it, it moves with the pointer, so the pointer is never lost. Everything is in the points of the room the picture has.
public struct ScreenZoom: Equatable, Sendable {
    public static let most: CGFloat = 6
    public private(set) var scale: CGFloat = 1
    /// Where the picture's top left corner is in the room.
    public private(set) var origin: CGPoint = .zero
    /// The room now, and the picture's size in it at `scale` 1.
    public private(set) var room: CGSize = .zero
    public private(set) var fit: CGSize = .zero
    /// The tallest the room was at this width: the keyboard takes a part of it, and the picture then keeps its size and moves instead.
    private var tall: CGFloat = 0

    public init() {}

    /// The picture's size as it is drawn.
    public var size: CGSize { CGSize(width: fit.width * scale, height: fit.height * scale) }
    /// It is larger than the room, so only a part is seen.
    public var isPart: Bool { size.width > room.width + 0.5 || size.height > room.height + 0.5 }

    public mutating func lay(room: CGSize, display: CGSize) {
        guard room.width > 0, room.height > 0, display.width > 0, display.height > 0 else { return }
        tall = room.width == self.room.width ? max(tall, room.height) : room.height
        // What was in the middle stays there.
        let middle = size.width > 0 && size.height > 0 ? CGPoint(x: (self.room.width / 2 - origin.x) / size.width, y: (self.room.height / 2 - origin.y) / size.height) : CGPoint(x: 0.5, y: 0.5)
        self.room = room
        let k = min(room.width / display.width, tall / display.height)
        fit = CGSize(width: display.width * k, height: display.height * k)
        origin = CGPoint(x: room.width / 2 - middle.x * size.width, y: room.height / 2 - middle.y * size.height)
        keepInRoom()
    }

    /// Two fingers: larger or smaller by `factor` around `point` of the room, and moved by `by`.
    public mutating func pinch(_ factor: CGFloat, around point: CGPoint, by d: CGVector) {
        guard factor.isFinite, factor > 0, size.width > 0 else { return }
        let next = min(max(scale * factor, 1), Self.most), k = next / scale
        origin = CGPoint(x: point.x - (point.x - origin.x) * k + d.dx, y: point.y - (point.y - origin.y) * k + d.dy)
        scale = next
        keepInRoom()
    }

    /// The pointer moved, to this point of the display: the picture moves so that it stays well inside the room.
    public mutating func follow(_ pointer: CGPoint, display: CGSize) {
        guard isPart, let p = ScreenGeometry.surfacePoint(pointer, in: size, display: display) else { return }
        func moved(_ at: CGFloat, _ start: CGFloat, _ length: CGFloat) -> CGFloat {
            let edge = min(length * 0.2, 80), seen = start + at
            return seen < edge ? start + edge - seen : seen > length - edge ? start - (seen - (length - edge)) : start
        }
        origin = CGPoint(x: moved(p.x, origin.x, room.width), y: moved(p.y, origin.y, room.height))
        keepInRoom()
    }

    /// No empty room beside a picture that could fill it; one smaller than the room is in the middle.
    private mutating func keepInRoom() {
        func kept(_ start: CGFloat, _ length: CGFloat, _ room: CGFloat) -> CGFloat { length <= room ? (room - length) / 2 : min(0, max(room - length, start)) }
        origin = CGPoint(x: kept(origin.x, size.width, room.width), y: kept(origin.y, size.height, room.height))
    }

    /// A touch in the room, as one on the picture (which `size` is the surface of).
    public func onPicture(_ g: ScreenGesture) -> ScreenGesture {
        func at(_ p: CGPoint) -> CGPoint { CGPoint(x: p.x - origin.x, y: p.y - origin.y) }
        switch g {
        case .tap(let p): return .tap(at(p))
        case .twoFingerTap(let p): return .twoFingerTap(at(p))
        case .pan(let phase, let p, let d): return .pan(phase, at: at(p), delta: d)
        case .press(let phase, let p, let d): return .press(phase, at: at(p), delta: d)
        case .scroll(let p, let d): return .scroll(at: at(p), delta: d)
        case .hover(let p): return .hover(at(p))
        case .pointerDown(let p, let b): return .pointerDown(at(p), b)
        case .pointerUp(let p, let b): return .pointerUp(at(p), b)
        case .cancelled: return .cancelled
        }
    }
}
