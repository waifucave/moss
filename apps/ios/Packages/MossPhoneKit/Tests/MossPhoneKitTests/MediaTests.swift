import AVKit
import XCTest
@testable import MossPhoneKit

@MainActor
final class MediaTests: XCTestCase {
    func testFramesAreReadOnDemandFromBytesAndFile() async throws {
        let data = SampleData.lake
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".gif")
        try data.write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }
        XCTAssertTrue(GIFInput.matches(data))
        XCTAssertFalse(GIFInput.matches(SampleData.lakePreview))
        for input in [GIFInput.bytes(data), .file(url)] {
            let reader = GIFReader(input, pixels: 60)
            var seen: [Data] = []
            for _ in 0..<5 {
                let next = await reader.next()
                let frame = try XCTUnwrap(next)
                XCTAssertEqual(frame.seconds, 0.45, accuracy: 0.001)
                XCTAssertLessThanOrEqual(frame.image.size.width, 60)
                seen.append(try XCTUnwrap(frame.image.pngData()))
            }
            XCTAssertNotEqual(seen[0], seen[1])
            XCTAssertNotEqual(seen[1], seen[2])
            XCTAssertEqual(seen[0], seen[4])
        }
        let jpeg = await GIFReader(.bytes(SampleData.lakePreview), pixels: 60).next()
        XCTAssertNil(jpeg)
    }

    func testAMovingPictureComesByItselfOnMobileDataOnlyWhenItIsSmall() {
        let mega: Int64 = 1024 * 1024
        XCTAssertTrue(Fetches.byItself(3 * mega, metered: true))
        XCTAssertFalse(Fetches.byItself(3 * mega + 1, metered: true))
        XCTAssertFalse(Fetches.byItself(nil, metered: true))
        XCTAssertTrue(Fetches.byItself(20 * mega, metered: false))
        XCTAssertTrue(Fetches.byItself(nil, metered: false))
        XCTAssertFalse(Fetches.byItself(Fetches.large + 1, metered: false))
    }

    func testPlaybackUsesSystemRoutesForSoundAndVideoAndDoesNotStartOnASwipe() {
        for name in ["Recording.wav", "Recording.MP3", "Harbour.mp4"] {
            let sound = name != "Harbour.mp4"
            XCTAssertEqual(ZoomedFile.kind(name), sound ? .sound : .film)
            let url = FileManager.default.temporaryDirectory.appendingPathComponent(name)
            let player = Film(url, soundOnly: sound)
            XCTAssertTrue(player.player.allowsExternalPlayback)
            XCTAssertEqual(player.player.audiovisualBackgroundPlaybackPolicy, .continuesIfPossible)
            XCTAssertEqual(PlaybackRoutes.picker(video: !sound).prioritizesVideoDevices, !sound)
            XCTAssertFalse(player.runs)
            player.end()
            let page = ZoomedPage(ZoomedFile(id: name, name: name, film: true, preview: { nil }, sound: sound) {
                XCTFail("Swiping to media must not fetch it")
                return nil
            })
            page.stand(pressed: false) {}
            XCTAssertFalse(page.comes)
            XCTAssertNil(page.playing)
            page.end()
        }
    }
}
