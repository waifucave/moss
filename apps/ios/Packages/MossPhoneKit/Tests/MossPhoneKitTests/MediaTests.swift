import AVKit
import XCTest
@testable import MossPhoneKit

@MainActor
final class MediaTests: XCTestCase {
    /// A film this phone can't play is said to be one, where its page stood black; one it can play is taken.
    func testAFilmThePhoneCannotPlayIsSaid() async throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let broken = folder.appending(path: "Walk.mp4"), tone = folder.appending(path: "Tone.wav")
        try Data("not a film".utf8).write(to: broken)
        // A second's fifth of silence: 8 kHz, one byte a sample.
        var wav = Data("RIFF".utf8)
        func put(_ n: UInt32, _ bytes: Int) { withUnsafeBytes(of: n.littleEndian) { wav.append(contentsOf: $0.prefix(bytes)) } }
        put(36 + 1600, 4); wav.append(Data("WAVEfmt ".utf8)); put(16, 4); put(1, 2); put(1, 2); put(8000, 4); put(8000, 4); put(1, 2); put(8, 2)
        wav.append(Data("data".utf8)); put(1600, 4); wav.append(Data(repeating: 128, count: 1600))
        try wav.write(to: tone)
        let playable = await Film.plays(tone), unplayable = await Film.plays(broken)
        XCTAssertEqual([playable, unplayable], [true, false])
        let page = ZoomedPage(ZoomedFile(id: "w", name: "Walk.mp4", film: true, preview: { nil }) { broken })
        page.stand(pressed: true) {}
        for _ in 0..<400 where !page.unplayable { try? await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(page.unplayable)
        XCTAssertNil(page.playing)
        XCTAssertFalse(page.comes)
        page.end()
    }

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
