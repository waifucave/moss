import XCTest
import MetalKit
@testable import MossPhoneKit

@MainActor final class StartTests: XCTestCase {
    private func settled(_ stage: StartStage, _ step: StartStage.Step) async {
        for _ in 0..<60 where stage.step != step { try? await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(stage.step, step)
    }

    func testALinkThatIsThereAtOnceShowsNoLogoAndNoWarp() {
        let stage = StartStage()
        let first = UUID()
        stage.came(first)
        XCTAssertTrue(stage.covers)
        stage.link()
        XCTAssertEqual(stage.step, .done)
        XCTAssertFalse(stage.covers)
    }

    func testOneScreenAfterAnotherKeepsOneLogoAndLeavesOnce() async {
        let stage = StartStage()
        let link = UUID(), bots = UUID()
        stage.came(link)
        stage.show()
        let since = stage.since
        stage.link()
        stage.left(link)
        stage.came(bots)
        try? await Task.sleep(for: .milliseconds(120))
        XCTAssertEqual(stage.step, .waiting)
        XCTAssertTrue(stage.covers)
        XCTAssertEqual(stage.since, since)
        stage.left(bots)
        await settled(stage, .leaving)
        stage.finish()
        stage.came(UUID())
        XCTAssertFalse(stage.covers)
    }

    func testAnOpenCardGoesDownBeforeTheLogoLeaves() async {
        let stage = StartStage()
        let wait = UUID()
        stage.came(wait)
        stage.show()
        stage.cardUp = true
        stage.link()
        stage.left(wait)
        try? await Task.sleep(for: .milliseconds(120))
        XCTAssertEqual(stage.step, .waiting)
        stage.cardUp = false
        await settled(stage, .leaving)
    }

    func testAPairingScreenIsNotCoveredAndTheWaitAfterItIsANewOne() async {
        let stage = StartStage()
        let wait = UUID()
        stage.came(wait)
        stage.show()
        stage.left(wait)
        XCTAssertFalse(stage.covers)
        try? await Task.sleep(for: .milliseconds(120))
        stage.came(UUID())
        XCTAssertFalse(stage.shown)
    }

    func testTheLightStaysInItsRangeAndTheRingEndsPastTheCorners() {
        for time in stride(from: 0, through: 6, by: 0.05) {
            let level = StartLight.level(at: time)
            XCTAssertGreaterThanOrEqual(level, StartLight.low - 0.0001)
            XCTAssertLessThanOrEqual(level, StartLight.high + 0.0001)
        }
        XCTAssertEqual(StartWarpPose(at: 0.35, reach: 500).ring, 0)
        let end = StartWarpPose(at: StartWarpPose.end, reach: 500)
        XCTAssertGreaterThanOrEqual(end.radius - 70, 500)
        XCTAssertEqual(end.bend, 0, accuracy: 0.001)
        XCTAssertEqual(end.light, 0, accuracy: 0.001)
    }

    func testTheRingsShaderBuilds() throws {
        let device = try XCTUnwrap(MTLCreateSystemDefaultDevice())
        XCTAssertNotNil(try device.makeLibrary(source: StartWarpView.shader, options: nil).makeFunction(name: "startWarp"))
    }
}
