import AppKit
import CoreVideo
import VideoToolbox

// Made-up screen content, drawn the same way in every run: code being scrolled, a window being dragged, a web page with pictures being scrolled, a game
// with much motion, and pages that are replaced by another and then stand still.

/// A fixed sequence, so that two runs draw the same.
struct Dice {
    var s: UInt64
    init(_ seed: UInt64) { s = seed &* 0x9E37_79B9_7F4A_7C15 | 1 }
    mutating func next() -> UInt64 { s ^= s << 13; s ^= s >> 7; s ^= s << 17; return s }
    mutating func below(_ n: Int) -> Int { Int(next() >> 1) % n }
    mutating func unit() -> Double { Double(next() >> 11) / Double(1 << 53) }
}

final class Bitmap {
    let w: Int, h: Int, stride: Int
    let data: UnsafeMutablePointer<UInt8>
    let ctx: CGContext
    private let owned: Bool

    init(_ w: Int, _ h: Int) {
        self.w = w; self.h = h; stride = w * 4; owned = true
        data = .allocate(capacity: stride * h)
        data.initialize(repeating: 0, count: stride * h)
        ctx = Bitmap.context(data, w, h, stride)
    }
    /// Over a pixel buffer's memory, which the caller keeps locked.
    init(over pb: CVPixelBuffer) {
        w = CVPixelBufferGetWidth(pb); h = CVPixelBufferGetHeight(pb); stride = CVPixelBufferGetBytesPerRow(pb); owned = false
        data = CVPixelBufferGetBaseAddress(pb)!.assumingMemoryBound(to: UInt8.self)
        ctx = Bitmap.context(data, w, h, stride)
    }
    deinit { if owned { data.deallocate() } }

    private static func context(_ p: UnsafeMutablePointer<UInt8>, _ w: Int, _ h: Int, _ stride: Int) -> CGContext {
        let c = CGContext(data: p, width: w, height: h, bitsPerComponent: 8, bytesPerRow: stride, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                          bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)!
        // Top-left origin.
        c.translateBy(x: 0, y: CGFloat(h)); c.scaleBy(x: 1, y: -1)
        return c
    }

    func fill(_ r: CGRect, _ c: NSColor) { ctx.setFillColor(c.cgColor); ctx.fill(r) }

    func text(_ s: NSAttributedString, x: CGFloat, y: CGFloat, width: CGFloat = 100_000) {
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: true)
        s.draw(with: CGRect(x: x, y: y, width: width, height: 100_000), options: [.usesLineFragmentOrigin])
        NSGraphicsContext.restoreGraphicsState()
    }

    /// An image upright, although the context is flipped.
    func draw(_ i: CGImage, in r: CGRect) {
        ctx.saveGState()
        ctx.translateBy(x: r.minX, y: r.maxY); ctx.scaleBy(x: 1, y: -1)
        ctx.draw(i, in: CGRect(x: 0, y: 0, width: r.width, height: r.height))
        ctx.restoreGState()
    }

    /// Whole rows of `src` from `fromY`, to `x`,`y` here.
    func copy(_ src: Bitmap, fromY: Int, rows: Int, toX x: Int, toY y: Int) {
        for r in 0..<rows where y + r >= 0 && y + r < h && fromY + r < src.h {
            memcpy(data + (y + r) * stride + x * 4, src.data + (fromY + r) * src.stride, min(src.w, w - x) * 4)
        }
    }
}

