import XCTest
@testable import MossPhoneKit

/// A card that asks whether an app, or the person's mouse and keyboard, may be used: the small one on the phone (`AccessCard`).
@MainActor
final class AccessCardTests: XCTestCase {
    private func read() throws -> Card {
        try XCTUnwrap(Card.read(json: """
        {"id":"card_1","kind":"tool","access":"app","accessRow":"opensky:com.apple.TextEdit","computer":"Laptop","session":"s","bot":"alpha","origin":"bot","issuedAt":1,"expiresAt":null,"hash":"0",
         "fields":{"title":{"type":"text","text":"Allow Alpha to use TextEdit on Laptop?"},"computer":{"type":"text","text":"Laptop"},"reason":{"type":"text","text":"This app can run commands."}},
         "options":[{"id":"always","kind":"approve","label":"Always allow"},{"id":"once","kind":"approve","label":"Allow once","more":true},{"id":"refuse","kind":"deny","label":"Refuse","more":true}],
         "say":{"ask":"Allow Alpha to use TextEdit on Laptop?","labels":{},"always":"Always allow counts for all bots and agents on Laptop.","said":["title","computer"]}}
        """))
    }

    func testItSaysTheQuestionItsLinesAndHoldsTheOtherAnswersBack() throws {
        let card = try read()
        let about = try XCTUnwrap(card.about)
        XCTAssertEqual(about.question, "Allow Alpha to use TextEdit on Laptop?")
        XCTAssertEqual(about.lines, ["This app can run commands.", "Always allow counts for all bots and agents on Laptop."])
        XCTAssertEqual(about.mark, .app); XCTAssertEqual(about.letter, "T")
        XCTAssertEqual(card.options.filter { !$0.more }.map(\.id), ["always"])
        XCTAssertFalse(card.drawnNames.contains("access"), "its marks are no fields")
    }

    /// "Set up GitHub?": a yes leads to its page in Settings, a no nowhere, nor a yes to a card that sets nothing up by hand.
    func testAYesToSetUpLeadsToTheConnectorsPage() async throws {
        func answered(_ scenario: FakeEngineClient.Scenario, _ option: String) async throws -> String? {
            let model = CardsModel(client: FakeEngineClient(scenario: scenario), app: .moss, now: { SampleData.now }, settleWait: .zero)
            await model.load()
            try await Task.sleep(for: .milliseconds(50))
            let card = try XCTUnwrap(model.cards.first)
            model.seenOnScreen(card)
            await model.answer(card, with: try XCTUnwrap(card.options.first { $0.id == option }))
            XCTAssertTrue(model.cards.isEmpty)
            XCTAssertNil(model.setUpAsked?.there)
            return model.setUpAsked?.plugin
        }
        let yes = try await answered(.connectToken, "approve"), no = try await answered(.connectToken, "deny"), calendar = try await answered(.connect, "approve")
        XCTAssertEqual(yes, "moss/github"); XCTAssertNil(no); XCTAssertNil(calendar)
    }

    /// A bot of another environment asked: the page is that one's, as long as it can be asked. An older MOSS here, which would show its own, opens none.
    func testAYesToACardOfAnotherEnvironmentLeadsToThePageThere() async throws {
        func answered(_ prepare: (FakeEngineClient) async -> Void) async throws -> SetUpPlace? {
            let client = FakeEngineClient(scenario: .connectThere)
            let model = CardsModel(client: client, app: .moss, now: { SampleData.now }, settleWait: .zero)
            await model.load()
            try await Task.sleep(for: .milliseconds(50))
            await prepare(client)
            let card = try XCTUnwrap(model.cards.first)
            model.seenOnScreen(card)
            await model.answer(card, with: try XCTUnwrap(card.options.first { $0.kind == .approve }))
            return model.setUpAsked
        }
        let there = try await answered { _ in }, off = try await answered { await $0.setOnline("Laptop", false) }, older = try await answered { await $0.setKnowsOthers(false) }
        XCTAssertEqual(there, SetUpPlace(plugin: "moss/github", there: "Laptop")); XCTAssertNil(off); XCTAssertNil(older)
    }

    /// In the engine's two short lines what it wants read before the answer stays in view, and all else stands behind the control.
    func testWhatTheEngineWantsReadStaysInView() throws {
        var card = try read()
        card.fields["reads"] = .text("Your events")
        card.say?.title = "Connect Apple Calendar?"; card.say?.line = "Alpha wants to find a free evening."; card.say?.labels["reads"] = "Reads"
        XCTAssertEqual(card.about?.lines, ["This app can run commands.", "Reads: Your events", "Always allow counts for all bots and agents on Laptop."])
        XCTAssertEqual(card.about?.open, [])
        card.say?.acts = ["reason"]
        let about = try XCTUnwrap(card.about)
        XCTAssertEqual(about.question, "Connect Apple Calendar?"); XCTAssertEqual(about.does, "Alpha wants to find a free evening.")
        XCTAssertEqual(about.open, ["This app can run commands."])
        XCTAssertEqual(about.lines, ["Reads: Your events", "Always allow counts for all bots and agents on Laptop."])
    }

