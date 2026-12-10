import XCTest
import CoreVideo
import ImageIO
@testable import ScreenCore

final class StillsTests: XCTestCase {
    private func buffer(_ w: Int, _ h: Int, noise: Bool) -> CVPixelBuffer {
        var pb: CVPixelBuffer?
        let attrs: [CFString: Any] = [kCVPixelBufferIOSurfacePropertiesKey: [:] as [String: Any]]
        XCTAssertEqual(CVPixelBufferCreate(nil, w, h, kCVPixelFormatType_32BGRA, attrs as CFDictionary, &pb), kCVReturnSuccess)
        let b = pb!
        CVPixelBufferLockBaseAddress(b, [])
        let base = CVPixelBufferGetBaseAddress(b)!.assumingMemoryBound(to: UInt8.self)
        let stride = CVPixelBufferGetBytesPerRow(b)
        var seed: UInt32 = 12345
        for y in 0..<h {
            for x in 0..<w {
                let o = y * stride + x * 4
                if noise { seed = seed &* 1664525 &+ 1013904223 }
                base[o] = noise ? UInt8(truncatingIfNeeded: seed >> 24) : UInt8(x % 256)
                base[o + 1] = noise ? UInt8(truncatingIfNeeded: seed >> 16) : UInt8(y % 256)
                base[o + 2] = noise ? UInt8(truncatingIfNeeded: seed >> 8) : 128
                base[o + 3] = 255
            }
        }
        CVPixelBufferUnlockBaseAddress(b, [])
        return b
    }

    func testAPictureBecomesAWholeJPEGOfItsOwnSize() throws {
        let bytes = try XCTUnwrap(StillEncoder.jpeg(buffer(320, 200, noise: false), quality: 0.6))
        XCTAssertEqual(Array(bytes.prefix(3)), [0xFF, 0xD8, 0xFF])
        XCTAssertEqual(Array(bytes.suffix(2)), [0xFF, 0xD9])
        let src = try XCTUnwrap(CGImageSourceCreateWithData(Data(bytes) as CFData, nil))
        let props = try XCTUnwrap(CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any])
        XCTAssertEqual(props[kCGImagePropertyPixelWidth] as? Int, 320)
        XCTAssertEqual(props[kCGImagePropertyPixelHeight] as? Int, 200)
    }

    func testALowerQualityMakesASmallerPicture() throws {
        let pb = buffer(320, 200, noise: true)
        let low = try XCTUnwrap(StillEncoder.jpeg(pb, quality: 0.2)).count
        let high = try XCTUnwrap(StillEncoder.jpeg(pb, quality: 0.9)).count
        XCTAssertLessThan(low, high)
    }

    func testTheStillsFrameIsAJpegConfigThenAKeyframeThatIsTheWholePicture() throws {
        let cfg = StreamFrame.config(width: 1440, height: 900, codecString: "jpeg", codec: "jpeg")
        let parsed = try XCTUnwrap(StreamFrame.parse(cfg))
        XCTAssertEqual(parsed.kind, StreamFrame.kindConfig)
        let json = try XCTUnwrap(JSONWire.parse(parsed.payload))
        XCTAssertEqual(json["codec"] as? String, "jpeg")
        XCTAssertEqual(json["codecString"] as? String, "jpeg")
        let video = StreamFrame.config(width: 4, height: 4, codecString: "avc1.640033")
        XCTAssertEqual(JSONWire.parse(try XCTUnwrap(StreamFrame.parse(video)).payload)?["codec"] as? String, "h264")
    }

    func testAPictureGoesAtOnceThenAtMostOncePerIntervalAndOnlyWhenTheScreenChanged() {
        var p = StillsPlan(fps: 1, nowMs: 0)
        XCTAssertEqual(p.intervalMs, 1000)
        XCTAssertTrue(p.due(nowMs: 0)) // the first, before anything changed: the stream's first picture
        p.sent(nowMs: 0)
        p.markChanged()
        XCTAssertFalse(p.due(nowMs: 500))
        XCTAssertTrue(p.due(nowMs: 1000))
        p.consumeChange()
        p.sent(nowMs: 1000)
        XCTAssertFalse(p.due(nowMs: 2000)) // nothing changed
        XCTAssertFalse(p.due(nowMs: 5999))
        XCTAssertTrue(p.due(nowMs: 6000)) // a stale view is refreshed after 5 s
    }

    func testAChangeDuringAPictureIsKeptForTheNext() {
        var p = StillsPlan(fps: 2, nowMs: 0)
        p.sent(nowMs: 0)
        p.markChanged()
        XCTAssertTrue(p.due(nowMs: 500))
        p.consumeChange()
        p.markChanged() // arrived while the picture was being made
        p.sent(nowMs: 500)
        XCTAssertTrue(p.due(nowMs: 1000))
    }

    func testAPictureTheWindowHeldBackIsAskedForAgain() {
        var p = StillsPlan(fps: 1, nowMs: 0)
        p.sent(nowMs: 0)
        p.markChanged()
        p.consumeChange()
        p.markChanged() // held back: marked again, and the time of the last picture stays
        XCTAssertTrue(p.due(nowMs: 1100))
        XCTAssertTrue(p.due(nowMs: 1200))
    }

    func testTheRateIsClampedToAFifthAndTwoAndAKeyframeRequestForcesThePicture() {
        XCTAssertEqual(StillsPlan(fps: 100, nowMs: 0).intervalMs, 500)
        XCTAssertEqual(StillsPlan(fps: 0.01, nowMs: 0).intervalMs, 5000)
        XCTAssertEqual(StillsPlan(fps: nil, nowMs: 0).intervalMs, 1000)
        var p = StillsPlan(fps: 1, nowMs: 0)
        p.sent(nowMs: 100)
        XCTAssertFalse(p.due(nowMs: 600))
        p.forceNext()
        XCTAssertTrue(p.due(nowMs: 600))
    }

    func testThePacerHasRoomUntilItsWindowIsFullOfUnacknowledgedPictures() {
        let p = Pacer(window: 1, maxKbps: 450)
        XCTAssertTrue(p.hasRoom)
        _ = p.onFrame(timestampUs: 1, key: true, nowMs: 0)
        XCTAssertTrue(p.hasRoom) // before the first ack nothing is held back
        _ = p.onAck(timestampUs: 1, needKeyframe: false, nowMs: 10)
        XCTAssertTrue(p.hasRoom)
        _ = p.onFrame(timestampUs: 2, key: true, nowMs: 1000)
        XCTAssertFalse(p.hasRoom)
        _ = p.onAck(timestampUs: 2, needKeyframe: false, nowMs: 1100)
        XCTAssertTrue(p.hasRoom)
    }
}
