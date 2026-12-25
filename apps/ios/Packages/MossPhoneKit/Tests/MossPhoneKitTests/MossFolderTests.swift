import XCTest
@testable import MossPhoneKit

final class MossFolderTests: XCTestCase {
    func testAFolderSaysWhatItHoldsAndLeavesOutTheSystemsOwn() async throws {
        let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: root) }
        for dir in ["a/b", "Inbox", ".Trash"] { try FileManager.default.createDirectory(at: root.appending(path: dir), withIntermediateDirectories: true) }
        var now = await MossFolder.holds(root)
        XCTAssertEqual(now.words, "Empty")
        for file in ["Inbox/x.pdf", ".Trash/y.txt", "one.txt"] { try Data(count: 1_000).write(to: root.appending(path: file)) }
        now = await MossFolder.holds(root)
        XCTAssertEqual(now, .init(files: 1, bytes: 1_000))
        try Data(count: 500).write(to: root.appending(path: "a/b/two.txt"))
        now = await MossFolder.holds(root)
        XCTAssertEqual(now, .init(files: 2, bytes: 1_500))
        XCTAssertTrue(now.words.hasPrefix("2 files, "))
    }

    func testWhatIsArrivingIsNotInTheFolder() {
        XCTAssertFalse(MossFolder.arriving.path().hasPrefix(MossFolder.root.path()))
        XCTAssertEqual(MossFolder.inFiles?.scheme, "shareddocuments")
    }
}
