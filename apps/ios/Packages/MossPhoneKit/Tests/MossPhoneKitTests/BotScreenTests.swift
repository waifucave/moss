import Testing
import UIKit
@testable import MossPhoneKit

/// What a bot does on a screen, as its page shows it, and the screen taken over from the bot and given back.
@MainActor @Suite struct BotScreenTests {
    private func client() async -> (FakeEngineClient, Bot) {
        let c = FakeEngineClient(scenario: .screenShare)
        return (c, try! await c.bots()[0])
    }
    private func picture(_ side: CGFloat = 40) -> Data {
        UIGraphicsImageRenderer(size: CGSize(width: side, height: side / 2)).jpegData(withCompressionQuality: 0.8) { UIColor.gray.setFill(); $0.fill(CGRect(x: 0, y: 0, width: side, height: side)) }
    }
    private func until(_ what: () async -> Bool) async { for _ in 0..<400 where !(await what()) { try? await Task.sleep(for: .milliseconds(10)) } }

    @Test func nothingThenItsPictureAndItsPointerAndTheOneThatIsHereIsNotAskedForAgain() async {
        let (c, bot) = await client(), m = BotScreenModel(bot: bot, client: c)
        await m.look()
        #expect(m.read && m.now == nil && !m.away)
        await c.setBotScreen(BotScreenNow(app: "Notes", doing: "Write the list", number: 4, picture: picture(), pointer: CGPoint(x: 0.25, y: 0.5)), bot: bot.id)
        await m.look()
        #expect(m.title == "Write the list")
        #expect(m.image != nil && m.now?.pointer == CGPoint(x: 0.25, y: 0.5))
        let first = m.image
        await m.look()
        #expect(await c.botScreenAsks.last == .some(4))
        #expect(m.image === first)
        await c.setBotScreen(nil, bot: bot.id)
        await m.look()
        #expect(m.now == nil && m.image == nil)
    }

    @Test func whatItUsesIsSaidWhereItSaidNothing() async {
        let (c, bot) = await client(), m = BotScreenModel(bot: bot, client: c)
        await c.setBotScreen(BotScreenNow(whole: true), bot: bot.id)
        await m.look()
        #expect(m.title == "Using this environment")
        await c.setBotScreen(BotScreenNow(app: "Notes"), bot: bot.id)
        await m.look()
        #expect(m.title == "Using Notes")
    }

    @Test func takeOverIsOfferedOnlyWhereThereIsAScreen() async {
        let (c, bot) = await client(), m = BotScreenModel(bot: bot, client: c)
        await m.look()
        #expect(!m.canTakeOver)
        await c.setBotScreen(BotScreenNow(app: "Notes"), bot: bot.id)
        await m.look()
        await until { m.canTakeOver }
        #expect(m.canTakeOver)
        await c.setBotScreen(nil, bot: bot.id)
        await m.look()
        #expect(!m.canTakeOver)
        let none = FakeEngineClient(scenario: .quiet), other = try! await none.bots()[0], there = BotScreenModel(bot: other, client: none)
        await none.setBotScreen(BotScreenNow(app: "Notes"), bot: other.id)
        await there.look()
        try? await Task.sleep(for: .milliseconds(200))
        #expect(there.now != nil && !there.canTakeOver)
    }

    @Test func thePageIsHeadedWithWhoseItIs() {
        #expect(BotScreenPage.title(Bot(id: "e", name: "Ember", mainSession: "s")) == "Ember’s screen")
        #expect(BotScreenPage.title(Bot(id: "i", name: "Iris", mainSession: "s")) == "Iris’s screen")
    }

    /// The card's bar: who uses which computer, or who has it.
    @Test func theCardNamesTheComputerAndWhoHasIt() async {
        let (c, bot) = await client(), m = BotScreenModel(bot: bot, client: c), here = SampleData.computerName
        func line(_ now: BotScreenNow) async -> String { await c.setBotScreen(now, bot: bot.id); await m.look(); return m.line("Ember") }
        #expect(m.line("Ember").isEmpty)
        #expect(await line(BotScreenNow(whole: true)) == "Ember is using \(here)")
        #expect(await line(BotScreenNow(browser: true)) == "Ember is using a browser")
        #expect(await line(BotScreenNow(taken: true)) == "You have control of \(here)")
        #expect(await line(BotScreenNow(taken: true, holder: "Your iPad")) == "Your iPad has control of \(here)")
    }

