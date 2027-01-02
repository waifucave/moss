import Testing
import UIKit
@testable import MossPhoneKit

/// The card of a computer in use: what the environments tell of it, its words and its picture.
@MainActor @Suite struct ComputerInUseTests {
    private let me = ScreenWorker.bot("ember")
    private func jpeg(_ side: CGFloat = 40) -> Data {
        UIGraphicsImageRenderer(size: CGSize(width: side, height: side / 2)).jpegData(withCompressionQuality: 0.8) { UIColor.gray.setFill(); $0.fill(CGRect(x: 0, y: 0, width: side, height: side)) }
    }
    private func until(_ what: () async -> Bool) async { for _ in 0..<400 where !(await what()) { try? await Task.sleep(for: .milliseconds(10)) } }

    @Test func theBarSaysWhoUsesWhatOrWhoHasIt() {
        let m = ComputerInUse(worker: me, client: FakeEngineClient(scenario: .quiet))
        func line(_ work: ScreenWork) -> String { m.changed(me, computer: work.computer, work); return m.line("Ember") }
        #expect(m.line("Ember").isEmpty && !m.uses)
        #expect(line(ScreenWork(worker: me, computer: "Studio")) == "Ember is using Studio")
        #expect(line(ScreenWork(worker: me, computer: "Studio", on: .browser)) == "Ember is using a browser")
        #expect(line(ScreenWork(worker: me, computer: "Studio", taken: .init(mine: true))) == "You have control of Studio")
        #expect(line(ScreenWork(worker: me, computer: "Studio", taken: .init(by: "Travel iPad"))) == "Your Travel iPad has control of Studio")
        #expect(line(ScreenWork(worker: me, computer: "Studio", taken: .init())) == "Another of your devices has control of Studio")
        #expect(line(ScreenWork(worker: me, computer: "Studio", taken: .init(by: "Android phone"))) == "Your Android phone has control of Studio")
        #expect(line(ScreenWork(worker: me, computer: "Studio", on: .browser, taken: .init(mine: true))) == "You have control of the browser")
        #expect(line(ScreenWork(worker: me, computer: "Studio", on: .browser, taken: .init(by: "iPad"))) == "Your iPad has control of the browser")
        #expect(line(ScreenWork(worker: me, computer: "Studio", on: .browser, taken: .init())) == "Another of your devices has control of the browser")
        m.changed(me, computer: "Studio", nil)
        #expect(m.now == nil && !m.uses)
    }

    /// What was at work already when the conversation opens; another one's isn't this one's.
    @Test func whatIsAtWorkAlreadyIsListedAndAnOlderEnvironmentHasNoCard() async {
        let c = FakeEngineClient(scenario: .quiet)
        await c.setWork(ScreenWork(worker: .session("c2"), computer: "Studio"))
        let mine = ComputerInUse(worker: me, client: c), session = ComputerInUse(worker: .session("c2"), client: c)
        await mine.list(); await session.list()
        #expect(!mine.uses && session.uses)
        await c.setOlderScreens(true)
        let old = ComputerInUse(worker: .session("c2"), client: c)
        await old.list()
        #expect(!old.uses)
    }

    /// The chat hears of it before the screen comes or goes or somebody takes it, and not of a step or a next picture.
    @Test func itSaysWhenTheBubbleChangesItsHeight() {
        let m = ComputerInUse(worker: me, client: FakeEngineClient(scenario: .quiet)), plain = ScreenWork(worker: me, computer: "Studio")
        var said: [String] = []
        m.changes = { said.append("uses \(m.uses), held \(m.held)") }
        m.changed(me, computer: "Studio", plain)
        m.changed(me, computer: "Studio", ScreenWork(worker: me, computer: "Studio", doing: "Reading"))
        m.changed(me, computer: "Studio", ScreenWork(worker: me, computer: "Studio", taken: .init(mine: true)))
        #expect(m.held)
        m.changed(me, computer: "Studio", nil)
        #expect(said == ["uses false, held false", "uses true, held false", "uses true, held true"])
        #expect(!m.held && !m.uses)
    }

