import AVFoundation
import XCTest
@testable import ScreenCore

final class SoundTests: XCTestCase {
    private func tone(_ frames: Int, from: Int = 0) -> [Float] { (from..<from + frames).flatMap { i -> [Float] in let v = Float(sin(Double(i) * 2 * .pi * 440 / 48_000)) * 0.4; return [v, v] } }

    func testASecondOfSoundIsFiftyPacketsOfTheRightSize() throws {
        let e = try XCTUnwrap(OpusEncoder(kbps: 96))
        var packets: [[UInt8]] = []
        for i in 0..<100 { packets += e.encode(tone(480, from: i * 480)).map(\.bytes) }
        XCTAssertGreaterThanOrEqual(packets.count, 49)
        XCTAssertLessThanOrEqual(packets.count, 50)
        let kbps = Double(packets.reduce(0) { $0 + $1.count }) * 8 / 1000
        XCTAssertLessThan(kbps, 130)
        XCTAssertGreaterThan(kbps, 20)
    }

    func testAPacketSaysWhenItsFirstSampleWas() throws {
        let e = try XCTUnwrap(OpusEncoder(kbps: 96))
        _ = e.encode(tone(1900))
        // 940 samples were left; with 1000 more there are two packets, and the first began 1940 samples before the end.
        XCTAssertEqual(e.encode(tone(1000)).map(\.before), [1940, 980])
    }
}
