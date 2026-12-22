import XCTest
@testable import ScreenCore

final class TimeCodeTests: XCTestCase {
    func testEncodeDecodeRoundTrip() {
        for v in [UInt32(0), 1, 255, 65_535, 123_456_789, UInt32.max] {
            XCTAssertEqual(TimeCode.decode(TimeCode.encode(v)), v)
        }
    }

    func testAFlippedBitIsRefused() {
        let bits = TimeCode.encode(424_242)
        for i in 0..<bits.count {
            var b = bits
            b[i].toggle()
            XCTAssertNil(TimeCode.decode(b), "bit \(i)")
        }
    }

    func testWrongLengthIsRefused() {
        XCTAssertNil(TimeCode.decode([true, false]))
    }

    private func card(counter: UInt32, flag: Bool, scale: Int, noise: Int = 0) -> (data: [UInt8], w: Int, h: Int) {
        let w = TestCard.width, h = TestCard.height
        var one = [UInt8](repeating: 0, count: w * h * 4)
        one.withUnsafeMutableBytes { TestCard.render(counter: counter, flag: flag, into: $0.baseAddress!, stride: w * 4) }
        if scale == 1 && noise == 0 { return (one, w, h) }
        var out = [UInt8](repeating: 0, count: w * scale * h * scale * 4)
        var seed: UInt32 = 12345
        for y in 0..<(h * scale) {
            for x in 0..<(w * scale) {
                for c in 0..<4 {
                    var v = Int(one[((y / scale) * w + x / scale) * 4 + c])
                    if noise > 0 && c < 3 {
                        seed = seed &* 1664525 &+ 1013904223
                        v = min(255, max(0, v + Int(seed >> 24) % (2 * noise + 1) - noise))
                    }
                    out[(y * w * scale + x) * 4 + c] = UInt8(v)
                }
            }
        }
        return (out, w * scale, h * scale)
    }

    func testRenderThenReadAtScaleOne() {
        for flag in [false, true] {
            let c = card(counter: 987_654, flag: flag, scale: 1)
            let r = c.data.withUnsafeBytes {
                TestCard.read(base: $0.baseAddress!, stride: c.w * 4, bufferWidth: c.w, bufferHeight: c.h, scale: 1)
            }
            XCTAssertEqual(r.counter, 987_654)
            XCTAssertEqual(r.flag, flag)
        }
    }

    func testReadAtScaleTwoWithNoise() {
        let c = card(counter: 31_337, flag: true, scale: 2, noise: 25)
        let r = c.data.withUnsafeBytes {
            TestCard.read(base: $0.baseAddress!, stride: c.w * 4, bufferWidth: c.w, bufferHeight: c.h, scale: 2)
        }
        XCTAssertEqual(r.counter, 31_337)
        XCTAssertEqual(r.flag, true)
    }

    func testReadWithAnOffsetInsideALargerPicture() {
        let c = card(counter: 77, flag: false, scale: 1)
        let bw = 1024, bh = 768, ox = 30, oy = 50
        var big = [UInt8](repeating: 10, count: bw * bh * 4)
        for y in 0..<c.h { for x in 0..<c.w { for k in 0..<4 { big[((y + oy) * bw + x + ox) * 4 + k] = c.data[(y * c.w + x) * 4 + k] } } }
        let r = big.withUnsafeBytes {
            TestCard.read(base: $0.baseAddress!, stride: bw * 4, bufferWidth: bw, bufferHeight: bh, scale: 1, originX: Double(ox), originY: Double(oy))
        }
        XCTAssertEqual(r.counter, 77)
        XCTAssertEqual(r.flag, false)
    }

    func testABlankPictureReadsNothing() {
        let blank = [UInt8](repeating: 0, count: 1024 * 768 * 4)
        let r = blank.withUnsafeBytes {
            TestCard.read(base: $0.baseAddress!, stride: 1024 * 4, bufferWidth: 1024, bufferHeight: 768, scale: 1)
        }
        XCTAssertNil(r.flag)
    }
}
