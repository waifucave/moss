import XCTest
@testable import ScreenCore

final class ScalingTests: XCTestCase {
    func testAHalfScalePictureKeepsTheAspectRatioAndEvenSides() {
        let s = OutputSize.fit(pixelWidth: 2880, pixelHeight: 1800, scale: 0.5, maxWidth: nil)
        XCTAssertEqual(s.width, 1440)
        XCTAssertEqual(s.height, 900)
        let odd = OutputSize.fit(pixelWidth: 1366, pixelHeight: 768, scale: 0.5, maxWidth: nil)
        XCTAssertEqual(odd.width % 2, 0)
        XCTAssertEqual(odd.height % 2, 0)
        XCTAssertEqual(odd.width, 682)
    }

    func testNoScaleIsTheDisplaysOwnSizeMadeEven() {
        let s = OutputSize.fit(pixelWidth: 1025, pixelHeight: 769, scale: nil, maxWidth: nil)
        XCTAssertEqual(s.width, 1024)
        XCTAssertEqual(s.height, 768)
    }

    func testAMaxWidthLowersTheScaleAndNeverRaisesIt() {
        XCTAssertEqual(OutputSize.fit(pixelWidth: 2880, pixelHeight: 1800, scale: nil, maxWidth: 960).width, 960)
        XCTAssertEqual(OutputSize.fit(pixelWidth: 2880, pixelHeight: 1800, scale: nil, maxWidth: 960).height, 600)
        XCTAssertEqual(OutputSize.fit(pixelWidth: 2880, pixelHeight: 1800, scale: 0.25, maxWidth: 4000).width, 720)
        XCTAssertEqual(OutputSize.fit(pixelWidth: 1000, pixelHeight: 800, scale: nil, maxWidth: 4000).width, 1000)
    }

    func testTheScaleIsClampedToAQuarterAndToOne() {
        XCTAssertEqual(OutputSize.fit(pixelWidth: 2000, pixelHeight: 1000, scale: 0.01, maxWidth: nil).width, 500)
        XCTAssertEqual(OutputSize.fit(pixelWidth: 2000, pixelHeight: 1000, scale: 5, maxWidth: nil).width, 2000)
    }

    func testThePictureIsNeverBelow64OnASide() {
        let s = OutputSize.fit(pixelWidth: 200, pixelHeight: 100, scale: 0.25, maxWidth: nil)
        XCTAssertGreaterThanOrEqual(s.width, 64)
        XCTAssertGreaterThanOrEqual(s.height, 64)
        XCTAssertLessThanOrEqual(s.width, 200)
    }

    func testTheFrameGateHoldsTheRate() {
        var g = FrameGate(fps: 10)
        var taken = 0
        // 60 pictures a second for two seconds.
        for i in 0..<120 where g.take(nowNs: UInt64(i) * 16_666_667) { taken += 1 }
        XCTAssertGreaterThanOrEqual(taken, 18)
        XCTAssertLessThanOrEqual(taken, 24)
        g.setFps(60)
        var more = 0
        for i in 0..<60 where g.take(nowNs: 3_000_000_000 + UInt64(i) * 16_666_667) { more += 1 }
        XCTAssertGreaterThanOrEqual(more, 55)
    }

    func testTheFirstPictureIsAlwaysTaken() {
        var g = FrameGate(fps: 1)
        XCTAssertTrue(g.take(nowNs: 5))
        XCTAssertFalse(g.take(nowNs: 100))
    }

    func testACaptureTheSystemEndsReportsItOnce() {
        let cap = ScreenCapture()
        var errors: [String] = []
        cap.onFailure = { errors.append("\($0)") }
        struct Gone: Error {}
        cap.failed(Gone())
        XCTAssertEqual(errors.count, 1)
        let none = ScreenCapture()
        none.failed(Gone()) // no hook: nothing happens
    }
}
