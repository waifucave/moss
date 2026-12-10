import Foundation

/// A counter drawn as black and white cells with a check byte, so it can be read back from
/// decoded pixels. 32 counter bits, then 8 check bits.
public enum TimeCode {
    public static let bits = 40

    public static func crc8(_ v: UInt32) -> UInt8 {
        var crc: UInt8 = 0
        for shift in stride(from: 24, through: 0, by: -8) {
            crc ^= UInt8((v >> UInt32(shift)) & 0xff)
            for _ in 0..<8 { crc = (crc & 0x80) != 0 ? (crc << 1) ^ 0x07 : (crc << 1) }
        }
        return crc
    }

    public static func encode(_ v: UInt32) -> [Bool] {
        var out: [Bool] = []
        for i in stride(from: 31, through: 0, by: -1) { out.append((v >> UInt32(i)) & 1 == 1) }
        let c = crc8(v)
        for i in stride(from: 7, through: 0, by: -1) { out.append((c >> UInt8(i)) & 1 == 1) }
        return out
    }

    public static func decode(_ b: [Bool]) -> UInt32? {
        guard b.count == bits else { return nil }
        var v: UInt32 = 0
        for i in 0..<32 { v = (v << 1) | (b[i] ? 1 : 0) }
        var c: UInt8 = 0
        for i in 32..<40 { c = (c << 1) | (b[i] ? 1 : 0) }
        return c == crc8(v) ? v : nil
    }
}

/// The picture the harness shows: the time code on top, and a colour block that a click flips
/// (red or green). Pixels are BGRA, top row first.
public enum TestCard {
    public static let width = 800
    public static let height = 160
    public static let cell = 20
    public static let codeHeight = 40
    public static let blockX = 0
    public static let blockY = 40
    public static let blockW = 120
    public static let blockH = 120
    public static var blockCenter: (x: Int, y: Int) { (blockX + blockW / 2, blockY + blockH / 2) }

    public static func render(counter: UInt32, flag: Bool, heavy: Bool = false, into base: UnsafeMutableRawPointer, stride: Int) {
        let p = base.assumingMemoryBound(to: UInt8.self)
        func fill(_ x0: Int, _ y0: Int, _ w: Int, _ h: Int, _ b: UInt8, _ g: UInt8, _ r: UInt8) {
            for y in y0..<(y0 + h) {
                var q = p + y * stride + x0 * 4
                for _ in 0..<w { q[0] = b; q[1] = g; q[2] = r; q[3] = 255; q += 4 }
            }
        }
        fill(0, 0, width, height, 40, 40, 40)
        for (i, on) in TimeCode.encode(counter).enumerated() {
            let v: UInt8 = on ? 255 : 0
            fill(i * cell, 0, cell, codeHeight, v, v, v)
        }
        if flag { fill(blockX, blockY, blockW, blockH, 0, 200, 0) } else { fill(blockX, blockY, blockW, blockH, 0, 0, 255) }
        if heavy {
            // Fresh coloured noise every frame in the rest of the card: nothing for the encoder to reuse.
            var s: UInt32 = counter &* 2_654_435_761 &+ 12_345
            var y = codeHeight
            while y < height {
                var x = blockX + blockW
                while x < width {
                    s ^= s << 13; s ^= s >> 17; s ^= s << 5
                    fill(x, y, 4, 4, UInt8(s & 255), UInt8((s >> 8) & 255), UInt8((s >> 16) & 255))
                    x += 4
                }
                y += 4
            }
        }
    }

    /// Reads the card from a BGRA picture. `scale` is pixels per point; `originX/Y` is where the
    /// card's top-left corner sits in the picture, in points.
    public static func read(base: UnsafeRawPointer, stride: Int, bufferWidth: Int, bufferHeight: Int,
                            scale: Double, originX: Double = 0, originY: Double = 0) -> (counter: UInt32?, flag: Bool?) {
        let p = base.assumingMemoryBound(to: UInt8.self)
        func sample(_ x: Int, _ y: Int) -> (b: Int, g: Int, r: Int)? {
            let px = Int((originX + Double(x)) * scale)
            let py = Int((originY + Double(y)) * scale)
            let rad = max(1, Int(scale * 2))
            guard px - rad >= 0, py - rad >= 0, px + rad < bufferWidth, py + rad < bufferHeight else { return nil }
            var sb = 0, sg = 0, sr = 0, n = 0
            for dy in -rad...rad {
                for dx in -rad...rad {
                    let q = p + (py + dy) * stride + (px + dx) * 4
                    sb += Int(q[0]); sg += Int(q[1]); sr += Int(q[2]); n += 1
                }
            }
            return (sb / n, sg / n, sr / n)
        }
        var bitList: [Bool] = []
        for i in 0..<TimeCode.bits {
            guard let s = sample(i * cell + cell / 2, codeHeight / 2) else { return (nil, nil) }
            bitList.append((s.b + s.g + s.r) / 3 > 127)
        }
        var flag: Bool? = nil
        if let s = sample(blockX + blockW / 2, blockY + blockH / 2) {
            if s.g - s.r > 60 { flag = true } else if s.r - s.g > 60 { flag = false }
        }
        return (TimeCode.decode(bitList), flag)
    }
}
