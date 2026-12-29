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
        #expect(line(ScreenWork(worker: me, computer: "Studio", taken: .init())) == "One of your devices has control of Studio")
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

    /// At work on two environments: the one that is shown stays until it ends there.
    @Test func theOneThatIsShownStaysUntilItEndsThenTheNext() {
        let m = ComputerInUse(worker: me, client: FakeEngineClient(scenario: .quiet))
        for place in ["Studio", "Laptop"] { m.changed(me, computer: place, ScreenWork(worker: me, computer: place)) }
        m.changed(me, computer: "Laptop", ScreenWork(worker: me, computer: "Laptop", doing: "Reading"))
        #expect(m.now?.computer == "Studio")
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
}