func color(_ hex: Int) -> NSColor { NSColor(srgbRed: CGFloat((hex >> 16) & 255) / 255, green: CGFloat((hex >> 8) & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: 1) }

enum Words {
    static let plain = ["session", "picture", "window", "stream", "bridge", "garden", "morning", "update", "server", "kernel", "letter", "travel", "market", "simple", "winter", "silver", "travelled", "between", "another", "nothing", "because", "the", "a", "of", "and", "to", "in", "is", "it", "that", "with", "for", "was", "on", "as", "at", "by", "from", "this", "were", "which", "there", "older", "light", "small", "paper", "round", "mountain", "harbour", "quiet"]
    static func sentence(_ d: inout Dice, _ n: Int) -> String {
        var w = (0..<n).map { _ in plain[d.below(plain.count)] }
        w[0] = w[0].capitalized
        return w.joined(separator: " ") + "."
    }
}

/// Pictures as a camera gives them: soft shapes with fine detail over them.
func photo(_ w: Int, _ h: Int, seed: UInt64) -> Bitmap {
    let b = Bitmap(w, h)
    var d = Dice(seed)
    let n = 64
    let grid = (0..<3).map { _ in (0..<(n * n)).map { _ in Float(d.unit()) } }
    let tint = (0..<3).map { _ in Float(0.35 + 0.5 * d.unit()) }
    DispatchQueue.concurrentPerform(iterations: h) { y in
        for x in 0..<w {
            for c in 0..<3 {
                var v: Float = 0, amp: Float = 0.5, size = Float(max(w, h)) / 3
                for _ in 0..<7 {
                    let fx = Float(x) / size, fy = Float(y) / size
                    let ix = Int(fx), iy = Int(fy)
                    let tx = fx - Float(ix), ty = fy - Float(iy)
                    let sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty)
                    let g = grid[c]
                    let a = g[(iy % n) * n + ix % n], b2 = g[(iy % n) * n + (ix + 1) % n], e = g[((iy + 1) % n) * n + ix % n], f = g[((iy + 1) % n) * n + (ix + 1) % n]
                    v += amp * ((a * (1 - sx) + b2 * sx) * (1 - sy) + (e * (1 - sx) + f * sx) * sy)
                    amp *= 0.55; size = max(1.5, size / 2.3)
                }
                b.data[y * b.stride + x * 4 + c] = UInt8(max(0, min(255, (v - 0.1) * 255 * (0.6 + tint[c]))))
            }
            b.data[y * b.stride + x * 4 + 3] = 255
        }
    }
    return b
}

protocol Scene: AnyObject {
    var name: String { get }
    var frames: Int { get }
    /// Where small text stands the whole time, in the picture's pixels (for the closer measures and the printed crops).
    var text: CGRect { get }
    func draw(_ i: Int, _ b: Bitmap)
}

let fullW = 3024, fullH = 1964

/// The pages a scroll shows a part of.
enum Pages {
    static func code(_ lines: Int, width: Int, seed: UInt64) -> Bitmap {
        let line = 36
        let b = Bitmap(width, lines * line)
        b.fill(CGRect(x: 0, y: 0, width: width, height: lines * line), color(0x1F1F1F))
        var d = Dice(seed)
        let font = NSFont(name: "Menlo", size: 24)!
        func t(_ s: String, _ c: Int) -> NSAttributedString { NSAttributedString(string: s, attributes: [.font: font, .foregroundColor: color(c)]) }
        let keys = ["const", "let", "return", "if", "for", "await", "export function", "import", "switch", "throw new"]
        var depth = 0
        for i in 0..<lines {
            let y = CGFloat(i * line) + 3
            b.text(t(String(format: "%5d", i + 1), 0x6E7681), x: 10, y: y)
            let s = NSMutableAttributedString(string: "")
            s.append(t(String(repeating: "  ", count: depth), 0xCCCCCC))
            switch d.below(7) {
            case 0: s.append(t("// " + Words.sentence(&d, 6 + d.below(9)), 0x6A9955))
            case 1: if depth > 0 { depth -= 1 }; s.append(t("}", 0xFFD700))
            case 2:
                s.append(t("if ", 0xC586C0)); s.append(t("(", 0xFFD700)); s.append(t(Words.plain[d.below(18)], 0x9CDCFE)); s.append(t(" !== ", 0xD4D4D4))
                s.append(t("\(d.below(4096))", 0xB5CEA8)); s.append(t(") {", 0xFFD700)); depth = min(5, depth + 1)
            default:
                s.append(t(keys[d.below(keys.count)] + " ", 0x569CD6)); s.append(t(Words.plain[d.below(18)] + Words.plain[d.below(18)].capitalized, 0x4FC1FF))
                s.append(t(" = ", 0xD4D4D4)); s.append(t(Words.plain[d.below(18)], 0xDCDCAA)); s.append(t("(", 0xDA70D6))
                s.append(t("\"" + Words.plain[d.below(50)] + "-" + Words.plain[d.below(50)] + "\"", 0xCE9178)); s.append(t(", ", 0xD4D4D4))
                s.append(t("\(d.below(900) + 100)", 0xB5CEA8)); s.append(t(");", 0xDA70D6))
            }
            b.text(s, x: 120, y: y)
        }
        return b
    }

