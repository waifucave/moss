import Foundation
import XCTest
@testable import MossPhoneKit

/// A card is drawn whole or not answered here: the phone's field list is the protocol's own, read from its source, so a
/// field added there fails this test until the phone draws it.
final class CardFieldsTests: XCTestCase {
    private func protocolFieldNames() throws -> [String] {
        // This file is <repo>/apps/ios/Packages/MossPhoneKit/Tests/MossPhoneKitTests/CardFieldsTests.swift: seven folders up.
        var repo = URL(fileURLWithPath: #filePath)
        for _ in 0..<7 { repo = repo.deletingLastPathComponent() }
        let src = try String(contentsOf: repo.appendingPathComponent("packages/protocol/src/approvals.ts"), encoding: .utf8)
        let start = try XCTUnwrap(src.range(of: "export const CARD_FIELD_NAMES = ["))
        let end = try XCTUnwrap(src.range(of: "] as const", range: start.upperBound..<src.endIndex))
        return src[start.upperBound..<end.lowerBound].split(separator: ",").map { $0.trimmingCharacters(in: CharacterSet(charactersIn: " \n\"")) }.filter { !$0.isEmpty }
    }

    func testThePhonesFieldListIsTheProtocols() throws {
        XCTAssertEqual(Card.fieldNames, try protocolFieldNames())
        XCTAssertEqual(Card.labels["computer"], "Environment")
        // Every field under the heading has the desktop's label.
        for name in Card.fieldNames { XCTAssertNotNil(Card.labels[name], "no label for \(name)") }
    }

    func testACardWithAFieldThePhoneDoesntKnowShowsItAndIsAnsweredHere() {
        var c = SampleData.cards[0]
        c.fields["somethingNew"] = .text("x")
        XCTAssertTrue(c.drawnWhole)
        XCTAssertEqual(c.bodyFields.last, "somethingNew")
        XCTAssertEqual(c.label("somethingNew"), "Something new")
    }

    func testTheProviderConsentCardShowsItsProvider() throws {
        // That the provider is DRAWN is the UI test's (CardGateUITests, the drawn "Site" label and its value).
        let c = SampleData.providerConsentCard
        XCTAssertTrue(c.drawnWhole)
        XCTAssertNotNil(c.fields["host"], "the provider whose key is used is in host")
        XCTAssertTrue(c.bodyFields.contains("host"))
        XCTAssertEqual(Card.labels["host"], "Site")
    }

    func testTheNoInternetCardIsWholeAndHasNothingToOpen() {
        let c = SampleData.noInternetCard
        XCTAssertTrue(c.drawnWhole)
        XCTAssertEqual(c.cutFields, [])
        XCTAssertEqual(c.what, "LFM3-VL 2B answers until the connection is back.")
        XCTAssertEqual(c.options.map(\.label), ["Wait", "Allow"])
    }

    @MainActor
    func testACutCardIsAnsweredOnlyOnceEveryCutPartWasOpened() async {
        let fake = FakeEngineClient(scenario: .manyPaths)
        let model = CardsModel(client: fake, app: .moss, now: { SampleData.now })
        await model.load()
        let card = SampleData.manyPathsCard
        XCTAssertEqual(card.cutFields, ["paths", "reason"], "nine paths and a long reason are both cut")
        XCTAssertFalse(model.mayAnswer(card), "refused by default: the view hasn't reported the card on screen")
        model.seenOnScreen(card)
        XCTAssertFalse(model.mayAnswer(card))
        XCTAssertTrue(model.mayAnswer(card, with: card.options[1]), "Deny never waits to be read")
        await model.answer(card, with: card.options[0])
        let none = await fake.answered
        XCTAssertTrue(none.isEmpty, "Allow does nothing while the ninth path is hidden")
        model.open("paths", of: card)
        XCTAssertFalse(model.mayAnswer(card), "opened is not read: its end hasn't been on screen")
        model.readOnScreen("paths", of: card)
        XCTAssertFalse(model.mayAnswer(card), "the long reason is still cut")
        model.open("reason", of: card)
        model.readOnScreen("reason", of: card)
        XCTAssertTrue(model.mayAnswer(card))
        // Opening again (or a field's end reported before it was opened) never counts as read.
        model.open("paths", of: card)
        XCTAssertFalse(model.mayAnswer(card), "opening a part makes Allow wait again")
        model.readOnScreen("paths", of: card)
        await model.answer(card, with: card.options[0])
        let sent = await fake.answered
        XCTAssertEqual(sent.map(\.card), [card.id])
    }

    @MainActor
    func testANewOrChangedOrMovedCardWaitsBeforeItAnswers() async throws {
        let fake = FakeEngineClient(scenario: .idle)
        let model = CardsModel(client: fake, app: .moss, now: { SampleData.now }, settleWait: .milliseconds(400))
        await model.load()
        let first = try XCTUnwrap(model.cards.first)
        model.seenOnScreen(first)
        XCTAssertTrue(model.mayAnswer(first), "the list as opened answers once seen")
        // A card that arrives now waits; the model refuses an answer inside the wait whatever the view shows.
        var arriving = SampleData.providerConsentCard; arriving.id = "card_arrive01"
        await model.apply(.cardRequested(arriving))
        model.seenOnScreen(arriving)
        XCTAssertFalse(model.mayAnswer(arriving))
        XCTAssertFalse(model.mayAnswer(arriving, with: arriving.options[1]), "Deny waits out the moment after a card shows too")
        await model.answer(arriving, with: arriving.options[0])
        let early = await fake.answered
        XCTAssertTrue(early.isEmpty)
        // Changed again at once: the wait starts over (it is never cut short by the first one's end).
        try await Task.sleep(for: .milliseconds(250))
        arriving.fields["what"] = .text("Changed words")
        arriving.hash = String(repeating: "f", count: 64)
        await model.apply(.cardRequested(arriving))
        model.seenOnScreen(arriving)
        try await Task.sleep(for: .milliseconds(250))
        XCTAssertFalse(model.mayAnswer(arriving), "a second change restarts the wait")
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertTrue(model.mayAnswer(arriving))
        // A card that moves because one above it left waits too.
        let second = model.cards[1]
        model.seenOnScreen(second)
        model.dismiss(first)
        XCTAssertFalse(model.mayAnswer(second))
    }

    /// A plugin OK's checkboxes: drawn and answered on the phone under the same gate. The ticked ones (the engine's defaults,
    /// then the person's own ticks) go with Allow; Deny sends none; more than eight are cut and must be read to their end.
    @MainActor
    func testAPluginOKIsAnsweredWithItsTickedCheckboxes() async {
        let fake = FakeEngineClient(scenario: .pluginOK)
        let model = CardsModel(client: fake, app: .moss, now: { SampleData.now }, settleWait: .zero)
        await model.load()
        try? await Task.sleep(for: .milliseconds(50))   // the (zero) wait after the cards arrive runs out
        let ok = SampleData.pluginOKCard, many = SampleData.manyChildrenCard
        XCTAssertTrue(ok.drawnWhole); XCTAssertTrue(many.drawnWhole)
        XCTAssertTrue(ok.cutFields.isEmpty, "three checkboxes are drawn whole")
        XCTAssertFalse(model.mayAnswer(ok), "refused by default: not seen yet")
        XCTAssertTrue(model.isTicked("office", of: ok)); XCTAssertFalse(model.isTicked("office-mail", of: ok))
        model.toggle("office-mail", of: ok); model.toggle("office-sheets", of: ok)
        model.toggle("not-a-child", of: ok)
        XCTAssertTrue(model.isTicked("office-mail", of: ok)); XCTAssertFalse(model.isTicked("office-sheets", of: ok))
        model.seenOnScreen(ok)
        XCTAssertTrue(model.mayAnswer(ok))
        await model.answer(ok, with: ok.options[0])
        let sent = await fake.answeredChildren[ok.id]
        XCTAssertEqual(sent, ["office", "office-mail"], "Allow carries exactly the ticked ones, in the card's order")
        // The card below moved up when this one left: it waits out its (zero) settle before it answers.
        try? await Task.sleep(for: .milliseconds(50))

        // Twelve: cut at eight, like a list. Allow waits until they are opened and read to their end; Deny sends none.
        XCTAssertEqual(many.cutFields, [Card.childrenField])
        model.seenOnScreen(many)
        XCTAssertFalse(model.mayAnswer(many), "the checkboxes past the eighth haven't been on screen")
        model.open(Card.childrenField, of: many)
        XCTAssertFalse(model.mayAnswer(many), "opened is not read")
        model.readOnScreen(Card.childrenField, of: many)
        XCTAssertFalse(model.mayAnswer(many), "the list's end alone: a fast scroll could have passed the middle boxes unseen")
        let kids = many.children!.map(\.id)
        for id in kids.prefix(4) + kids.suffix(4) { model.boxOnScreen(id, of: many) }
        XCTAssertFalse(model.mayAnswer(many), "the first and last boxes seen, the middle ones not")
        for id in kids { model.boxOnScreen(id, of: many) }
        XCTAssertTrue(model.mayAnswer(many), "every box seen")
        model.open(Card.childrenField, of: many)
        XCTAssertFalse(model.mayAnswer(many), "opened again: every box is seen again")
        for id in kids { model.boxOnScreen(id, of: many) }
        XCTAssertTrue(model.mayAnswer(many))
        await model.answer(many, with: many.options[1])
        let denied = await fake.answeredChildren[many.id]
        XCTAssertEqual(denied, [], "Deny carries no checkbox")

        // A label's line breaks are shown, never followed: it can't draw what looks like a second checkbox.
        XCTAssertEqual(Card.Child.oneLine("Calendar\n☐ Send email as you"), "Calendar ⏎ ☐ Send email as you")
        XCTAssertEqual(Card.Child.oneLine("a\r\nb\u{2028}c"), "a ⏎  ⏎ b ⏎ c")
        XCTAssertFalse(Card.Child.oneLine("x\u{85}y").contains("\u{85}"))
        // Two checkboxes that read the same (once on one line, whatever the spaces) are told apart by their ids; one with no name goes by its id.
        for (one, two) in [("Office", "Office"), ("Mail\nSend", "Mail ⏎ Send"), ("Office", "  Office "), ("Office", "Office\n")] {
            var same = ok; same.children = [.init(id: "a", label: one, checked: true), .init(id: "b", label: two, checked: false), .init(id: "c", label: " ", checked: false), .init(id: "d", label: "Office mail", checked: false)]
            XCTAssertTrue(same.drawnWhole)
            XCTAssertTrue(same.childLines["a"]!.hasSuffix(" (a)")); XCTAssertTrue(same.childLines["b"]!.hasSuffix(" (b)"))
            XCTAssertEqual(same.childLines["c"], "c"); XCTAssertEqual(same.childLines["d"], "Office mail")
        }
        // A label of any length is drawn here.
        var long = ok; long.children = [.init(id: "a", label: String(repeating: "x", count: 2_000), checked: true)]
        XCTAssertTrue(long.drawnWhole)
        // Two boxes under one id are broken data: said, never approved, and still refused.
        var twice = ok; twice.id = "card_plug0009"; twice.children = [.init(id: "a", label: "A", checked: true), .init(id: "a", label: "B", checked: false)]
        XCTAssertEqual(twice.broken, "Two of its boxes are one and the same.")
        await model.apply(.cardRequested(twice))
        try? await Task.sleep(for: .milliseconds(50))
        model.seenOnScreen(twice)
        XCTAssertFalse(model.mayAnswer(twice)); XCTAssertTrue(model.mayAnswer(twice, with: twice.options[1]), "a no is always there")

        // A card whose content changed starts again from the engine's defaults.
        var changed = ok; changed.id = "card_plug0003"; changed.hash = String(repeating: "f", count: 64)
        await model.apply(.cardRequested(changed))
        XCTAssertFalse(model.isTicked("office-mail", of: changed), "a new card's ticks are the engine's, not the last card's")
    }

    /// The Android review's card: a 6-line command, a 6-line detail and 8 paths push `host` and `rule` (what "Always" would
    /// save, the last field) far down. On the phone the card is one column with its buttons last; the buttons answer only
    /// once its heading has been on screen, so a person who reaches them has scrolled through every field, `rule` included.
    @MainActor
    func testATallCardAnswersOnlyOnceItsHeadingWasOnScreen() async {
        let six = (1...6).map { "line \($0)" }.joined(separator: "\n")
        let tall = Card(id: "card_tall0001", kind: "tool", bot: "alpha", origin: "bot", issuedAt: SampleData.now, expiresAt: Int64.max,
                        hash: String(repeating: "e", count: 64),
                        fields: ["title": .text("Run this?"), "command": .code(six, language: "sh"),
                                 "detail": .rows((1...6).map { .init(label: "Row \($0)", value: "value \($0)") }),
                                 "paths": .list((1...8).map { "notes/\($0).md" }), "host": .code("example.org", language: nil),
                                 "rule": .rows([.init(label: "kind", value: "command"), .init(label: "target", value: "anything in notes/")])],
                        options: [CardOption(id: "always", kind: .approve, label: "Always allow", rememberAlways: true), CardOption(id: "deny", kind: .deny, label: "Deny")])
        XCTAssertTrue(tall.drawnWhole)
        XCTAssertTrue(tall.cutFields.isEmpty, "nothing in it is cut: it is the scrolling that hides host and rule")
        XCTAssertTrue(tall.bodyFields.contains("rule"), "a rule this phone can't put in a sentence is shown as it came")
        let fake = FakeEngineClient(scenario: .quiet)
        let model = CardsModel(client: fake, app: .moss, now: { SampleData.now }, settleWait: .zero)
        await model.load()
        await model.apply(.cardRequested(tall))
        try? await Task.sleep(for: .milliseconds(50))
        XCTAssertFalse(model.mayAnswer(tall))
        XCTAssertNotNil(model.waitReason(tall), "a refused press says why in one line")
        XCTAssertTrue(model.mayAnswer(tall, with: tall.options[1]), "Deny is never held back by reading")
        model.seenOnScreen(tall)
        XCTAssertTrue(model.mayAnswer(tall))
        XCTAssertNil(model.waitReason(tall))
        // The same card with new content must be seen again from its top.
        var changed = tall; changed.fields["host"] = .code("other.example", language: nil); changed.hash = String(repeating: "9", count: 64)
        await model.apply(.cardRequested(changed))
        try? await Task.sleep(for: .milliseconds(50))
        XCTAssertFalse(model.mayAnswer(changed))
    }

    @MainActor
    func testTheSameCardWithNewContentReplacesTheOneOnScreen() async {
        let fake = FakeEngineClient(scenario: .idle)
        let model = CardsModel(client: fake, app: .code, now: { SampleData.now })
        await model.load()
        guard var c = model.cards.first else { return XCTFail("no card") }
        c.fields["what"] = .text("New words")
        await model.apply(.cardRequested(c))
        XCTAssertEqual(model.cards.first { $0.id == c.id }?.what, "New words")
        XCTAssertEqual(model.cards.filter { $0.id == c.id }.count, 1)
    }

    /// What counts as on screen. (a) nothing before the surface has settled (its size and visible rect held through a
    /// presented frame), and a report counts only at a frame after it.
    @MainActor
    func testAReportCountsOnlyOnASettledSurfaceAtTheNextFrame() async {
        let (model, card) = await tallModel()
        let atTop = CardsModel.SurfaceLayout(contentSize: CGSize(width: 400, height: 600), visible: CGRect(x: 0, y: 0, width: 400, height: 670))
        model.surface("s", inFront: true)
        model.layout("s", atTop, userScrolling: false)
        model.sighted(card, on: "s")
        XCTAssertFalse(model.isPresented("s"), "laid out, not yet through a presented frame")
        frame(model, "s")
        XCTAssertFalse(model.mayAnswer(card), "a report before the surface settled never counts")
        XCTAssertTrue(model.isPresented("s"))
        model.sighted(card, on: "s")
        XCTAssertFalse(model.mayAnswer(card), "not before a frame is presented after it")
        frame(model, "s")
        XCTAssertTrue(model.mayAnswer(card))
    }

    /// Where a card's answers stand beside its words, nobody passes them on the way to the buttons: a yes waits until their end has been on screen, a no never does.
    @MainActor
    func testWithItsAnswersInSightAYesWaitsForTheEndOfTheWords() async {
        let (model, card) = await tallModel()
        var frames = 0
        model.nextFrame = { frames += 1; await Task.yield() }
        func stands(end: Bool, front: Bool = true) async {
            model.stands("box", .init(card, height: 600, room: 300, scrolls: true, endInSight: end, inFront: front))
            for _ in 0..<50 { await Task.yield() }
        }
        await stands(end: false)
        XCTAssertFalse(model.mayAnswer(card))
        XCTAssertEqual(model.waitReason(card), "Scroll to the end of the card first.")
        XCTAssertTrue(model.mayAnswer(card, with: CardOption(id: "deny", kind: .deny, label: "Deny")))
        await stands(end: true, front: false)
        XCTAssertFalse(model.mayAnswer(card), "something lies over it")
        XCTAssertEqual(frames, 0, "nothing to ask yet")
        model.stands("box", .init(card, height: 600, room: 300, scrolls: true, endInSight: true, inFront: true))
        XCTAssertFalse(model.mayAnswer(card), "not before a frame is presented after it")
        for _ in 0..<200 where !model.mayAnswer(card) { try? await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(model.mayAnswer(card))
        XCTAssertNil(model.waitReason(card))
        await stands(end: false)
        XCTAssertTrue(model.mayAnswer(card), "read once, whatever stands in sight now")
        model.stands("box", .init(card, height: 900, room: 300, scrolls: true, endInSight: false, inFront: true))
        XCTAssertFalse(model.mayAnswer(card), "its words are longer now: read to their end again")
        await stands(end: true)
        for _ in 0..<200 where !model.mayAnswer(card) { try? await Task.sleep(for: .milliseconds(10)) }
        model.stands("box", .init(card, height: 900, room: 300, scrolls: true, endInSight: false, inFront: true, unfolded: "details"))
        XCTAssertTrue(model.mayAnswer(card), "Details the person opened are beside its question")
    }

    /// (c) The offset moved without a size change, by no hand of the person's (the anchor placing it at its bottom): the
    /// report made in that pass is dropped, and the wait starts over.
    @MainActor
    func testTheOffsetMovedWithoutASizeChangeTheReportIsDropped() async {
        let (model, card) = await tallModel()
        let size = CGSize(width: 400, height: 2400)
        let top = CardsModel.SurfaceLayout(contentSize: size, visible: CGRect(x: 0, y: 0, width: 400, height: 670))
        let bottom = CardsModel.SurfaceLayout(contentSize: size, visible: CGRect(x: 0, y: 1730, width: 400, height: 670))
        model.surface("s", inFront: true)
        model.layout("s", top, userScrolling: false); frame(model, "s")
        XCTAssertTrue(model.isPresented("s"))
        XCTAssertEqual(model.presentations["s"], 1)
        model.sighted(card, on: "s")
        let ticket = model.frameRequest["s"]
        model.layout("s", bottom, userScrolling: false)          // moved, same size
        XCTAssertFalse(model.isPresented("s"), "a move the person didn't make unsettles it")
        if let ticket { model.framePresented("s", ticket: ticket) }
        frame(model, "s")
        XCTAssertFalse(model.mayAnswer(card), "the report from before the move is dropped, the stale frame ignored")
        XCTAssertTrue(model.isPresented("s"), "settled again at its new place")
        XCTAssertEqual(model.presentations["s"], 2, "which tells the cards to report again, however quickly it came back")
        // The person's own scroll moves it too, and they are looking: a report then counts.
        model.layout("s", top, userScrolling: true)
        XCTAssertTrue(model.isPresented("s"), "the person's drag does not unsettle it")
        model.sighted(card, on: "s"); frame(model, "s")
        XCTAssertTrue(model.mayAnswer(card))
    }

    /// The surface moves again while the frame it asked for is on its way, and the view isn't told of the new request: it settles all the same.
    @MainActor
    func testARequestTheViewWasNotToldOfIsAnsweredToo() async throws {
        let (model, card) = await tallModel()
        let size = CGSize(width: 400, height: 900)
        func at(_ height: CGFloat) -> CardsModel.SurfaceLayout { .init(contentSize: size, visible: CGRect(x: 0, y: 0, width: 400, height: height)) }
        model.surface("s", inFront: true)
        model.layout("s", at(300), userScrolling: false)
        var frames = 0
        await model.present("s", from: try XCTUnwrap(model.frameRequest["s"])) {
            frames += 1
            if frames == 1 { model.layout("s", at(670), userScrolling: false) }
        }
        XCTAssertEqual(frames, 2)
        XCTAssertTrue(model.isPresented("s")); XCTAssertNil(model.frameRequest["s"])
        model.sighted(card, on: "s"); frame(model, "s")
        XCTAssertTrue(model.sighted.contains(card.id + "#" + card.hash))
    }

    /// (c) A change of the content's size drops what was reported in that pass, for a cut part's last line too.
    @MainActor
    func testAReportInThePassThatChangedTheContentSizeIsDropped() async {
        let fake = FakeEngineClient(scenario: .manyPaths)
        let model = CardsModel(client: fake, app: .moss, now: { SampleData.now }, settleWait: .zero)
        await model.load()
        let card = SampleData.manyPathsCard
        let small = CardsModel.SurfaceLayout(contentSize: CGSize(width: 400, height: 900), visible: CGRect(x: 0, y: 0, width: 400, height: 670))
        var grown = small; grown.contentSize.height = 1300
        model.surface("s", inFront: true)
        model.layout("s", small, userScrolling: false); frame(model, "s")
        model.sighted(card, on: "s")
        model.layout("s", grown, userScrolling: true)            // rows measured: even mid-drag a size change unsettles
        frame(model, "s"); frame(model, "s")
        XCTAssertFalse(model.sighted.contains(card.id + "#" + card.hash), "the report from the pass that changed the size is dropped")
        model.sighted(card, on: "s"); frame(model, "s")
        XCTAssertTrue(model.sighted.contains(card.id + "#" + card.hash), "reported again in the settled place, it counts")
        model.open("paths", of: card)
        model.readEnd("paths", of: card, on: "s")
        model.layout("s", small, userScrolling: false)
        frame(model, "s"); frame(model, "s")
        XCTAssertFalse(model.readToEnd.contains(card.id + "#" + card.hash + "#paths"))
        model.readEnd("paths", of: card, on: "s"); frame(model, "s")
        XCTAssertTrue(model.readToEnd.contains(card.id + "#" + card.hash + "#paths"))
    }

    /// (b) Nothing counts while the app is not active, the surface is covered, or it has left the screen.
    @MainActor
    func testNothingCountsWhileTheAppIsNotActiveOrTheSurfaceIsCovered() async {
        let (model, card) = await tallModel()
        let l = CardsModel.SurfaceLayout(contentSize: CGSize(width: 400, height: 900), visible: CGRect(x: 0, y: 0, width: 400, height: 670))
        model.surface("s", inFront: true)
        model.layout("s", l, userScrolling: false); frame(model, "s")
        model.sighted(card, on: "s")
        model.setAppActive(false)
        frame(model, "s")
        XCTAssertFalse(model.mayAnswer(card), "going inactive drops the report")
        model.sighted(card, on: "s"); frame(model, "s")
        XCTAssertFalse(model.mayAnswer(card), "an app not active counts nothing")
        model.setAppActive(true)
        frame(model, "s")                                      // settles again
        model.surface("s", inFront: false)                     // a sheet over it
        model.sighted(card, on: "s"); frame(model, "s")
        XCTAssertFalse(model.mayAnswer(card), "a covered surface counts nothing")
        model.surface("s", inFront: true); model.layout("s", l, userScrolling: false); frame(model, "s")
        model.sighted(card, on: "s")
        model.surfaceGone("s")
        frame(model, "s")
        XCTAssertFalse(model.mayAnswer(card), "a surface that left counts nothing it reported")
    }

    @MainActor private func tallModel() async -> (CardsModel, Card) {
        let fake = FakeEngineClient(scenario: .quiet)
        let model = CardsModel(client: fake, app: .moss, now: { SampleData.now }, settleWait: .zero)
        await model.load()
        await model.apply(.cardRequested(SampleData.tallCard))
        try? await Task.sleep(for: .milliseconds(50))
        return (model, SampleData.tallCard)
    }
    /// A frame presented for whatever the surface waits for now.
    @MainActor private func frame(_ model: CardsModel, _ id: String) {
        if let t = model.frameRequest[id] { model.framePresented(id, ticket: t) }
    }

    func testOnlyAnOpenCardSaysHowLongItHasLeft() {
        let now: Int64 = 1_000_000
        let c = Card(id: "card_exp00001", kind: "tool", bot: "alpha", origin: "bot", issuedAt: now, expiresAt: now + 600_000,
                     hash: String(repeating: "a", count: 64), fields: ["title": .text("T")], options: [])
        XCTAssertEqual(CardView.expiryLine(c, note: nil, now: now), "Expires in 10 min")
        XCTAssertEqual(CardView.expiryLine(c, note: .failed, now: now), "Expires in 10 min")
        XCTAssertNil(CardView.expiryLine(c, note: .expired, now: now))
        XCTAssertNil(CardView.expiryLine(c, note: .answeredElsewhere, now: now))
        XCTAssertNil(CardView.expiryLine(c, note: .refused("no"), now: now))
    }
}

/// The view's steps in one, for tests that are about something else: a settled surface, the report, a frame after it.
@MainActor extension CardsModel {
    func seenOnScreen(_ card: Card) { report { sighted(card, on: "test") } }
    func readOnScreen(_ field: String, of card: Card) { report { readEnd(field, of: card, on: "test") } }
    func boxOnScreen(_ child: String, of card: Card) { report { boxSeen(child, of: card, on: "test") } }
    private func report(_ make: () -> Void) {
        if !isPresented("test") {
            surface("test", inFront: true)
            layout("test", SurfaceLayout(contentSize: CGSize(width: 1, height: 1), visible: .init(x: 0, y: 0, width: 1, height: 1)), userScrolling: false)
            if let t = frameRequest["test"] { framePresented("test", ticket: t) }
        }
        make()
        if let t = frameRequest["test"] { framePresented("test", ticket: t) }
    }
}
