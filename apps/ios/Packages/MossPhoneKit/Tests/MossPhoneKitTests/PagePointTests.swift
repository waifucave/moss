import XCTest
@testable import MossPhoneKit

/// Pointing at a part of a watched page, by the same rules as the desktop's `point.ts`, and the page's size.
@MainActor
final class PagePointTests: XCTestCase {
    private func part(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat, _ kind: String = "button", _ name: String = "") -> PagePart { PagePart(at: CGRect(x: x, y: y, width: w, height: h), kind: kind, name: name) }
    private func page(_ parts: [PagePart] = []) -> PageReading { PageReading(title: "Shop", url: "https://example.com/shop", size: CGSize(width: 400, height: 300), parts: parts, picture: Data()) }
    private func until(_ what: String, _ there: () async -> Bool) async {
        for _ in 0..<400 { if await there() { return }; try? await Task.sleep(for: .milliseconds(10)) }
        XCTFail("never: \(what)")
    }

    func testTheSmallestPartAtAPointIsChosenAndOfTwoAsSmallTheLaterOne() {
        let p = page([part(0, 0, 400, 300), part(10, 10, 50, 20), part(12, 10, 20, 50), part(200, 200, 10, 10)])
        XCTAssertEqual(p.part(at: CGPoint(x: 15, y: 15)), 2)
        XCTAssertEqual(p.part(at: CGPoint(x: 50, y: 20)), 1)
        XCTAssertEqual(p.part(at: CGPoint(x: 300, y: 20)), 0)
        XCTAssertNil(p.part(at: CGPoint(x: 401, y: 20)))
    }

    func testAnAreaStaysInsideThePageWhicheverWayItIsDragged() {
        XCTAssertEqual(page().area(CGPoint(x: 500, y: 50), CGPoint(x: 100, y: -20)), CGRect(x: 100, y: 0, width: 300, height: 50))
        XCTAssertEqual(page().around(CGRect(x: 5, y: 5, width: 15, height: 10)), CGRect(x: 0, y: 0, width: 32, height: 27))
    }

    func testEveryLineOfThePageIsMarkedAsThePages() {
        let at = CGRect(x: 10, y: 20, width: 30.4, height: 40.6)
        let file = page().wordsFile(part(10, 20, 30.4, 40.6, "button", "Pay"), at: at, said: PartWords(words: "Pay\r\nnow\u{2028}please", place: "main > form"))
        XCTAssertEqual(file.components(separatedBy: "\n").dropFirst(3), ["Where: 30 by 41 at 10, 20, in a view of 400 by 300", "Page:", "> Shop", "Address:", "> https://example.com/shop", "Part:", "> button Pay",
            "Place in the page:", "> main > form", "Its words:", "> Pay", "> now", "> please", ""])
        XCTAssertTrue(page().wordsFile(nil, at: at, said: PartWords(words: "", place: "")).hasSuffix("Part:\n> an area\nIts words:\n> (none)\n"))
    }

    func testAPartIsNamedByItsKindAndItsLabel() {
        XCTAssertEqual(PagePart.name(of: part(0, 0, 1, 1, "button", "Pay")), "Button “Pay”")
        XCTAssertEqual(PagePart.name(of: part(0, 0, 1, 1, "section")), "Section")
        XCTAssertEqual(PagePart.name(of: part(0, 0, 1, 1, "something-new", "x")), "Part “x”")
        XCTAssertEqual(PagePart.name(of: nil), "Marked area")
    }

    func testADeviceIsTurnedAndTakesASizeInsideWhatTheEnvironmentTakes() {
        let phone = PageDevice.usual(.phone)
        XCTAssertEqual(phone.turned, PageDevice(kind: .phone, width: 844, height: 390))
        XCTAssertEqual(phone.sized("412", "915"), PageDevice(kind: .phone, width: 412, height: 915))
        for (w, h) in [("199", "800"), ("390", "2001"), ("", "800"), ("wide", "800")] { XCTAssertNil(phone.sized(w, h)) }
    }

    /// A conversation of a coding session, and the page it works on, watched.
    private func watched(_ c: FakeEngineClient) async throws -> (ConversationModel, TabWatchModel) {
        let sessions = try await c.sessions()
        let conversation = ConversationModel(source: .session(try XCTUnwrap(sessions.first { $0.id == "c3" })), client: c)
        let tab = try await c.openPage("c3", url: "https://example.com/reports/q3")
        let model = conversation.watchModel(of: tab, on: nil)
        model.start()
        await until("the page can be pointed at") { model.canPoint && model.state == .pictures && model.seen }
        return (conversation, model)
    }

    func testAChosenPartGoesIntoTheMessageAsItsPictureAndThePagesWords() async throws {
        let c = FakeEngineClient(scenario: .work)
        let (conversation, model) = try await watched(c)
        await model.startPointing()
        let page = try XCTUnwrap(model.pointing)
        let nothing = await model.addPointed()
        XCTAssertFalse(nothing, "nothing is chosen yet")
        model.choose(.part(try XCTUnwrap(page.part(at: CGPoint(x: 60, y: 260)))))
        XCTAssertEqual(model.chosen, .part(2))
        let added = await model.addPointed()
        XCTAssertTrue(added)
        XCTAssertNil(model.pointing)
        XCTAssertEqual(conversation.staged.count, 1)
        XCTAssertEqual(conversation.stagedFiles.map(\.name), ["What the page says.txt"])
        XCTAssertTrue(conversation.canSend, "sent with a few words, or as it is")
        let asked = await c.pointedAt
        XCTAssertEqual(asked, [.part(2)])
        let cut = try XCTUnwrap(page.cutOut(page.around(page.parts[2].at)).flatMap(UIImage.init(data:)))
        XCTAssertEqual(cut.size.width / cut.size.height, 184.0 / 72.0, accuracy: 0.05)
        model.stop()
    }

