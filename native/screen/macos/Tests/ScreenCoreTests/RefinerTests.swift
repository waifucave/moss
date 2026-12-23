import XCTest
@testable import ScreenCore

final class RefinerTests: XCTestCase {
    /// Ten seconds of a still screen after one picture, each encoded picture of `bytes`: how many were made again, and all their bytes.
    private func still(bytes: Int, kbps: Int, pixels: Int = 1280 * 800, seconds: Double = 10) -> (made: Int, sum: Int, lastMs: Double) {
        var r = Refiner(pixels: pixels), t = 1000.0, made = 0, sum = 0, last = 0.0
        _ = r.onPicture(nowMs: t)
        r.onSent(bytes: bytes, kbps: kbps, nowMs: t)
        while t < 1000 + seconds * 1000 {
            t += 50
            if r.due(idle: true, kbps: kbps, nowMs: t) { made += 1; sum += bytes; last = t; r.onSent(bytes: bytes, kbps: kbps, nowMs: t) }
            _ = r.finished()
        }
        return (made, sum, last)
    }

    func testAStillPageIsMadeSharpWithinTheBitrateAndThenCostsNothing() {
        let r = still(bytes: 30_000, kbps: 600)
        XCTAssertGreaterThan(r.sum, 200_000)
        XCTAssertLessThan(r.sum, 300_000)
        XCTAssertLessThan(Double(r.sum) * 8 / (r.lastMs - 1000), 900, "within what 600 kbit/s allows, and the first second's worth")
        XCTAssertLessThan(r.lastMs, 5500)
    }

    func testAPictureThatIsSharpAlreadyStopsAtOnce() {
        XCTAssertEqual(still(bytes: 60, kbps: 20_000).made, Refiner.nothingRun - 1)
    }

    func testAPictureTheEncoderLeftOutIsMadeAgainWhateverTheRest() {
        var r = Refiner(pixels: 100)
        _ = r.onPicture(nowMs: 1000)
        r.onSent(bytes: 1_000_000, kbps: 600, nowMs: 1000)
        XCTAssertFalse(r.due(idle: true, kbps: 600, nowMs: 1300))
        r.onLeftOut()
        XCTAssertFalse(r.due(idle: false, kbps: 600, nowMs: 1300))
        XCTAssertTrue(r.due(idle: true, kbps: 600, nowMs: 1300))
    }

    func testAMovingScreenIsLeftAlone() {
        var r = Refiner(pixels: 1_000_000), t = 1000.0
        for _ in 0..<100 { t += 100; XCTAssertFalse(r.onPicture(nowMs: t)); r.onSent(bytes: 5000, kbps: 600, nowMs: t); XCTAssertFalse(r.due(idle: true, kbps: 600, nowMs: t + 50)) }
        XCTAssertTrue(r.due(idle: true, kbps: 600, nowMs: t + 250))
        XCTAssertTrue(r.onPicture(nowMs: t + 300), "the encoder gets its own bitrate back with the next change")
    }
}