    static func web(_ height: Int, width: Int, seed: UInt64) -> Bitmap {
        let b = Bitmap(width, height)
        b.fill(CGRect(x: 0, y: 0, width: width, height: height), .white)
        var d = Dice(seed)
        let body = NSFont.systemFont(ofSize: 28), head = NSFont.systemFont(ofSize: 48, weight: .semibold), small = NSFont.systemFont(ofSize: 22)
        var y = 40, i = 0
        let left = width / 6, column = width * 2 / 3
        while y < height - 1000 {
            b.text(NSAttributedString(string: Words.sentence(&d, 6), attributes: [.font: head, .foregroundColor: color(0x202122)]), x: CGFloat(left), y: CGFloat(y)); y += 74
            b.text(NSAttributedString(string: Words.sentence(&d, 5) + "  12 March, 4 min", attributes: [.font: small, .foregroundColor: color(0x72777D)]), x: CGFloat(left), y: CGFloat(y)); y += 48
            let p = NSMutableAttributedString(string: "")
            for k in 0..<7 { p.append(NSAttributedString(string: Words.sentence(&d, 12 + d.below(10)) + " ", attributes: [.font: body, .foregroundColor: k == 3 ? color(0x3366CC) : color(0x202122)])) }
            b.text(p, x: CGFloat(left), y: CGFloat(y), width: CGFloat(column)); y += 270
            let ph = photo(column / 2 - 20, 460, seed: seed + UInt64(i)), ph2 = photo(column / 2 - 20, 460, seed: seed + 100 + UInt64(i))
            b.copy(ph, fromY: 0, rows: 460, toX: left, toY: y); b.copy(ph2, fromY: 0, rows: 460, toX: left + column / 2 + 20, toY: y)
            y += 500; i += 1
        }
        return b
    }

    /// An app's page: a list, a table of small figures, buttons.
    static func app(_ b: Bitmap, seed: UInt64, dark: Bool) {
        var d = Dice(seed)
        let back = dark ? color(0x1E1E1E) : color(0xFFFFFF), ink = dark ? color(0xDDDDDD) : color(0x1D1D1F), faint = dark ? color(0x8A8A8A) : color(0x86868B), side = dark ? color(0x2A2A2A) : color(0xF2F2F4)
        b.fill(CGRect(x: 0, y: 0, width: b.w, height: b.h), back)
        b.fill(CGRect(x: 0, y: 0, width: 620, height: b.h), side)
        for i in 0..<(b.h / 84) {
            b.text(NSAttributedString(string: Words.sentence(&d, 3), attributes: [.font: NSFont.systemFont(ofSize: 26, weight: .medium), .foregroundColor: ink]), x: 40, y: CGFloat(20 + i * 84))
            b.text(NSAttributedString(string: Words.sentence(&d, 5), attributes: [.font: NSFont.systemFont(ofSize: 20), .foregroundColor: faint]), x: 40, y: CGFloat(54 + i * 84))
        }
        for r in 0..<(b.h / 44) {
            if r % 2 == 0 { b.fill(CGRect(x: 660, y: r * 44, width: b.w - 700, height: 44), side) }
            for c in 0..<8 where 680 + c * 290 < b.w - 200 {
                let s = c == 0 ? Words.plain[d.below(50)].capitalized : "\(d.below(100_000)).\(d.below(90) + 10)"
                b.text(NSAttributedString(string: s, attributes: [.font: NSFont.monospacedDigitSystemFont(ofSize: 23, weight: .regular), .foregroundColor: c == 4 && d.below(3) == 0 ? color(0xD70015) : ink]), x: CGFloat(680 + c * 290), y: CGFloat(r * 44 + 7))
            }
        }
    }
}

final class CodeScroll: Scene {
    let name = "code-scroll", frames = 150
    let text = CGRect(x: 740, y: 400, width: 1280, height: 640)
    private let page = Pages.code(330, width: fullW - 620, seed: 5), around = Bitmap(fullW, fullH)
    init() { Pages.app(around, seed: 77, dark: true) }
    func draw(_ i: Int, _ b: Bitmap) {
        b.copy(around, fromY: 0, rows: fullH, toX: 0, toY: 0)
        // As a hand scrolls: three flicks, each fast and then slower, with slow reading between them.
        var y = 0.0
        for k in 0..<i { let t = k % 50; y += t < 35 ? 90 * exp(-Double(t) / 9) + 2 : 2 }
        b.copy(page, fromY: Int(y), rows: fullH - 80, toX: 620, toY: 80)
    }
}