    /// At work on two environments: the one that is shown stays until it ends there.
    @Test func theOneThatIsShownStaysUntilItEndsThenTheNext() {
        let m = ComputerInUse(worker: me, client: FakeEngineClient(scenario: .quiet))
        for place in ["Studio", "Laptop"] { m.changed(me, computer: place, ScreenWork(worker: me, computer: place)) }
        m.changed(me, computer: "Laptop", ScreenWork(worker: me, computer: "Laptop", doing: "Reading"))
        #expect(m.now?.computer == "Studio")
        // The one this phone has in hand comes first.
        m.changed(me, computer: "Laptop", ScreenWork(worker: me, computer: "Laptop", taken: .init(mine: true)))
        #expect(m.now?.computer == "Laptop")
        m.changed(me, computer: "Laptop", ScreenWork(worker: me, computer: "Laptop"))
        m.changed(me, computer: "Laptop", nil)
        #expect(m.now?.computer == "Studio")
        m.changed(me, computer: "Laptop", ScreenWork(worker: me, computer: "Laptop"))
        m.changed(me, computer: "Studio", nil)
        #expect(m.now?.computer == "Laptop")
        m.changed(.bot("other"), computer: "Laptop", nil)
        #expect(m.uses)
    }

    /// A picture is asked for only while the card is looked at, and never the one that is here.
    @Test func onlyANewPictureIsAskedForAndOnlyWhileItIsLookedAt() async {
        let c = FakeEngineClient(scenario: .quiet), m = ComputerInUse(worker: me, client: c)
        let work = ScreenWork(worker: me, computer: SampleData.computerName, picture: 4)
        await c.setWork(work, jpeg: jpeg())
        await m.list()
        #expect(await c.workAsks.isEmpty && m.image == nil)
        let looks = Task { await m.look() }
        await until { m.image != nil }
        #expect(m.image != nil && m.shape == 2)
        try? await Task.sleep(for: .seconds(2.2))
        #expect(await c.workAsks == [nil], "the one that is here isn't asked for again")
        var next = work; next.picture = 5
        await c.setWork(next, jpeg: jpeg(80))
        m.changed(me, computer: next.computer, next)
        await until { await c.workAsks.count == 2 }
        #expect(await c.workAsks == [nil, .some(4)])
        looks.cancel()
    }

    /// The card has no picture for as short as can be: one that couldn't be had is asked for again soon.
    @Test func theFirstPictureIsAskedForAgainSoonAfterAFailure() async {
        let c = FakeEngineClient(scenario: .quiet), m = ComputerInUse(worker: me, client: c)
        let work = ScreenWork(worker: me, computer: SampleData.computerName, picture: 1)
        await c.setWork(work, jpeg: jpeg())
        await c.setOlderScreens(true)
        let looks = Task { await m.look() }
        m.changed(me, computer: work.computer, work)
        try? await Task.sleep(for: .milliseconds(300))
        #expect(m.image == nil)
        await c.setOlderScreens(false)
        let from = ContinuousClock.now
        await until { m.image != nil }
        #expect(m.image != nil && from.duration(to: .now) < .seconds(3))
        looks.cancel()
    }

    /// A conversation has its card from what the environments say, at once and after a gap in the events.
    @Test func aCodingSessionsConversationHasTheCardAndAsksAgainAfterAGap() async {
        let c = FakeEngineClient(scenario: .quiet), row = try! await c.sessions().first { $0.id == "c2" }!
        let m = ConversationModel(source: .session(row), client: c), worker = ScreenWorker.session("c2")
        m.apply(.screenWorkChanged(worker, computer: "Studio", ScreenWork(worker: worker, computer: "Studio")))
        #expect(m.computer.uses)
        m.apply(.eventsMissed)
        await until { !m.computer.uses }
        #expect(!m.computer.uses, "it was over there meanwhile")
    }

    /// The page the card opens asks the environment the card is about, and takes a session's screen over as the session's.
    @Test func theCardsPageAsksWhereTheCardIsAndGivesTheSessionItsScreenBack() async {
        let c = FakeEngineClient(scenario: .screenShare), row = try! await c.sessions().first { $0.id == "c2" }!
        await c.setWork(ScreenWork(worker: .session("c2"), computer: SampleData.computerName, app: "Notes", doing: "Write the list", picture: 4), jpeg: jpeg())
        let page = BotScreenModel(source: .session(row), at: SampleData.computerName, client: c)
        await page.look()
        #expect(page.title == "Write the list" && page.image != nil)
        await page.takeOver().giveBack()
        #expect(await c.givenBack == ["c2"])
    }

