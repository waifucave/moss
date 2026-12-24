import SwiftUI

/// The corner of a message and of what stands beside it. Apple's continuous corner needs 1.528 times its radius on each side; a message of
/// one line hasn't got that, and there the system draws a half circle. So a low one gets a corner of our own that takes the room there is and
/// stays a little square: one line and many are of one family. The Mac's is the same (`corners.ts`).
struct BubbleShape: InsettableShape {
    var radius: CGFloat
    var inset: CGFloat
    /// How far a continuous corner reaches along its side, how deep it is at its middle, and how square one is at least that has too little
    /// room (1 is round, 1.7 as the continuous one).
    private nonisolated static let reaches = 1.528, deep = 1 - 0.5.squareRoot(), least = 1.35

    nonisolated init(radius: CGFloat = 24, inset: CGFloat = 0) { self.radius = radius; self.inset = inset }
    nonisolated func inset(by amount: CGFloat) -> BubbleShape { BubbleShape(radius: radius, inset: inset + amount) }

    nonisolated func path(in whole: CGRect) -> Path {
        let full = radius * Self.reaches, room = min(whole.width, whole.height) / 2
        let rect = whole.insetBy(dx: inset, dy: inset)
        guard rect.width > 0, rect.height > 0 else { return Path() }
        if room >= full { return RoundedRectangle(cornerRadius: max(0, radius - inset), style: .continuous).path(in: rect) }
        let reach = max(0.5, room - inset), depth = min(Self.deep, Self.deep * radius / max(1, room))
        let power = pow(2, max(Self.least, log2(log(2) / -log(1 - depth))))
        // A quarter of |x|^n + |y|^n = 1, from the side to the top.
        let steps = 28
        let quarter = (0...steps).map { i -> CGPoint in
            let a = Double(i) / Double(steps) * .pi / 2
            return CGPoint(x: reach * (1 - pow(cos(a), 2 / power)), y: reach * (1 - pow(sin(a), 2 / power)))
        }
        var path = Path()
        path.move(to: CGPoint(x: rect.minX + quarter[0].x, y: rect.minY + quarter[0].y))
        for p in quarter { path.addLine(to: CGPoint(x: rect.minX + p.x, y: rect.minY + p.y)) }
        for p in quarter.reversed() { path.addLine(to: CGPoint(x: rect.maxX - p.x, y: rect.minY + p.y)) }
        for p in quarter { path.addLine(to: CGPoint(x: rect.maxX - p.x, y: rect.maxY - p.y)) }
        for p in quarter.reversed() { path.addLine(to: CGPoint(x: rect.minX + p.x, y: rect.maxY - p.y)) }
        path.closeSubpath()
        return path
    }
}
