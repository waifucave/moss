import XCTest
@testable import MossPhoneKit

/// Which pictures stand together in one row.
@MainActor
final class PhotoRowTests: XCTestCase {
    private func file(_ n: Int, _ name: String, picture: Bool = true) -> ChatReplyFile { ChatReplyFile(n: n, name: name, picture: picture, state: "ok") }
    private func said(_ id: String, _ text: String, _ files: [ChatReplyFile] = [], of message: String? = "m1-aaaaa") -> ChatMessage {
        var m = ChatMessage(id: id, role: .bot, text: text, at: 1, files: files)
        m.message = message; m.withMessage = text.isEmpty
        return m
    }
    private func names(_ m: ChatMessage) -> [String] { m.files.map { [$0.name, $0.title, $0.caption].compactMap { $0 }.joined(separator: " ") } }
    private func block(_ items: String) -> String { "```moss-bot\n{\"type\":\"photos\",\"items\":[\(items)]}\n```" }

    func testTwoOrMoreAreARowAndOneIsNot() {
        XCTAssertEqual(PhotoRows.row(said("s#1", "", [file(1, "a.jpg")])).count, 0)
        XCTAssertEqual(PhotoRows.row(said("s#1", "", [file(1, "a.jpg"), file(2, "plan.pdf", picture: false), file(3, "b.jpg")])).map(\.name), ["a.jpg", "b.jpg"])
        // An old conversation, from before messages had ids, shows it too; a coding session doesn't.
        XCTAssertEqual(PhotoRows.row(said("s#1", "Look", [file(1, "a.jpg"), file(2, "b.jpg")], of: nil)).count, 2)
        XCTAssertEqual(PhotoRows.row(ChatMessage(id: "s#1", role: .agent, text: "", at: 1, files: [file(1, "a.jpg"), file(2, "b.jpg")])).count, 0)
        XCTAssertEqual(PhotoRows.row(ChatMessage(id: "s#1", role: .user, text: "", at: 1, files: [file(1, "a.jpg"), file(2, "b.jpg")])).count, 0)
    }

    /// Each picture of another event is still fetched by its own, and opens out of its own place.
    func testMoreThanOneEventHoldsAreOneRow() {
        let all = [said("s#1", "Here they are."), said("s#2", "", [file(1, "a.jpg"), file(2, "plan.pdf", picture: false)]), said("s#3", "", [file(1, "b.jpg"), file(2, "list.pdf", picture: false)]), said("s#4", "", [file(1, "c.jpg")])]
        let got = PhotoRows.joined(all)
        XCTAssertEqual(got.map(names), [[], ["a.jpg", "b.jpg", "c.jpg", "plan.pdf"], ["list.pdf"]])
        XCTAssertEqual(got[1].files.map(\.of), [nil, "s#3", "s#4", nil])
        XCTAssertEqual(got[1].files.map { ZoomedFile.place($0, in: got[1]) }, ["s#2/file1", "s#3/file1", "s#4/file1", "s#2/file2"])
        XCTAssertEqual(got[1].files.map { KeptFiles.key($0, got[1]) }, ["s#2/1", "s#3/1", "s#4/1", "s#2/2"])
        XCTAssertEqual(PhotoRows.joined(got + [all[3]]).map(names), got.map(names), "read once more it is the same")
        // The page finds the row a picture of another event stands in.
        XCTAssertEqual(PhotoRows.holder(of: "s#4", in: RowBlocks().of(all, whole: false))?.row, "s#2")
    }

    /// Twelve sent without words are two events, and the first is the message itself: still one row, each opened from its own event.
    func testTwelveSentWithoutWordsAreOneRow() {
        var first = said("s#1", "", (1...10).map { file($0, "\($0).jpg") })
        first.withMessage = false
        let got = PhotoRows.joined([first, said("s#2", "", [file(1, "11.jpg"), file(2, "12.jpg")])])
        XCTAssertEqual(got.map(names), [(1...12).map { "\($0).jpg" }])
        XCTAssertEqual(got[0].files.map { KeptFiles.key($0, got[0]) }, (1...10).map { "s#1/\($0)" } + ["s#2/1", "s#2/2"])
        // Taken back, it is the line that says so.
        first.takenBack = true; first.files = []
        XCTAssertEqual(PhotoRows.joined([first]).map(\.id), ["s#1"])
    }

    func testABlockAboutTheFilesSentWithItGivesThemItsTitles() {
        let got = PhotoRows.joined([said("s#1", "Look.\n\n" + block(#"{"file":2,"title":"Beach","caption":"At dusk"}"#)), said("s#2", "", [file(1, "plan.pdf", picture: false), file(2, "a.jpg"), file(3, "b.jpg")])])
        XCTAssertTrue(got[0].photosBelow)
        XCTAssertEqual(names(got[1]), ["a.jpg", "b.jpg Beach At dusk", "plan.pdf"])
    }

    func testABlockWithItsOwnPicturesIsOneRow() {
        let files = [file(1, "a.jpg"), file(2, "b.jpg"), file(3, "plan.pdf", picture: false), file(4, "c.jpg")]
        let text = block(#"{"file":2,"title":"Hill"},{"file":9}"#) + "\n\nAnd\n\n" + block(#"{"file":1}"#), blocks = PhotoRows.blocks(text)
        XCTAssertEqual(PhotoRows.row(blocks, at: 0, files).map { [$0.name, $0.title ?? "", $0.state] }, [["b.jpg", "Hill", "ok"], ["", "", "missing"]])
        XCTAssertEqual(PhotoRows.row(blocks, at: 1, files).map(\.name), ["a.jpg", "c.jpg"])
        XCTAssertEqual(PhotoRows.standing(said("s#1", text, files, of: nil)).map(\.name), ["b.jpg", "a.jpg", "c.jpg", "plan.pdf"])
    }

    /// The swipe between open pictures goes as the page stands: the row, then what is under it.
    func testTheSwipeGoesAsThePageStands() {
        XCTAssertEqual(PhotoRows.standing(said("s#1", "", [file(1, "a.jpg"), file(2, "film.mp4", picture: false), file(3, "b.jpg")])).map(\.name), ["a.jpg", "b.jpg", "film.mp4"])
    }

    /// One that came without a small picture gets the library's, and keeps its place until then.
    func testAPictureWithoutASmallOneGetsTheLibrarys() async {
        let client = FakeEngineClient(scenario: .keptFiles), kept = KeptFiles(client: client, fetches: Fetches())
        let id = SampleData.keptFiles[3].id
        FetchedFiles.drop(id)
        await kept.look(ChatReplyFile(n: 9, name: "Harbour.jpg", picture: true, state: "ok", file: id))
        XCTAssertNotNil(kept.small[id])
    }
}
