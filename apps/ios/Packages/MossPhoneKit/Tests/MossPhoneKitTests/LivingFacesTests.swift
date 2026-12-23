import XCTest
@testable import MossPhoneKit

/// One bot in two places is one face: the same pose at the same moment; nobody watching, nothing worked out.
@MainActor
final class LivingFacesTests: XCTestCase {
    private let key = LivingFaces.Key(look: BotFaceView.look(name: "Alpha", face: nil), dark: false)
    private func seat(_ size: CGFloat, _ mood: BotFaceView.Mood = .thinking) -> LivingFaces.Seat { .init(size: size, mood: mood, interval: 1.0 / 30) }

    func testTwoPlacesShowOnePose() async throws {
        let faces = LivingFaces(), top = UUID(), panel = UUID()
        var a = faces.sit(top, at: key, name: "Alpha", spec: nil, seat: seat(64)).makeAsyncIterator()
        var b = faces.sit(panel, at: key, name: "Alpha", spec: nil, seat: seat(40)).makeAsyncIterator()
        XCTAssertEqual(faces.living, 1)
        var moved = false, before: CGAffineTransform?
        for _ in 0..<20 {
            _ = await a.next(); _ = await b.next()
            // The two are written in one go: what stands now is one moment of one bot.
            let one = try XCTUnwrap(faces.pose(key, size: 64)), two = try XCTUnwrap(faces.pose(key, size: 40))
            XCTAssertEqual(one.transform, two.transform)
            XCTAssertEqual(one.eyes.count, two.eyes.count)
            if let before, before != one.transform { moved = true }
            before = one.transform
        }
        XCTAssertTrue(moved, "the face moves")
        faces.leave(top, at: key); faces.leave(panel, at: key)
    }

    func testNobodyWatchingNothingIsWorkedOut() async throws {
        let faces = LivingFaces(), id = UUID()
        var frames = faces.sit(id, at: key, name: "Alpha", spec: nil, seat: seat(40)).makeAsyncIterator()
        for _ in 0..<3 { _ = await frames.next() }
        faces.leave(id, at: key)
        XCTAssertEqual(faces.living, 0)
        try await Task.sleep(for: .milliseconds(100))
        let stood = try XCTUnwrap(faces.pose(key, size: 40)).transform
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(faces.pose(key, size: 40)?.transform, stood, "it stands as it was left")
        // Back again: the pose it stood in comes first.
        var again = faces.sit(UUID(), at: key, name: "Alpha", spec: nil, seat: seat(40)).makeAsyncIterator()
        let first = await again.next()
        XCTAssertEqual(first?.transform, stood)
    }

    func testWhatABotDoesIsShownBeforeWhatItIs() {
        XCTAssertEqual(LivingFaces.shown([.idle, .thinking]), .thinking)
        XCTAssertEqual(LivingFaces.shown([.asking, .working]), .asking)
        XCTAssertEqual(LivingFaces.shown([.idle, .asleep]), .asleep)
        XCTAssertEqual(LivingFaces.shown([]), .idle)
    }

    func testThePanelAsksForFewerPictures() {
        for mood in [BotFaceView.Mood.idle, .asleep, .thinking] {
            XCTAssertGreaterThan(BotFaceView.panelInterval(mood: mood), BotFaceView.frameInterval(mood: mood))
        }
    }
}
