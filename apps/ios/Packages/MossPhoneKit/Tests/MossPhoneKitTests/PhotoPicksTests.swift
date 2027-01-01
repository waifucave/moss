import UIKit
import XCTest
@testable import MossPhoneKit

/// Photos picked in the keyboard's place: each goes into the message once, in the order it was picked, and none is left behind.
@MainActor
final class PhotoPicksTests: XCTestCase {
    /// A library whose photos come when the test says so.
    @MainActor private final class Library {
        private var waits: [String: CheckedContinuation<Data?, Never>] = [:]
        private(set) var asked: [String] = []
        func fetch(_ photo: PickedPhoto, _: PhotoFetch) async -> Data? {
            asked.append(photo.id)
            return await withCheckedContinuation { waits[photo.id] = $0 }
        }
        func comes(_ id: String, _ data: Data?) async {
            await until { self.waits[id] != nil }
            waits.removeValue(forKey: id)?.resume(returning: data)
        }
    }
    private static func until(_ done: () -> Bool) async { for _ in 0..<1000 where !done() { try? await Task.sleep(for: .milliseconds(5)) } }
    private let library = Library(), client = FakeEngineClient(scenario: .idle)
    private lazy var model = ConversationModel(source: .bot(SampleData.bots[0]), client: client)

    private func photo(_ id: String) -> PickedPhoto { PickedPhoto(id: id, from: NSItemProvider()) }
    private func picture(_ side: CGFloat = 8) -> Data {
        let format = UIGraphicsImageRendererFormat.default(); format.scale = 1
        return UIGraphicsImageRenderer(size: CGSize(width: side, height: side), format: format).pngData { UIColor.gray.setFill(); $0.fill(CGRect(x: 0, y: 0, width: side, height: side)) }
    }
    private func pick(_ ids: String...) { model.pick(ids.map(photo), fetch: library.fetch) }
    private func side(_ image: StagedImage) -> CGFloat? { model.copy(of: image.path).flatMap { UIImage(contentsOfFile: $0.path(percentEncoded: false)) }?.size.width }

    func testTheyStandInTheOrderTheyWerePickedWhicheverComesFirst() async {
        pick("a"); pick("a", "b"); pick("a", "b", "c")
        XCTAssertEqual(model.uploading.count, 3, "each shows that it is on its way from the press on")
        XCTAssertFalse(model.canSend)
        await library.comes("c", picture(30)); await library.comes("a", picture(10))
        await Self.until { self.model.staged.count == 2 }
        await library.comes("b", picture(20))
        await Self.until { self.model.uploading.isEmpty }
        XCTAssertEqual(model.staged.map(side), [10, 20, 30])
        XCTAssertEqual(model.pickedPhotos.map(\.id), ["a", "b", "c"])
        XCTAssertEqual(library.asked.sorted(), ["a", "b", "c"], "none is read twice")
        // Another press takes one out.
        pick("a", "c")
        XCTAssertEqual(model.staged.map(side), [10, 30])
        // And so does the cross on its picture.
        model.unstage(model.staged[0])
        XCTAssertEqual(model.pickedPhotos.map(\.id), ["c"])
    }

    func testOneTakenOutOnItsWayIsDropped() async {
        pick("a", "b")
        pick("b")
        XCTAssertEqual(model.uploading.count, 1)
        model.stopComing(model.uploading[0])
        XCTAssertEqual(model.pickedPhotos, [], "its cross in the message box takes it out of the photos too")
        await library.comes("a", picture()); await library.comes("b", picture())
        try? await Task.sleep(for: .milliseconds(100))
        XCTAssertTrue(model.staged.isEmpty)
        XCTAssertNil(model.errorText, "what nobody wants any more isn't said to have failed")
        // Picked again it comes once.
        pick("a")
        await library.comes("a", picture())
        await Self.until { self.model.uploading.isEmpty }
        XCTAssertEqual(model.staged.count, 1)
    }

    func testSendWaitsForThePhotosOnTheirWayAndGoesOnce() async {
        model.draft = "Look"
        pick("a", "b")
        XCTAssertTrue(model.waitsForPhotos)
        await model.sendWithPhotos()
        await model.sendWithPhotos()
        XCTAssertTrue(model.sendsWhenHere)
        await library.comes("a", picture())
        await Self.until { self.model.staged.count == 1 }
        var sent = await client.sent
        XCTAssertTrue(sent.isEmpty, "not without the second one")
        await library.comes("b", picture())
        await Self.until { self.model.draft.isEmpty }
        sent = await client.sent
        XCTAssertEqual(sent.map(\.text), ["Look"])
        let along = await client.sentPictures
        XCTAssertEqual(along.map(\.count), [2])
        XCTAssertTrue(model.staged.isEmpty)
        XCTAssertEqual(model.pickedPhotos, [], "a photo that was sent is picked no more")
        XCTAssertFalse(model.sendsWhenHere)
    }

