import SwiftUI

// Our own line icons for a session on the tab bar, using the same grid and stroke as the controls. The ordered file is
// `packages/plugin-sdk/src/ui/session-icons/session-icons.json`; the kit holds a byte-for-byte copy (a test checks it), and
// every client draws from it.

/// One icon of the set: SVG path data on a 24x24 grid, and circles.
public struct SessionIconDef: Decodable, Hashable, Sendable {
    public struct CircleDef: Decodable, Hashable, Sendable { public var cx: Double; public var cy: Double; public var r: Double }
    public var id: String
    public var paths: [String]
    public var circles: [CircleDef]?
}

struct SessionIconFile: Decodable { var version: Int; var icons: [SessionIconDef] }

public enum SessionIcons {
    /// The set, in the file's order (the default pick depends on this order).
    public static let all: [SessionIconDef] = {
        guard let url = Bundle.module.url(forResource: "session-icons", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let file = try? JSONDecoder().decode(SessionIconFile.self, from: data) else { return [] }
        return file.icons
    }()
    public static var ids: [String] { all.map(\.id) }
    public static func def(_ id: String) -> SessionIconDef? { all.first { $0.id == id } }
    public static func isKnown(_ id: String?) -> Bool { id.map { def($0) != nil } ?? false }

    /// FNV-1a over the UTF-8 bytes of the id, 32 bits (offset 2166136261, prime 16777619). Never Swift's per-process `hashValue`.
    public static func fnv1a32(_ text: String) -> UInt32 {
        var h: UInt32 = 2_166_136_261
        for b in text.utf8 { h ^= UInt32(b); h = h &* 16_777_619 }
        return h
    }

    /// The icon a session shows when it has none: `ids[fnv1a32(session id) % ids.count]`, in the file's order. The Android app uses the same rule.
    public static func defaultID(for session: String) -> String {
        guard !all.isEmpty else { return "terminal" }
        return all[Int(fnv1a32(session) % UInt32(all.count))].id
    }
    /// What a session draws: its own icon when the set has it, else the default pick (an id the set doesn't know falls back).
    public static func shown(icon: String?, session: String) -> String {
        if let icon, isKnown(icon) { return icon }
        return defaultID(for: session)
    }

    private static let paths: [String: Path] = {
        var out: [String: Path] = [:]
        for d in all {
            var p = Path()
            for s in d.paths { if let sub = try? SVGPath.path(s) { p.addPath(sub) } }
            for c in d.circles ?? [] { p.addEllipse(in: CGRect(x: c.cx - c.r, y: c.cy - c.r, width: 2 * c.r, height: 2 * c.r)) }
            out[d.id] = p
        }
        return out
    }()
    /// The icon's lines in the 24x24 grid.
    public static func path(for id: String) -> Path { paths[id] ?? Path() }
}

/// The icon's outline, scaled from the 24x24 grid into the rect it is given.
public struct SessionIconShape: Shape {
    public let id: String
    public init(id: String) { self.id = id }
    public func path(in rect: CGRect) -> Path {
        let s = min(rect.width, rect.height) / MossIcon.gridSize
        let half = MossIcon.gridSize * s / 2
        let t = CGAffineTransform(translationX: rect.midX - half, y: rect.midY - half).scaledBy(x: s, y: s)
        return SessionIcons.path(for: id).applying(t)
    }
}

/// A session's icon, drawn with the kit's stroke and round caps and joins.
public struct SessionIconView: View {
    let id: String
    let size: CGFloat
    public init(id: String, size: CGFloat = 26) { self.id = id; self.size = size }
    public var body: some View {
        SessionIconShape(id: id)
            .stroke(style: StrokeStyle(lineWidth: MossIcon.stroke * size / MossIcon.gridSize, lineCap: .round, lineJoin: .round))
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }
}

// MARK: SVG path data

/// A small reader of SVG path data (`d`): M L H V C S Q A Z, absolute and relative, in absolute commands. Arcs become cubic curves.
public enum SVGPath {
    public enum Command: Equatable {
        case move(CGPoint)
        case line(CGPoint)
        case cubic(c1: CGPoint, c2: CGPoint, to: CGPoint)
        case quad(c: CGPoint, to: CGPoint)
        case close
    }
    public struct ParseError: Error, Equatable { public var message: String }

