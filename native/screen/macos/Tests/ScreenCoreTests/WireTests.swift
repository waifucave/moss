import XCTest
@testable import ScreenCore

final class WireTests: XCTestCase {
    func testEncodeLayout() {
        let b = Wire.encode(type: 1, payload: [9, 8, 7])
        XCTAssertEqual(b, [0, 0, 0, 4, 1, 9, 8, 7])
    }

    func testReaderCutsMessagesFromAnyPieces() {
        let a = Wire.control(["op": "keyframe"])
        let b = Wire.video([1, 2, 3, 4, 5])
        let all = a + b + a
        for step in [1, 2, 3, 7, all.count] {
            let r = WireReader()
            var got: [WireMessage] = []
            var i = 0
            while i < all.count { got += r.feed(Array(all[i..<min(i + step, all.count)])); i += step }
            XCTAssertEqual(got.map { $0.type }, [0, 1, 0], "step \(step)")
            XCTAssertEqual(got[1].payload, [1, 2, 3, 4, 5])
            XCTAssertEqual(JSONWire.parse(got[0].payload)?["op"] as? String, "keyframe")
            XCTAssertFalse(r.failed)
        }
    }

    func testZeroAndOversizeLengthsBreakTheStream() {
        let z = WireReader()
        XCTAssertTrue(z.feed([0, 0, 0, 0, 1]).isEmpty)
        XCTAssertTrue(z.failed)
        let big = WireReader()
        let n = UInt32(Wire.maxPayload + 2)
        XCTAssertTrue(big.feed([UInt8(n >> 24), UInt8((n >> 16) & 0xff), UInt8((n >> 8) & 0xff), UInt8(n & 0xff), 1]).isEmpty)
        XCTAssertTrue(big.failed)
        XCTAssertTrue(big.feed(Wire.control(["op": "stop"])).isEmpty)
    }

    func testStreamFrameHeaderLayout() {
        let b = StreamFrame.frame(timestampUs: 0x0102_0304_0506_0708, key: true, annexB: [0xaa, 0xbb])
        XCTAssertEqual(Array(b[0..<16]), [1, 2, 1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 0, 0, 0, 2])
        XCTAssertEqual(Array(b[16...]), [0xaa, 0xbb])
        let p = StreamFrame.parse(b)
        XCTAssertEqual(p?.kind, 2)
        XCTAssertEqual(p?.key, true)
        XCTAssertEqual(p?.timestampUs, 0x0102_0304_0506_0708)
        XCTAssertEqual(p?.payload, [0xaa, 0xbb])
    }

    func testDeltaFrameAndNegativeTimestamp() {
        let b = StreamFrame.frame(timestampUs: -5, key: false, annexB: [1])
        XCTAssertEqual(b[2], 0)
        XCTAssertEqual(StreamFrame.parse(b)?.timestampUs, -5)
    }

    func testConfigPayload() {
        let b = StreamFrame.config(width: 1024, height: 768, codecString: "avc1.42E028")
        let p = StreamFrame.parse(b)
        XCTAssertEqual(p?.kind, 1)
        XCTAssertEqual(String(decoding: p?.payload ?? [], as: UTF8.self),
                       "{\"codec\":\"h264\",\"width\":1024,\"height\":768,\"codecString\":\"avc1.42E028\"}")
        XCTAssertEqual(JSONWire.parse(p?.payload ?? [])?["width"] as? Int, 1024)
    }

    func testEndedPayload() {
        let p = StreamFrame.parse(StreamFrame.ended(reason: "stopped"))
        XCTAssertEqual(p?.kind, 3)
        XCTAssertEqual(JSONWire.parse(p?.payload ?? [])?["reason"] as? String, "stopped")
    }

    func testParseRefusesBadFrames() {
        var b = StreamFrame.frame(timestampUs: 1, key: false, annexB: [1, 2, 3])
        XCTAssertNil(StreamFrame.parse(Array(b.dropLast())))
        XCTAssertNil(StreamFrame.parse(b + [0]))
        b[0] = 2
        XCTAssertNil(StreamFrame.parse(b))
        XCTAssertNil(StreamFrame.parse([1, 2]))
    }

    func testAckFrameFromAReceiverHasNoPayload() {
        let a = StreamFrame.encode(kind: StreamFrame.kindAck, timestampUs: 777, payload: [])
        XCTAssertEqual(a.count, 16)
        XCTAssertEqual(StreamFrame.parse(a)?.timestampUs, 777)
    }

    func testControlMessagesRoundTrip() {
        let m: [String: Any] = ["op": "input", "kind": "keyDown", "code": 36, "flags": ["shift", "command"]]
        let r = WireReader().feed(Wire.control(m))
        let back = JSONWire.parse(r[0].payload)
        XCTAssertEqual(back?["code"] as? Int, 36)
        XCTAssertEqual(back?["flags"] as? [String], ["shift", "command"])
    }
}