    func testWhatCannotBeReadIsSaidAndTheChoiceStays() async throws {
        let c = FakeEngineClient(scenario: .work)
        let (conversation, model) = try await watched(c)
        await model.startPointing()
        model.choose(.area(CGRect(x: 10, y: 10, width: 100, height: 80)))
        await c.setPageAway(true)
        let added = await model.addPointed()
        XCTAssertFalse(added)
        XCTAssertEqual(model.pointNote, "This part couldn't be read. Choose it again.")
        XCTAssertNotNil(model.chosen)
        XCTAssertTrue(conversation.staged.isEmpty && conversation.stagedFiles.isEmpty)
        model.stopPointing()
        await model.startPointing()
        XCTAssertEqual(model.pointNote, "The page couldn't be read. Try again.")
        XCTAssertNil(model.pointing)
        model.stop()
    }

    func testAPageThatWentOnSinceItWasReadIsSaidAndIsPointedAtAnew() async throws {
        let c = FakeEngineClient(scenario: .work)
        let (conversation, model) = try await watched(c)
        await model.startPointing()
        model.choose(.part(2))
        await c.setPageChanged(true)
        let added = await model.addPointed()
        XCTAssertFalse(added)
        XCTAssertNil(model.pointing)
        XCTAssertEqual(model.pointNote, "The page has changed. Point at it again.")
        XCTAssertTrue(conversation.staged.isEmpty && conversation.stagedFiles.isEmpty)
        await c.setPageChanged(false)
        await model.startPointing()
        XCTAssertNotNil(model.pointing)
        XCTAssertNil(model.pointNote)
        model.stop()
    }

    func testAnAgentThatTakesNoPicturesIsSaidAsThatAndTheChoiceStays() async throws {
        let c = FakeEngineClient(scenario: .work)
        await c.setTakesFiles(false)
        let (conversation, model) = try await watched(c)
        await conversation.loadComposer()
        XCTAssertEqual(conversation.offers?.files, false)
        await model.startPointing()
        model.choose(.part(2))
        let added = await model.addPointed()
        XCTAssertFalse(added)
        XCTAssertEqual(model.pointNote, "This session’s agent takes no pictures or files.")
        XCTAssertNotNil(model.chosen)
        XCTAssertTrue(conversation.staged.isEmpty && conversation.stagedFiles.isEmpty)
        model.stop()
    }

    func testTheArrowsGoFromPartToPart() async throws {
        let (_, model) = try await watched(FakeEngineClient(scenario: .work))
        await model.startPointing()
        var seen: [PageChoice?] = []
        for by in [1, 1, 1, 1, -1] { model.step(by); seen.append(model.chosen) }
        XCTAssertEqual(seen, [.part(0), .part(1), .part(2), .part(0), .part(2)])
        model.stop()
    }

    /// The keys are the page's while the person holds it, and the question's while it asks for a size.
    func testWhatIsTypedIntoTheSizeQuestionStaysThere() async throws {
        let c = FakeEngineClient(scenario: .work)
        let (_, model) = try await watched(c)
        XCTAssertFalse(model.typesInPage)
        await model.takeOver()
        await until("live") { model.canResize }
        XCTAssertTrue(model.typesInPage)
        model.asksSize = true
        XCTAssertFalse(model.typesInPage)
        model.asksSize = false
        XCTAssertTrue(model.typesInPage)
        model.stop()
    }

    func testThePageIsShownAsAPhonesAndAgainAfterAnotherWatch() async throws {
        let c = FakeEngineClient(scenario: .work)
        let (_, model) = try await watched(c)
        XCTAssertFalse(model.canResize, "in pictures it is as its environment has it")
        await model.takeOver()
        await until("live") { model.canResize && model.framesShown == 3 }
        await model.show(.usual(.phone))
        await until("the page has the phone's shape") { model.size == CGSize(width: 390, height: 844) }
        await model.show(PageDevice.usual(.phone).turned)
        await until("turned") { model.size == CGSize(width: 844, height: 390) }
        model.retry()
        await until("pictures again") { model.state == .pictures }
        await model.takeOver()
        await until("another watch shows it so too") { await c.shownAs.count == 3 && model.size == CGSize(width: 844, height: 390) }
        await model.show(nil)
        await until("as its environment has it") { model.size == CGSize(width: 640, height: 400) }
        let shown = await c.shownAs
        XCTAssertEqual(shown, [.usual(.phone), PageDevice.usual(.phone).turned, PageDevice.usual(.phone).turned, nil])
        await c.setPageAway(true)
        await model.show(.usual(.tablet))
        XCTAssertNil(model.device, "a size that is refused stays as it was")
        XCTAssertEqual(model.controlNote, "Couldn't change the page's size.")
        model.stop()
    }

    func testAPageWithNoMessageBoxIsNotPointedAt() async throws {
        let c = FakeEngineClient(scenario: .work)
        let tab = try await c.openPage("c3", url: "https://example.com/reports/q3")
        let model = TabWatchModel(tab: tab, client: c)
        model.start()
        await until("shown") { model.state == .pictures && model.seen }
        XCTAssertFalse(model.canPoint)
        await model.takeOver()
        await until("live") { model.framesShown == 3 && model.canResize }
        XCTAssertFalse(model.canPoint)
        model.stop()
    }
}