    public static func path(_ d: String) throws -> Path {
        var p = Path()
        for c in try parse(d) {
            switch c {
            case .move(let a): p.move(to: a)
            case .line(let a): p.addLine(to: a)
            case .cubic(let c1, let c2, let to): p.addCurve(to: to, control1: c1, control2: c2)
            case .quad(let c, let to): p.addQuadCurve(to: to, control: c)
            case .close: p.closeSubpath()
            }
        }
        return p
    }

    private struct Reader {
        let chars: [Character]
        var i = 0
        init(_ s: String) { chars = Array(s) }
        var atEnd: Bool { i >= chars.count }
        var peek: Character? { i < chars.count ? chars[i] : nil }
        mutating func skip() { while let c = peek, c == " " || c == "," || c == "\n" || c == "\t" || c == "\r" { i += 1 } }
        mutating func number() throws -> Double {
            skip()
            let start = i
            if let c = peek, c == "-" || c == "+" { i += 1 }
            var digits = 0
            while let c = peek, c.isASCII, c.isNumber { i += 1; digits += 1 }
            if peek == "." { i += 1; while let c = peek, c.isASCII, c.isNumber { i += 1; digits += 1 } }
            guard digits > 0 else { throw ParseError(message: "a number was expected at \(start)") }
            if let c = peek, c == "e" || c == "E" {
                var j = i + 1
                if j < chars.count, chars[j] == "-" || chars[j] == "+" { j += 1 }
                if j < chars.count, chars[j].isASCII, chars[j].isNumber {
                    while j < chars.count, chars[j].isASCII, chars[j].isNumber { j += 1 }
                    i = j
                }
            }
            guard let v = Double(String(chars[start..<i])), v.isFinite else { throw ParseError(message: "not a finite number at \(start)") }
            return v
        }
        /// An arc's flag: one character, 0 or 1 (it may touch the next number).
        mutating func flag() throws -> Bool {
            skip()
            guard let c = peek, c == "0" || c == "1" else { throw ParseError(message: "a flag (0 or 1) was expected at \(i)") }
            i += 1
            return c == "1"
        }
    }

    public static func parse(_ d: String) throws -> [Command] {
        var r = Reader(d)
        var out: [Command] = []
        var cur = CGPoint.zero, start = CGPoint.zero
        var lastCubic: CGPoint?
        var op: Character?
        while true {
            r.skip()
            if r.atEnd { break }
            if let c = r.peek, c.isLetter { op = c; r.i += 1 }
            else if op == nil { throw ParseError(message: "numbers with no command at \(r.i)") }
            guard let o = op else { break }
            if out.isEmpty, o != "M", o != "m" { throw ParseError(message: "a path starts with M") }
            let rel = o.isLowercase
            func pt(_ x: Double, _ y: Double) -> CGPoint { rel ? CGPoint(x: cur.x + x, y: cur.y + y) : CGPoint(x: x, y: y) }
            var cubicEnd: CGPoint?
            switch o {
            case "M", "m":
                let p = pt(try r.number(), try r.number())
                out.append(.move(p)); cur = p; start = p
                op = rel ? "l" : "L"            // more pairs after a move are lines
            case "L", "l":
                let p = pt(try r.number(), try r.number())
                out.append(.line(p)); cur = p
            case "H", "h":
                let x = try r.number()
                let p = CGPoint(x: rel ? cur.x + x : x, y: cur.y)
                out.append(.line(p)); cur = p
            case "V", "v":
                let y = try r.number()
                let p = CGPoint(x: cur.x, y: rel ? cur.y + y : y)
                out.append(.line(p)); cur = p
            case "C", "c":
                let c1 = pt(try r.number(), try r.number()), c2 = pt(try r.number(), try r.number()), p = pt(try r.number(), try r.number())
                out.append(.cubic(c1: c1, c2: c2, to: p)); cubicEnd = c2; cur = p
            case "S", "s":
                let c1 = lastCubic.map { CGPoint(x: 2 * cur.x - $0.x, y: 2 * cur.y - $0.y) } ?? cur
                let c2 = pt(try r.number(), try r.number()), p = pt(try r.number(), try r.number())
                out.append(.cubic(c1: c1, c2: c2, to: p)); cubicEnd = c2; cur = p
            case "Q", "q":
                let c = pt(try r.number(), try r.number()), p = pt(try r.number(), try r.number())
                out.append(.quad(c: c, to: p)); cur = p
            case "A", "a":
                let rx = try r.number(), ry = try r.number(), rot = try r.number()
                let large = try r.flag(), sweep = try r.flag()
                let p = pt(try r.number(), try r.number())
                out += arc(from: cur, rx: rx, ry: ry, rotation: rot, large: large, sweep: sweep, to: p)
                cur = p
            case "Z", "z":
                out.append(.close); cur = start; op = nil
            default:
                throw ParseError(message: "unknown command \(o)")
            }
            lastCubic = cubicEnd
        }
        return out
    }

