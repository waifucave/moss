import QuartzCore
import SwiftUI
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

    func testABotWithNothingToDoMovesCalmlyWhileThePhoneSavesItsBattery() {
        XCTAssertEqual(BotFaceView.interval(mood: .idle, inPanel: false, saving: true), 1.0 / 15, accuracy: 1e-9)
        XCTAssertEqual(BotFaceView.interval(mood: .idle, inPanel: false, saving: false), 1.0 / 30, accuracy: 1e-9)
        for panel in [false, true] {
            for mood in [BotFaceView.Mood.working, .asking, .thinking, .asleep] {
                XCTAssertEqual(BotFaceView.interval(mood: mood, inPanel: panel, saving: true), BotFaceView.interval(mood: mood, inPanel: panel, saving: false))
            }
        }
    }

    func testAFaceIsCoveredByAPageOverAllOfItOnly() {
        let face = CGRect(x: 160, y: 60, width: 72, height: 72)
        XCTAssertTrue(FaceCover.covers(face, with: CGRect(x: 0, y: 0, width: 402, height: 874)))
        XCTAssertFalse(FaceCover.covers(face, with: CGRect(x: 0, y: 437, width: 402, height: 437)), "a sheet at half height leaves it in sight")
        XCTAssertFalse(FaceCover.covers(face, with: CGRect(x: 0, y: 90, width: 402, height: 784)), "a part of it still shows")
    }

    /// The view that draws a moving face and the page's own drawing of a still one show the same picture, in every material, light and dark. Both are printed,
    /// one beside the other.
    func testAMovingFaceLooksAsItDoesStandingStill() async throws {
        let side = 64 * BotFaceView.canvasScale, scale: CGFloat = 3
        let cells: [(String?, String, Bool)] = [nil, "glow", "clay", "glass", "fold"].flatMap { m in [(m, "tile", false), (m, "drop", true)] }
        let format = UIGraphicsImageRendererFormat(); format.scale = scale; format.opaque = false
        var pairs: [(UIImage, UIImage, Bool)] = []
        for (material, shape, dark) in cells {
            let key = UUID().uuidString, face = BotFaceSpec(shape: shape, color: "coral", material: material), look = BotFaceView.look(name: "Alpha", face: face)
            var last: FaceAnimator.Frame?
            for _ in 0..<40 { last = await FaceAnimator.shared.frame(key: key, look: look, name: "Alpha", face: face, mood: "thinking", size: 64, dark: dark, dt: 1.0 / 30) }
            await FaceAnimator.shared.drop(key)
            let pose = try XCTUnwrap(last)
            let page = ImageRenderer(content: Canvas { context, bounds in pose.draw(in: &context, bounds: bounds) }.frame(width: side, height: side))
            page.scale = scale
            let still = try XCTUnwrap(page.uiImage)
            let standing = StandingFace(); standing.pose = pose
            let view = FaceCanvas(standing)
            view.frame = CGRect(x: 0, y: 0, width: side, height: side)
            view.shows(MovingFace(look: look, name: "Alpha", face: face, mood: .thinking, dark: dark, size: 64, inPanel: false, contour: false, stands: "", standing: standing))
            let moving = UIGraphicsImageRenderer(size: CGSize(width: side, height: side), format: format).image { _ in view.draw(view.bounds) }
            view.ends()
            pairs.append((still, moving, dark))
            let a = try pixels(still), b = try pixels(moving)
            XCTAssertEqual(a.count, b.count)
            let apart = zip(a, b).map { abs(Int($0) - Int($1)) }
            // The two renderers round an edge differently; the surfaces are the same.
            let off = apart.filter { $0 > 12 }.count
            print("MASCOT same \(material ?? "flat") \(dark ? "dark" : "light"): mean \(String(format: "%.3f", Double(apart.reduce(0, +)) / Double(apart.count))) of 255, off \(off) of \(apart.count), most \(apart.max() ?? 0)")
            XCTAssertLessThan(Double(off) / Double(apart.count), 0.01, "\(material ?? "flat")")
        }
        let sheet = UIGraphicsImageRenderer(size: CGSize(width: side * 5, height: side * 4), format: format).image { c in
            for (i, pair) in pairs.enumerated() {
                let x = CGFloat(i / 2) * side, y = CGFloat(i % 2) * 2 * side
                (pair.2 ? UIColor.black : UIColor.white).setFill()
                c.fill(CGRect(x: x, y: y, width: side, height: side * 2))
                pair.0.draw(at: CGPoint(x: x, y: y)); pair.1.draw(at: CGPoint(x: x, y: y + side))
            }
        }
        let text = Array(try XCTUnwrap(sheet.pngData()).base64EncodedString())
        print("IW @@BEGIN test moss-faces-still-over-moving.png \(text.count)")
        for i in stride(from: 0, to: text.count, by: 300) { print("IW @@D \(String(text[i..<min(i + 300, text.count)]))") }
        print("IW @@END moss-faces-still-over-moving.png")
    }

    private func pixels(_ image: UIImage) throws -> [UInt8] {
        let cg = try XCTUnwrap(image.cgImage), w = Int((64 * BotFaceView.canvasScale * 3).rounded(.down))
        var data = [UInt8](repeating: 0, count: w * w * 4)
        let space = try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB))
        try data.withUnsafeMutableBytes { raw in
            let context = try XCTUnwrap(CGContext(data: raw.baseAddress, width: w, height: w, bitsPerComponent: 8, bytesPerRow: w * 4, space: space,
                                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
            context.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: w))
        }
        return data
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
        let live = try XCTUnwrap(library.personalCut(stillSize: nil))
        XCTAssertTrue(live === library.personalCut(stillSize: nil))
        let still = try XCTUnwrap(library.personalCut(stillSize: 24))
        XCTAssertEqual(live.recipe.back, still.recipe.back)
        XCTAssertEqual(live.recipe.seam, still.recipe.seam)
        XCTAssertEqual(live.recipe.back, library.personalCut(stillSize: 64)?.recipe.back)
        XCTAssertFalse(live.pieces.isEmpty)
        XCTAssertFalse(still.pieces.isEmpty)
    }

    func testSessionIdentityDoesNotChangeTheDrawing() throws {
        func paint(_ id: String) throws -> Data {
            let row = SessionRow(id: id, computer: "Studio", status: .idle, startedAt: 0, updatedAt: 0)
            let frame = ShardFrame(row: row, size: 64, time: nil).environment(\.colorScheme, .dark)
            return try XCTUnwrap(ImageRenderer(content: frame).uiImage?.pngData())
        }
        let first = try paint("c1")
        XCTAssertEqual(first, try paint("c2"))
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

    func testDarkSleepingFacesKeepTheirEyesVisible() throws {
        let engine = FaceEngine.shared
        defer { engine.drop(key: "t-sleep") }
        for (color, expected) in [("lime", "rgb(146,180,61)"), ("#2A0040", "rgb(134,113,148)"), ("#000000", "rgb(224,224,229)")] {
            engine.make(key: "t-sleep", name: "Onyx", face: BotFaceSpec(color: color), mood: "asleep")
            _ = engine.pose(key: "t-sleep", dt: 1.5, px: 44, dark: true)
            let pose = try XCTUnwrap(engine.pose(key: "t-sleep", dt: 1.5, px: 44, dark: true))
            XCTAssertEqual(pose.fill, expected)
            XCTAssertEqual(pose.eyes.count, 2)
        }
    }

    func testCapsuleAndUnknownEyes() throws {
        let engine = FaceEngine.shared
        defer { engine.drop(key: "t-eyes") }
        func eyes(_ kind: String?) throws -> [[Double]] {
            engine.make(key: "t-eyes", name: "MOSS", face: BotFaceSpec(eyes: kind), mood: "idle")
            return try XCTUnwrap(engine.pose(key: "t-eyes", dt: 0, px: 64, dark: false)).eyes
        }
        let original = try eyes(nil)
        XCTAssertEqual(try eyes("future"), original)
        let capsule = try eyes("capsule")
        XCTAssertEqual(capsule.count, 2)
        XCTAssertNotEqual(capsule, original)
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

extension FaceFrameTests {
    /// Measure the actual worker and Canvas drawing together, including the clip and rim.
    func testMaterialFrameCosts() async throws {
        let animator = FaceAnimator.shared
        for size: CGFloat in [24, 120] {
            for material in ["glow", "clay", "glass", "fold"] {
                let key = UUID().uuidString
                let face = BotFaceSpec(shape: "tile", color: "coral", material: material)
                let look = BotFaceView.look(name: "tile", face: face)
                var times: [Double] = []
                for i in 0..<70 {
                    let start = CACurrentMediaTime()
                    let next = await animator.frame(key: key, look: look, name: "tile", face: face,
                                                    mood: "thinking", size: size, dark: false, dt: 1.0 / 30)
                    let frame = try XCTUnwrap(next)
                    XCTAssertEqual(frame.glow?.finish.rawValue, material)
                    let side = size * BotFaceView.canvasScale
                    let renderer = ImageRenderer(content: Canvas { context, bounds in
                        frame.draw(in: &context, bounds: bounds)
                    }.frame(width: side, height: side))
                    XCTAssertNotNil(renderer.cgImage)
                    if i >= 10 { times.append((CACurrentMediaTime() - start) * 1_000_000) }
                }
                await animator.drop(key)
                times.sort()
                print("FACE_COST \(material) size=\(size) worker and raster microseconds median=\(Int(times[30])) p95=\(Int(times[56]))")
            }
        }
    }
}