    /// A coding session's card, under its agent's name; an environment that says nothing of it has none, and none is left when the turn is over.
    @Test func aCodingSessionHasTheCardWhereItsEnvironmentTellsOfIt() async {
        let (c, _) = await client(), row = try! await c.sessions().first { $0.id == "c2" }!
        let m = ConversationModel(source: .session(row), client: c).computer
        await m.look()
        #expect(m.now == nil && m.read)
        await c.setSessionScreen(BotScreenNow(whole: true, doing: "Opening the page", number: 1, picture: picture()), session: "c2")
        await m.look()
        #expect(m.image != nil)
        #expect(m.line(m.bot.name) == "\(AgentLook.of(row.backend).name) is using \(SampleData.computerName)")
        m.ends()
        #expect(m.now == nil && m.image == nil)
    }

    /// An answer that comes when the turn is over shows nothing any more.
    @Test func anAnswerAfterTheTurnShowsNothing() async {
        let (c, bot) = await client(), m = BotScreenModel(bot: bot, client: c)
        await c.setBotScreen(BotScreenNow(app: "Notes"), bot: bot.id)
        await c.holdNextScreenReply { await m.ends() }
        await m.look()
        #expect(m.now == nil)
    }

    @Test func anEnvironmentThatIsAwayIsSaid() async {
        let c = FakeEngineClient(scenario: .settingsOff), bot = Bot(id: "alpha", name: "Alpha", mainSession: "s_alpha")
        let m = BotScreenModel(bot: bot, client: c)
        await m.look()
        #expect(m.read && m.away && m.now == nil)
    }

    /// The bot's own environment is off, and it takes longer than this row to say so.
    @Test func anEnvironmentThatIsOffHoldsUpNobodysAnswer() async {
        let (c, its) = await client()
        var bot = its
        bot.computer = "Attic"
        await c.setOff(["Attic"], takes: .seconds(60))
        // At work on the connected one: shown at once.
        await c.setBotScreen(BotScreenNow(app: "Notes"), bot: bot.id)
        let first = BotScreenModel(bot: bot, client: c)
        await first.look()
        #expect(first.title == "Using Notes" && first.on == nil)
        // At work nowhere: that is said while the one that is off is still asked, and what begins meanwhile is shown.
        await c.setBotScreen(nil, bot: bot.id)
        let m = BotScreenModel(bot: bot, client: c)
        let follows = Task { await m.follow() }
        defer { follows.cancel() }
        await until { m.read }
        #expect(m.read && m.now == nil && !m.away)
        await c.setBotScreen(BotScreenNow(app: "Maps"), bot: bot.id)
        await until { m.now != nil }
        #expect(m.title == "Using Maps")
    }

    @Test func oneThatCouldNotBeReachedIsLetBeForAWhile() async {
        let (c, its) = await client()
        var bot = its
        bot.computer = "Attic"
        await c.setOff(["Attic"], takes: .milliseconds(10))
        let m = BotScreenModel(bot: bot, client: c)
        await m.look()
        await m.look()
        #expect(await c.placesAsked.filter { $0 == "Attic" }.count == 1)
        #expect(await c.placesAsked.filter { $0 == "" }.count == 2)
        #expect(m.read && !m.away)
    }

    @Test func takingOverStopsTheBotBeforeThePictureShowsAndGivingBackLetsItGoOn() async throws {
        let (c, bot) = await client()
        await c.setBotScreen(BotScreenNow(app: "Notes"), bot: bot.id)
        let m = BotScreenModel(bot: bot, client: c)
        await m.look()
        let displays = m.takeOver()
        await displays.load()
        let watch = displays.watchModel(for: try #require(displays.displays.first))
        watch.start()
        await until { watch.state == .live }
        #expect(await c.screenWatches.last?.takenFrom == [bot.id])
        watch.stop()
        await displays.giveBack()
        #expect(await c.givenBack == [bot.id])
    }

    @Test func aComputersOwnScreenIsTakenFromNobody() async throws {
        let (c, _) = await client()
        let displays = ScreenDisplaysModel(client: c)
        await displays.load()
        let watch = displays.watchModel(for: try #require(displays.displays.first))
        watch.start()
        await until { watch.state == .live }
        await displays.giveBack()
        #expect(await c.screenWatches.last?.takenFrom == [])
        #expect(await c.givenBack == [])
        watch.stop()
    }
}