final class WebScroll: Scene {
    let name = "web-scroll", frames = 150
    let text = CGRect(x: 504, y: 300, width: 1280, height: 640)
    private let page = Pages.web(8600, width: fullW, seed: 11)
    func draw(_ i: Int, _ b: Bitmap) {
        var y = 0.0
        for k in 0..<i { let t = k % 50; y += t < 35 ? 110 * exp(-Double(t) / 9) + 3 : 3 }
        b.copy(page, fromY: Int(y), rows: fullH, toX: 0, toY: 0)
    }
}

final class WindowDrag: Scene {
    let name = "window-drag", frames = 150
    /// Over the window behind, which the dragged one covers and uncovers.
    let text = CGRect(x: 300, y: 900, width: 1280, height: 640)
    private let desk = Bitmap(fullW, fullH)
    private let window: CGImage
    init() {
        desk.copy(photo(fullW, fullH, seed: 21), fromY: 0, rows: fullH, toX: 0, toY: 0)
        let behind = Bitmap(1900, 1500)
        Pages.app(behind, seed: 31, dark: false)
        desk.copy(behind, fromY: 0, rows: 1500, toX: 180, toY: 240)
        let front = Bitmap(1300, 900), w = Bitmap(1400, 1000)
        front.copy(Pages.code(25, width: 1300, seed: 41), fromY: 0, rows: 900, toX: 0, toY: 0)
        w.ctx.setShadow(offset: CGSize(width: 0, height: -12), blur: 40, color: NSColor.black.withAlphaComponent(0.5).cgColor)
        w.fill(CGRect(x: 50, y: 50, width: 1300, height: 900), .black)
        w.ctx.setShadow(offset: .zero, blur: 0, color: nil)
        w.draw(front.ctx.makeImage()!, in: CGRect(x: 50, y: 50, width: 1300, height: 900))
        window = w.ctx.makeImage()!
    }
    func draw(_ i: Int, _ b: Bitmap) {
        b.copy(desk, fromY: 0, rows: fullH, toX: 0, toY: 0)
        let t = Double(i) / 60
        let x = 900 + 750 * sin(t * 2.1), y = 480 + 380 * sin(t * 3.3 + 1)
        b.draw(window, in: CGRect(x: x.rounded(), y: y.rounded(), width: 1400, height: 1000))
    }
}

final class Game: Scene {
    let name = "game", frames = 150
    /// The figures in the corner.
    let text = CGRect(x: 60, y: 60, width: 1280, height: 640)
    private let far = photo(fullW + 400, fullH + 300, seed: 51).ctx.makeImage()!
    private let ground = photo(2048, 900, seed: 61).ctx.makeImage()!
    private let box = photo(260, 260, seed: 71).ctx.makeImage()!
    func draw(_ i: Int, _ b: Bitmap) {
        let t = Double(i) / 60
        b.ctx.interpolationQuality = .low
        // The camera turns and comes nearer, so nothing moves by whole pixels.
        let zoom = 1.08 + 0.06 * sin(t * 1.7), x = -200 + 180 * sin(t * 1.3), y = -140 + 90 * cos(t * 1.9)
        b.draw(far, in: CGRect(x: x, y: y, width: Double(far.width) * zoom, height: Double(far.height) * zoom))
        let g = (t * 1500).truncatingRemainder(dividingBy: 2048)
        for k in 0..<3 { b.draw(ground, in: CGRect(x: Double(k) * 2048 - g, y: Double(fullH) - 620 + 30 * sin(t * 9), width: 2048, height: 900)) }
        var d = Dice(81)
        for _ in 0..<14 {
            let px = (d.unit() * Double(fullW) + t * (300 + 900 * d.unit())).truncatingRemainder(dividingBy: Double(fullW)), py = 300 + d.unit() * 1200 + 90 * sin(t * 6 + d.unit() * 6)
            b.ctx.saveGState()
            b.ctx.translateBy(x: px, y: py); b.ctx.rotate(by: t * (2 + 4 * d.unit()))
            b.ctx.draw(box, in: CGRect(x: -130, y: -130, width: 260, height: 260))
            b.ctx.restoreGState()
        }
        for _ in 0..<260 {
            let px = d.unit() * Double(fullW), py = (d.unit() * Double(fullH) + t * 1400).truncatingRemainder(dividingBy: Double(fullH))
            b.ctx.setFillColor(red: 1, green: 0.5 + 0.5 * d.unit(), blue: 0.3, alpha: 0.8)
            b.ctx.fillEllipse(in: CGRect(x: px, y: py, width: 6 + 10 * d.unit(), height: 18))
        }
        let hud = NSFont.monospacedDigitSystemFont(ofSize: 30, weight: .semibold)
        for (k, s) in ["Health 87 / 100", "Ammo 24 / 180", "Score \(12_000 + i * 7)", "Objective: reach the harbour before morning", "Distance 1,204 m", "Press E to open the gate"].enumerated() {
            b.text(NSAttributedString(string: s, attributes: [.font: hud, .foregroundColor: NSColor.white, .strokeColor: NSColor.black, .strokeWidth: -3]), x: 80, y: CGFloat(80 + k * 90))
        }
    }
}

