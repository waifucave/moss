import QuartzCore
import XCTest
@testable import MossPhoneKit

/// A bot's living face (`BotFaceView`, `FaceEngine`): settled faces rest between paints and asks for none while hidden, in
/// the background or under Reduce Motion; a changed face is made again in place; and what one frame costs, printed
/// (`MASCOT frame ms=…`).
@MainActor
final class FaceFrameTests: XCTestCase {
    func testSettledFacesRestAndActiveFacesMoveAtFullRate() {
        XCTAssertEqual(BotFaceView.frameInterval(mood: .idle), 1.0 / 30, accuracy: 1e-9)
        XCTAssertEqual(BotFaceView.frameInterval(mood: .asleep), 1.0 / 15, accuracy: 1e-9)
        XCTAssertEqual(BotFaceView.frameInterval(mood: .working), 1.0 / 60, accuracy: 1e-9)
        XCTAssertEqual(BotState.paused.mood(waiting: true, working: true), .asleep)
        XCTAssertEqual(BotState.idle.mood(waiting: true, working: true), .asking)
        XCTAssertEqual(BotState.idle.mood(waiting: false, working: true), .working)
    }

    func testFeedMoodsAndLocalAttention() {
        for name in ["listening", "thinking", "working", "asking", "stuck", "done", "asleep"] {
            XCTAssertEqual(BotState.idle.mood(waiting: false, working: false, activity: name).rawValue, name)
        }
        XCTAssertEqual(BotState.paused.mood(waiting: true, working: true, activity: "working"), .asleep)
        XCTAssertEqual(BotState.idle.mood(waiting: true, working: true, activity: "thinking"), .asking)
    }

    func testSessionCutIsCachedAndIndependentOfDisplaySize() throws {
        let library = ShardLibrary.shared
        let live = try XCTUnwrap(library.cut("c1", stillSize: nil))
        XCTAssertTrue(live === library.cut("c1", stillSize: nil))
        let still = try XCTUnwrap(library.cut("c1", stillSize: 24))
        XCTAssertEqual(live.recipe.back, still.recipe.back)
        XCTAssertEqual(live.recipe.seam, still.recipe.seam)
        XCTAssertNotEqual(live.recipe.back, library.cut("c2", stillSize: nil)?.recipe.back)
        XCTAssertFalse(live.pieces.isEmpty)
        XCTAssertFalse(still.pieces.isEmpty)
    }

    func testCostOfRenderingFourWarmTabImages() {
        let rows = (1...4).map { SessionRow(id: "c\($0)", computer: "Studio", status: .idle, startedAt: 0, updatedAt: 0) }
        func paint(_ t: Double) {
            for row in rows { _ = BarTabImage.image(row: row, time: t, scheme: .dark, working: false) }
        }
        paint(0)
        let start = CACurrentMediaTime()
        for i in 1...40 { paint(Double(i) / 4) }
        print(String(format: "SHARD four tab images ms=%.3f", (CACurrentMediaTime() - start) * 1000 / 40))
    }

    func testNoFramesWhileHiddenInTheBackgroundOrUnderReduceMotion() {
        XCTAssertFalse(BotFaceView.paused(reduceMotion: false, onScreen: true, active: true), "a face on screen in front moves")
        XCTAssertTrue(BotFaceView.paused(reduceMotion: false, onScreen: false, active: true), "off screen: no frames")
        XCTAssertTrue(BotFaceView.paused(reduceMotion: false, onScreen: true, active: false), "in the background: no frames")
        XCTAssertTrue(BotFaceView.paused(reduceMotion: true, onScreen: true, active: true), "under Reduce Motion: no frames")
    }

    func testAChangedFaceIsMadeAgainInPlace() {
        let box = TickBox()
        let cup = BotFaceView.look(name: "MOSS", face: BotFaceSpec(shape: "cup", color: "coral"))
        let drop = BotFaceView.look(name: "MOSS", face: BotFaceSpec(shape: "drop", color: "mint"))
        XCTAssertTrue(box.needsMake(for: cup), "a face not made yet is made")
        box.made(for: cup)
        XCTAssertFalse(box.needsMake(for: cup), "the same face is not made again each frame")
        XCTAssertTrue(box.needsMake(for: drop), "a changed face is made again without leaving the screen")
        XCTAssertTrue(box.needsMake(for: BotFaceView.look(name: "MOSS", face: nil)), "a cleared face is made again")

        // The kit draws the change: the fill follows the new colour.
        let engine = FaceEngine.shared
        XCTAssertTrue(engine.ready)
        engine.make(key: "t-change", name: "MOSS", face: BotFaceSpec(shape: "cup", color: "coral"), mood: "idle")
        let before = engine.pose(key: "t-change", dt: 0, px: 64, dark: false)?.fill
        engine.make(key: "t-change", name: "MOSS", face: BotFaceSpec(shape: "drop", color: "mint"), mood: "idle")
        let after = engine.pose(key: "t-change", dt: 0, px: 64, dark: false)?.fill
        engine.drop(key: "t-change")
        XCTAssertNotNil(before); XCTAssertNotNil(after)
        XCTAssertNotEqual(before, after, "the new colour is drawn")
    }