    func testAPhotoThatCannotBeHadIsSaidAndTheMessageStays() async {
        model.draft = "Look"
        pick("a", "cloud")
        await model.sendWithPhotos()
        await library.comes("cloud", nil)
        await library.comes("a", picture())
        await Self.until { self.model.uploading.isEmpty }
        try? await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(model.errorText, "That picture couldn't be added.")
        XCTAssertEqual(model.pickedPhotos.map(\.id), ["a"])
        let sent = await client.sent
        XCTAssertTrue(sent.isEmpty, "not without a photo the person meant")
        XCTAssertEqual(model.draft, "Look")
        XCTAssertTrue(model.canSend)
        // One in a format that is no picture to this phone is refused the same way.
        pick("a", "odd")
        await library.comes("odd", Data("words".utf8))
        await Self.until { self.model.uploading.isEmpty }
        XCTAssertEqual(model.pickedPhotos.map(\.id), ["a"])
    }

    func testWordsWrittenAfterThePressKeepTheMessageHere() async {
        model.draft = "Look"
        pick("a")
        await model.sendWithPhotos()
        model.draft = "Look at"
        XCTAssertFalse(model.sendsWhenHere, "Send can be pressed again")
        await library.comes("a", picture())
        await Self.until { self.model.uploading.isEmpty }
        try? await Task.sleep(for: .milliseconds(50))
        let sent = await client.sent
        XCTAssertTrue(sent.isEmpty)
        XCTAssertEqual(model.staged.count, 1)
    }

    func testAMessageCarriesAsManyPicturesAsOnTheMac() async throws {
        XCTAssertEqual(StagingLimits.maxPicturesPerMessage, 8)
        for _ in 0..<3 { await model.stage(picture(), thumbnail: Data()) }
        XCTAssertEqual(model.photosMost, 5, "less what it already carries")
        let ids = (1...6).map(String.init)
        model.pick(ids.map(photo), fetch: library.fetch)
        XCTAssertEqual(model.pickedPhotos.map(\.id), Array(ids.prefix(5)))
        XCTAssertEqual(model.errorText, "A message can carry 8 pictures.")
        XCTAssertEqual(model.photosMost, 5, "the same while they are on their way")
        for id in ids.prefix(5) { await library.comes(id, picture()) }
        await Self.until { self.model.uploading.isEmpty }
        XCTAssertEqual(model.staged.count, 8)
        // From the camera or a paste neither.
        await model.pickPicture { XCTFail("it isn't even read"); return nil }
        XCTAssertEqual(model.staged.count, 8)
        // Without one there is room again.
        model.unstage(model.staged[0])
        XCTAssertTrue(model.takesPicture())
    }

    /// Apple's picker, opened again, names a picked photo without its picture.
    func testAPhotoPickedBeforeIsKnownAgain() async {
        let whole = NSItemProvider(item: picture() as NSData, typeIdentifier: "public.png"), bare = NSItemProvider()
        let first = model.photo("a", from: whole)
        model.pick([first], fetch: library.fetch)
        await library.comes("a", picture())
        await Self.until { self.model.uploading.isEmpty }
        model.pick([model.photo("a", from: bare)], fetch: library.fetch)
        XCTAssertEqual(model.staged.count, 1, "it isn't put in a second time")
        model.pick([], fetch: library.fetch)
        XCTAssertTrue(model.staged.isEmpty)
        XCTAssertIdentical(model.photo("a", from: bare).from, whole)
    }

    func testAPhotosPictureIsReadWhole() async {
        let data = picture(12)
        let read = await PhotoFetch().data(NSItemProvider(item: data as NSData, typeIdentifier: "public.png"))
        XCTAssertEqual(read, data)
        let none = await PhotoFetch().data(NSItemProvider())
        XCTAssertNil(none)
    }

    func testOneConversationHasThePhotosAtATime() {
        let keys = PhotoKeys.shared, other = ConversationModel(source: .bot(SampleData.bots[1]), client: client)
        defer { keys.close() }
        var turned = 0
        let watch = NotificationCenter.default.addObserver(forName: PhotoKeys.changed, object: nil, queue: nil) { _ in turned += 1 }
        defer { NotificationCenter.default.removeObserver(watch) }
        keys.show(for: model); keys.show(for: model)
        XCTAssertEqual(turned, 1)
        XCTAssertTrue(keys.open && keys.has(model))
        keys.close(unless: model)
        XCTAssertTrue(keys.has(model))
        XCTAssertFalse(keys.has(other))
        // Another conversation comes up over it: its message box stands over its own keyboard.
        keys.close(unless: other)
        XCTAssertFalse(keys.open)
        XCTAssertEqual(turned, 2)
    }
}