/// Four pages, one after another, each replaced at once: what a click on a tab does. The pages between stand still.
final class PageChange: Scene {
    let name = "page-change", frames = 4
    let text = CGRect(x: 680, y: 300, width: 1280, height: 640)
    private let pages: [Bitmap]
    init() {
        let a = Bitmap(fullW, fullH), b = Bitmap(fullW, fullH), c = Bitmap(fullW, fullH)
        Pages.app(a, seed: 91, dark: false); Pages.app(c, seed: 93, dark: true)
        b.copy(Pages.web(fullH + 1000, width: fullW, seed: 92), fromY: 0, rows: fullH, toX: 0, toY: 0)
        pages = [a, b, c, a]
    }
    func draw(_ i: Int, _ b: Bitmap) { b.copy(pages[i], fromY: 0, rows: fullH, toX: 0, toY: 0) }
}

/// Draws a scene's pictures as ScreenCaptureKit hands them over (420v), scaled when the stream is smaller than the display.
final class Camera {
    private let bgra: CVPixelBuffer
    private let pool: CVPixelBufferPool
    private let transfer: VTPixelTransferSession
    let w: Int, h: Int

    init(w: Int, h: Int) {
        self.w = w; self.h = h
        var pb: CVPixelBuffer?
        let surface: [CFString: Any] = [kCVPixelBufferIOSurfacePropertiesKey: [CFString: Any]()]
        CVPixelBufferCreate(nil, fullW, fullH, kCVPixelFormatType_32BGRA, surface as CFDictionary, &pb)
        bgra = pb!
        CVBufferSetAttachment(bgra, kCVImageBufferCGColorSpaceKey, CGColorSpace(name: CGColorSpace.sRGB)!, .shouldPropagate)
        var p: CVPixelBufferPool?
        CVPixelBufferPoolCreate(nil, nil, [kCVPixelBufferWidthKey: w, kCVPixelBufferHeightKey: h, kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange, kCVPixelBufferIOSurfacePropertiesKey: [CFString: Any]()] as CFDictionary, &p)
        pool = p!
        var t: VTPixelTransferSession?
        VTPixelTransferSessionCreate(allocator: nil, pixelTransferSessionOut: &t)
        transfer = t!
        VTSessionSetProperty(transfer, key: kVTPixelTransferPropertyKey_DestinationYCbCrMatrix, value: kCVImageBufferYCbCrMatrix_ITU_R_709_2)
        VTSessionSetProperty(transfer, key: kVTPixelTransferPropertyKey_DestinationColorPrimaries, value: kCVImageBufferColorPrimaries_ITU_R_709_2)
    }

    func picture(_ s: Scene, _ i: Int) -> CVPixelBuffer {
        CVPixelBufferLockBaseAddress(bgra, [])
        autoreleasepool { s.draw(i, Bitmap(over: bgra)) }
        CVPixelBufferUnlockBaseAddress(bgra, [])
        var out: CVPixelBuffer?
        CVPixelBufferPoolCreatePixelBuffer(nil, pool, &out)
        let st = VTPixelTransferSessionTransferImage(transfer, from: bgra, to: out!)
        if st != noErr { print("[codec] transfer failed: \(st)") }
        return out!
    }
}