    func testAFrameHasTheWholePose() throws {
        let engine = FaceEngine.shared
        engine.make(key: "t-whole", name: "MOSS", face: BotFaceSpec(shape: "cup", color: "coral"), mood: "idle")
        defer { engine.drop(key: "t-whole") }
        let fast = try XCTUnwrap(engine.pose(key: "t-whole", dt: 1.0 / 60, px: 64, dark: false))
        let json = try XCTUnwrap(engine.poseByJSON(key: "t-whole", dt: 1.0 / 60, px: 64, dark: false))
        XCTAssertEqual(fast.outline, json.outline, "the outline is the bot's own")
        XCTAssertEqual(fast.foot, json.foot)
        XCTAssertEqual(fast.eyes.count, json.eyes.count, "both eyes")
        XCTAssertEqual(fast.eyes.map(\.count), json.eyes.map(\.count))
        XCTAssertGreaterThan(fast.outline.count, 20)
        XCTAssertFalse(fast.fill.isEmpty)
    }

    /// What a frame costs on the main actor, the step and the read: printed for the handover, bounded loosely.
    func testAnimatedFramePreparationCost() async {
        let animator = FaceAnimator.shared
        let key = "test-frame-actor"
        let samples = 240
        let look = BotFaceView.look(name: "Alpha", face: nil)
        let start = CACurrentMediaTime()
        var completed = 0
        for _ in 0..<samples {
            if let frame = await animator.frame(key: key, look: look, name: "Alpha", face: nil, mood: "thinking", size: 64, dark: false, dt: 1.0 / 60),
               !frame.body.isEmpty && !frame.eyes.isEmpty { completed += 1 }
        }
        let cost = (CACurrentMediaTime() - start) * 1000 / Double(samples)
        print(String(format: "MASCOT worker pose and paths ms=%.3f over %d frames", cost, samples))
        await animator.drop(key)
        XCTAssertEqual(completed, samples)
    }

    func testWhatAFrameCosts() {
        let engine = FaceEngine.shared
        let sizes: [Double] = [48, 64, 76]
        for i in sizes.indices { engine.make(key: "t-cost-\(i)", name: ["MOSS", "Alpha", "Pip"][i], face: BotFaceSpec(shape: "cup", color: "coral"), mood: "thinking") }
        defer { for i in sizes.indices { engine.drop(key: "t-cost-\(i)") } }
        func time(_ frame: (String, Double) -> FacePose?) -> Double {
            for _ in 0..<30 { for (i, px) in sizes.enumerated() { _ = frame("t-cost-\(i)", px) } }
            let n = 600
            let t0 = CACurrentMediaTime()
            for _ in 0..<n { for (i, px) in sizes.enumerated() { _ = frame("t-cost-\(i)", px) } }
            return (CACurrentMediaTime() - t0) * 1000 / Double(n * sizes.count)
        }
        let fast = time { engine.pose(key: $0, dt: 1.0 / 60, px: $1, dark: false) }
        let json = time { engine.poseByJSON(key: $0, dt: 1.0 / 60, px: $1, dark: false) }
        print(String(format: "MASCOT frame ms=%.3f json_ms=%.3f (per face, step and read, %@)", fast, json, ProcessInfo.processInfo.operatingSystemVersionString))
        XCTAssertLessThan(fast, 4, "a frame stays well inside 16.7 ms")
    }

    func testStoredSeedDrawsTheSameFaceBeforeAndAfterRename() throws {
        let engine = FaceEngine.shared
        XCTAssertTrue(engine.ready)
        let seed: UInt32 = 2_468_135_791
        let spec = BotFaceSpec(seed: seed)
        engine.make(key: "t-seed-before", name: "Juniper", face: spec, mood: "idle")
        engine.make(key: "t-seed-after", name: "Totally Different Name", face: spec, mood: "idle")
        defer {
            engine.drop(key: "t-seed-before")
            engine.drop(key: "t-seed-after")
        }
        let before = try XCTUnwrap(engine.pose(key: "t-seed-before", dt: 0, px: 64, dark: false))
        let after = try XCTUnwrap(engine.pose(key: "t-seed-after", dt: 0, px: 64, dark: false))
        XCTAssertEqual(before.fill, after.fill)
        XCTAssertEqual(before.outline, after.outline)
        XCTAssertEqual(before.foot, after.foot)
        XCTAssertEqual(before.eyes, after.eyes)
        XCTAssertEqual(
            CardPalette.botAccent(name: "Juniper", face: spec),
            CardPalette.botAccent(name: "Totally Different Name", face: spec),
            "card accent also stays the same after rename when seed is set"
        )
    }
}
