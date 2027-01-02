import Foundation
import XCTest
@testable import MossPhoneKit

/// The engine's notices on the phone: the desktop's words, the list's rules, and the calls the screens make.
@MainActor
final class NoticesTests: XCTestCase {
    private func n(_ id: String, _ at: Int64, seen: Bool = false) -> EngineNotice { EngineNotice(id: id, text: "text \(id)", at: at, seen: seen) }

    /// The desktop's `NOTICE_WORDS`, read from the repository's view.ts, so a word cannot drift.
    func testTheWordsAreTheDesktops() throws {
        var url = URL(fileURLWithPath: #filePath)
        for _ in 0..<7 { url.deleteLastPathComponent() }  // …/apps/ios/Packages/MossPhoneKit/Tests/MossPhoneKitTests/<file>
        let words = try DesktopWords(root: url)
        url.appendPathComponent("apps/moss/src/shared/view.ts")
        guard FileManager.default.fileExists(atPath: url.path) else { XCTFail("NOTICES view.ts is missing at \(url.path)"); return }
        let whole = try String(contentsOf: url, encoding: .utf8)
        guard let start = whole.range(of: "NOTICE_WORDS = {"), let end = whole.range(of: "} as const", range: start.upperBound..<whole.endIndex) else {
            XCTFail("NOTICES NOTICE_WORDS was not found in view.ts"); return
        }
        let block = String(whole[start.upperBound..<end.lowerBound])
        func check(_ key: String, _ english: String) throws {
            let id = "moss.bots.notice_words.\(key)"
            XCTAssertTrue(block.contains("get \(key)() { return windowText(\"\(id)\"); }"), "\(id) is not the getter for \(key)")
            try words.check(id, english)
        }
        try check("row", NoticeWords.row)
        try check("title", NoticeWords.title)
        try check("dismiss", NoticeWords.dismiss)
        try check("dismissAll", NoticeWords.dismissAll)
        try check("repeats", NoticeWords.repeatsTemplate)
        try check("more", NoticeWords.moreTemplate)
        try check("unseen", NoticeWords.unseenTemplate)
        print("NOTICES parity ok: \(block.replacingOccurrences(of: "\n", with: " "))")
    }

    func testTheDetailLineHasNamesRepeatsAndMore() {
        XCTAssertNil(n("a", 1).detail)
        XCTAssertEqual(EngineNotice(id: "a", text: "t", names: "\"Laptop\"", more: 2, count: 3).detail, "\"Laptop\" · said 3 times · and 2 more")
        XCTAssertEqual(EngineNotice(id: "a", text: "t", count: 2).detail, "said 2 times")
        XCTAssertEqual(EngineNotice(id: "a", text: "t", more: 5).detail, "and 5 more")
        XCTAssertEqual(NoticeWords.unseen(3), "3 unseen")
    }

    func testAChangeReplacesByIdOrInsertsNewestFirst() {
        let list = [n("b", 20), n("a", 10)]
        let replaced = list.applying([n("a", 30, seen: true)], gone: false)
        XCTAssertEqual(replaced.map(\.id), ["a", "b"])
        XCTAssertTrue(replaced[0].seen)
        XCTAssertEqual(list.applying([n("c", 40)], gone: false).map(\.id), ["c", "b", "a"])
    }

    func testWarningsStandBeforeWhatElseMossHasToSay() {
        let list = [EngineNotice(id: "b", text: "b", at: 3), EngineNotice.warning(.plan, id: "w", title: "95 % is used", said: "They start nothing.", at: 2), EngineNotice(id: "a", text: "a", at: 1)]
        XCTAssertEqual(list.warningsFirst.map(\.id), ["w", "b", "a"])
    }

    func testGoneRemovesByIdAndAnUnknownOneChangesNothing() {
        let list = [n("b", 20), n("a", 10)]
        XCTAssertEqual(list.applying([n("b", 20)], gone: true).map(\.id), ["a"])
        XCTAssertEqual(list.applying([n("zz", 1)], gone: true), list)
    }

    func testTheListIsAtMost200() {
        XCTAssertEqual([EngineNotice]().applying((1...250).map { n("n\($0)", Int64($0)) }, gone: false).count, noticesMax)
    }

    func testTheModelReadsTheListAndAppliesEvents() async {
        let m = NoticesModel(client: FakeEngineClient(scenario: .notices))
        await m.load()
        XCTAssertEqual(m.notices.map(\.id), ["n3", "n2", "n1"])
        XCTAssertEqual(m.unseen, 2)
        m.apply(.noticesChanged([n("n9", SampleData.now)], gone: false))
        XCTAssertEqual(m.notices.first?.id, "n9")
        m.apply(.noticesChanged([n("n9", SampleData.now)], gone: true))
        XCTAssertEqual(m.notices.count, 3)
    }

    func testAnEmptyEngineShowsNoRow() async {
        let m = NoticesModel(client: FakeEngineClient(scenario: .idle))
        await m.load()
        XCTAssertTrue(m.notices.isEmpty)
    }

    func testAnOfflineDismissalKeepsTheList() async {
        let c = FakeEngineClient(scenario: .notices)
        let m = NoticesModel(client: c)
        await m.load()
        let shown = m.notices
        await c.setConnection(.unreachable(since: nil))
        await m.dismissAll()
        XCTAssertEqual(m.notices, shown)
        XCTAssertNotNil(m.dismissalError)
    }

    func testOpeningTheListMarksAllSeenAndDismissSendsItsId() async {
        let c = FakeEngineClient(scenario: .notices)
        let m = NoticesModel(client: c)
        await m.load()
        await m.openedList()
        XCTAssertEqual(m.unseen, 0)
        var calls = await c.noticeCalls
        XCTAssertEqual(calls.map { "\($0.call):\($0.id ?? "all")" }, ["seen:all"])
        await m.dismiss("n2")
        XCTAssertEqual(m.notices.map(\.id), ["n3", "n1"])
        await m.dismissAll()
        XCTAssertTrue(m.notices.isEmpty)
        calls = await c.noticeCalls
        XCTAssertEqual(calls.map { "\($0.call):\($0.id ?? "all")" }, ["seen:all", "dismiss:n2", "dismiss:all"])
    }
}