    /// Taken over from a session's card, it is the session that stops, not a bot.
    @Test func takingOverFromASessionsCardNamesTheSession() async throws {
        let c = FakeEngineClient(scenario: .screenShare), row = try #require(await c.sessions().first { $0.id == "c2" })
        await c.setWork(ScreenWork(worker: .session("c2"), computer: SampleData.computerName, app: "Notes"))
        let page = BotScreenModel(source: .session(row), at: SampleData.computerName, client: c)
        await page.look()
        let displays = page.takeOver()
        await displays.load()
        let watch = displays.watchModel(for: try #require(displays.displays.first))
        watch.start()
        await until { watch.state == .live }
        #expect(await c.screenWatches.last?.takenFrom == [.session("c2")])
        watch.stop()
    }

    /// At work on two environments, and the card's can't be reached as it is pressed: that is said, and the other's screen is never shown for it.
    @Test func thePageStaysWithTheCardsEnvironment() async throws {
        let c = FakeEngineClient(scenario: .screenShare), row = try #require(await c.sessions().first { $0.id == "c2" })
        await c.setWork(ScreenWork(worker: .session("c2"), computer: "Attic", app: "Notes", doing: "Write the list"))
        await c.setWork(ScreenWork(worker: .session("c2"), computer: SampleData.computerName, app: "Maps", doing: "Find the way"))
        await c.setBotScreen(BotScreenNow(app: "Maps"), bot: "ember")
        await c.setOff(["Attic"], takes: .milliseconds(10))
        let ember = Bot(id: "ember", name: "Ember", mainSession: "s_ember")
        for source in [ConversationModel.Source.session(row), .bot(ember)] {
            let page = BotScreenModel(source: source, at: "Attic", client: c)
            await page.look()
            #expect(page.now == nil && page.away && page.read)
        }
        // There again.
        await c.setOff([], takes: .zero)
        let page = BotScreenModel(source: .session(row), at: "Attic", client: c)
        await page.look()
        #expect(page.title == "Write the list" && page.on == "Attic" && !page.away)
    }

    /// Of several tabs of one bot or session the card's own opens, and none in its place; on its environment alone.
    @Test func theCardsTabOpensAndNoOther() async throws {
        let c = FakeEngineClient(scenario: .quiet), row = try #require(await c.sessions().first { $0.id == "c2" })
        func tab(_ id: String, _ owner: ViewableTab.Owner) -> ViewableTab { ViewableTab(id: id, computer: SampleData.computerName, owner: owner, title: id, url: "https://example.com/" + id, width: 640, height: 400) }
        await c.setTabs([tab("t1", .session("c2")), tab("t2", .session("c2")), tab("b1", .bot("ember")), tab("b2", .bot("ember"))])
        let ember = Bot(id: "ember", name: "Ember", mainSession: "s_ember")
        func opens(_ source: ConversationModel.Source, at: String? = SampleData.computerName, _ tab: String?) async -> String? { await ConversationModel.browserTab(of: source, at: at, tab: tab, client: c)?.tab.id }
        for (source, id) in [(ConversationModel.Source.session(row), "t2"), (.bot(ember), "b2")] {
            #expect(await opens(source, id) == id)
            #expect(await opens(source, "closed") == nil)
            await c.setOff(["Attic"], takes: .milliseconds(10))
            #expect(await opens(source, at: "Attic", id) == nil)
        }
        #expect(await opens(.session(row), at: nil, nil) == "t1")
    }

    /// While another device has it, the page says which and there is nothing to take over; while this phone has it, that the bot waits.
    @Test func thePageSaysWhoHasTheScreen() async {
        let c = FakeEngineClient(scenario: .screenShare), ember = Bot(id: "ember", name: "Ember", mainSession: "s_ember")
        var work = ScreenWork(worker: me, computer: SampleData.computerName, app: "Notes", doing: "Write the list", taken: .init(by: "iPad"))
        await c.setWork(work)
        let page = BotScreenModel(bot: ember, at: SampleData.computerName, client: c)
        await page.look()
        try? await Task.sleep(for: .milliseconds(200))
        #expect(page.title == "Your iPad has control of Studio" && !page.canTakeOver)
        work.taken = .init(mine: true)
        await c.setWork(work)
        await page.look()
        #expect(page.title == "Ember waits until you give it back" && page.canTakeOver)
        work.taken = nil
        await c.setWork(work)
        await page.look()
        #expect(page.title == "Write the list" && page.canTakeOver)
    }
}