    func testTheMouseAndTheOwnBrowserHaveTheirMarks() {
        XCTAssertEqual(SampleData.accessCards.compactMap(\.about).map(\.mark), [.app, .app, .pointer])
        XCTAssertEqual(AccessAbout.mark(row: "opensky:browser-extension"), .browser)
        XCTAssertEqual(SampleData.browserCards.map { $0.about?.letter }, ["G", "", "G"])
        XCTAssertEqual(AccessAbout.letter(of: "  9 to 5"), "9"); XCTAssertEqual(AccessAbout.letter(of: "…"), "?")
    }

    func testAnyOtherCardAndABrokenOneKeepTheOrdinaryDrawing() throws {
        XCTAssertNil(SampleData.startAgentCard.about)
        var broken = try read(); broken.options = []
        XCTAssertNil(broken.about)
        var newer = try read(); newer.access = "something-new"
        XCTAssertNil(newer.about, "a kind of question this phone doesn't know is drawn from its fields")
    }

    func testEveryAnswerAnswers() async throws {
        for option in SampleData.accessCards[0].options {
            let fake = FakeEngineClient(scenario: .appAccess)
            let model = CardsModel(client: fake, app: .moss, now: { SampleData.now }, settleWait: .zero)
            await model.load()
            let card = try XCTUnwrap(model.cards.first)
            model.seenOnScreen(card)
            XCTAssertTrue(model.mayAnswer(card, with: option))
            await model.answer(card, with: option)
            let sent = await fake.answered.last
            XCTAssertEqual(sent?.option, option.id)
        }
    }

    func testTheIconIsAskedForOnceAndOnlyForAnApp() async {
        let fake = FakeEngineClient(scenario: .appAccess)
        let icons = AppIcons(client: fake)
        for _ in 0..<2 { await icons.want("Studio", "opensky:com.example.notebook") }
        await icons.want("Studio", "opensky:foreground")
        XCTAssertNotNil(icons.icon("Studio", "opensky:com.example.notebook"))
        XCTAssertNil(icons.icon("Laptop", "opensky:com.example.notebook"), "another environment's is its own")
        let calls = await fake.hostCalls.filter { $0.method == "settings.icon" }
        XCTAssertEqual(calls.count, 1)
        await icons.want("Studio", "opensky:com.example.shell")
        XCTAssertNil(icons.icon("Studio", "opensky:com.example.shell"), "no icon there: its letter")
    }

    func testOnlyASmallPNGIsTaken() throws {
        let ask = HostRequest<Data?>.appIcon(computer: "Studio", row: "opensky:x")
        XCTAssertNil(try ask.answer(#"{"png":null}"#, visible: { $0 }))
        XCTAssertNil(try ask.answer(#"{"png":"bm90IGEgcGljdHVyZQ=="}"#, visible: { $0 }))
        XCTAssertNotNil(try ask.answer("{\"png\":\"\(SampleData.appIconPNG)\"}", visible: { $0 }))
    }

    func testSettingsKeepsItsPlaceForTheAppsBeforeTheFirstAnswer() async throws {
        let model = SettingsModel(client: FakeEngineClient(scenario: .idle), app: .moss, version: "1.0 (1)")
        await model.load(); await model.host.refresh()
        let tab = try XCTUnwrap(model.tabs.first { $0.id == "opensky" })
        XCTAssertEqual(tab.title, "OpenSky")
        XCTAssertEqual(tab.entries.map(\.title), ["Small window while an agent uses your screen", "Show a pointer in attached apps", "Proxy for MOSS's browser", "Your proxy's address",
                                                     "May unlock this Mac", "May answer macOS", "Password to unlock this Mac",
                                                     "Your mouse and keyboard", "Your own browser", "Notebook", "Shell"])
        let pointer = try XCTUnwrap(tab.entries.first { $0.id == "computer.attachedPointer" })
        XCTAssertEqual(pointer.kind, "toggle")
        XCTAssertEqual(pointer.value, .bool(true))
        XCTAssertEqual(pointer.apps, ["moss", "moss-code"])
        XCTAssertEqual(model.tabLine(SettingsSectionGroup(id: "opensky", title: "OpenSky", entries: [])), "No apps yet")
    }
}