    /// An arc as cubic curves (the endpoint form of SVG's arc, in its own implementation notes, F.6.5).
    static func arc(from p0: CGPoint, rx rx0: Double, ry ry0: Double, rotation: Double, large: Bool, sweep: Bool, to p1: CGPoint) -> [Command] {
        if p0 == p1 { return [] }
        guard [p0.x, p0.y, p1.x, p1.y, rx0, ry0, rotation].allSatisfy(\.isFinite) else { return [.line(p1)] }
        var rx = Swift.abs(rx0), ry = Swift.abs(ry0)
        if rx == 0 || ry == 0 { return [.line(p1)] }
        let phi = rotation * Double.pi / 180
        let cosP = cos(phi), sinP = sin(phi)
        let dx2 = (p0.x - p1.x) / 2, dy2 = (p0.y - p1.y) / 2
        let x1p = cosP * dx2 + sinP * dy2, y1p = -sinP * dx2 + cosP * dy2
        let lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry)
        if lambda > 1 { let s = lambda.squareRoot(); rx *= s; ry *= s }
        let num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p
        let den = rx * rx * y1p * y1p + ry * ry * x1p * x1p
        let coef = (large == sweep ? -1.0 : 1.0) * max(0, num / den).squareRoot()
        let cxp = coef * rx * y1p / ry, cyp = coef * -(ry * x1p / rx)
        let cx = cosP * cxp - sinP * cyp + (p0.x + p1.x) / 2
        let cy = sinP * cxp + cosP * cyp + (p0.y + p1.y) / 2
        let t1 = atan2((y1p - cyp) / ry, (x1p - cxp) / rx)
        let t2 = atan2((-y1p - cyp) / ry, (-x1p - cxp) / rx)
        var dt = t2 - t1
        if sweep, dt < 0 { dt += 2 * Double.pi } else if !sweep, dt > 0 { dt -= 2 * Double.pi }
        // A radius that overflows leaves nothing to measure: a straight line to the end.
        guard dt.isFinite, cx.isFinite, cy.isFinite else { return [.line(p1)] }
        let n = max(1, Int((Swift.abs(dt) / (Double.pi / 2)).rounded(.up)))
        let delta = dt / Double(n)
        let k = 4.0 / 3.0 * tan(delta / 4)
        func point(_ a: Double) -> CGPoint {
            CGPoint(x: cx + rx * cos(a) * cosP - ry * sin(a) * sinP, y: cy + rx * cos(a) * sinP + ry * sin(a) * cosP)
        }
        func slope(_ a: Double) -> CGPoint {
            CGPoint(x: -rx * sin(a) * cosP - ry * cos(a) * sinP, y: -rx * sin(a) * sinP + ry * cos(a) * cosP)
        }
        var out: [Command] = []
        for i in 0..<n {
            let a1 = t1 + Double(i) * delta, a2 = a1 + delta
            let s1 = point(a1), s2 = point(a2), d1 = slope(a1), d2 = slope(a2)
            out.append(.cubic(c1: CGPoint(x: s1.x + k * d1.x, y: s1.y + k * d1.y),
                              c2: CGPoint(x: s2.x - k * d2.x, y: s2.y - k * d2.y),
                              to: i == n - 1 ? p1 : s2))
        }
        return out
    }
}
