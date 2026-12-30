package com.waifucave.moss.phone

import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.BotScreenModel
import com.waifucave.moss.phone.vm.ComputerInUse
import com.waifucave.moss.phone.vm.ConversationModel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** The card of a computer in use: what the environments tell of it, its words and its picture. */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class ComputerInUseTest {
    private val me = ScreenWorker.OfBot("ember")
    private val session = ScreenWorker.OfSession("c2")
    private val ember = Bot(id = "ember", name = "Ember", mainSession = "s_ember")
    private fun model(c: FakeEngineClient, worker: ScreenWorker = me) = ComputerInUse(worker, c, decode = { TabPicture(null) })

    @Test fun theBarSaysWhoUsesWhatOrWhoHasIt() {
        val m = model(FakeEngineClient(Scenario.quiet))
        fun line(work: ScreenWork): String { m.changed(me, work.computer, work); return m.line("Ember") }
        assertTrue(m.line("Ember").isEmpty() && !m.uses)
        val work = ScreenWork(me, "Studio")
        assertEquals("Ember is using Studio", line(work))
        assertEquals("Ember is using a browser", line(work.copy(on = ScreenWork.On.browser)))
        assertEquals("You have control of Studio", line(work.copy(taken = ScreenWork.Taken(mine = true))))
        assertEquals("Your Travel iPad has control of Studio", line(work.copy(taken = ScreenWork.Taken(by = "Travel iPad"))))
        assertEquals("Another of your devices has control of Studio", line(work.copy(taken = ScreenWork.Taken())))
        assertEquals("Your Android phone has control of Studio", line(work.copy(taken = ScreenWork.Taken(by = "Android phone"))))
        val browser = work.copy(on = ScreenWork.On.browser)
        assertEquals("You have control of the browser", line(browser.copy(taken = ScreenWork.Taken(mine = true))))
        assertEquals("Your iPad has control of the browser", line(browser.copy(taken = ScreenWork.Taken(by = "iPad"))))
        assertEquals("Another of your devices has control of the browser", line(browser.copy(taken = ScreenWork.Taken())))
        m.changed(me, "Studio", null)
        assertTrue(m.now == null && !m.uses)
    }

    /** What was at work already when the conversation opens; another one's isn't this one's. */
    @Test fun whatIsAtWorkAlreadyIsListedAndAnOlderEnvironmentHasNoCard() = runTest {
        val c = FakeEngineClient(Scenario.quiet)
        c.setWork(ScreenWork(session, "Studio"))
        val mine = model(c).apply { list() }
        val its = model(c, session).apply { list() }
        assertEquals(listOf(false, true), listOf(mine.uses, its.uses))
        c.olderScreens = true
        assertFalse(model(c, session).apply { list() }.uses)
    }

    /** At work on two environments: the one that is shown stays until it ends there. */
    @Test fun theOneThatIsShownStaysUntilItEndsThenTheNext() {
        val m = model(FakeEngineClient(Scenario.quiet))
        for (place in listOf("Studio", "Laptop")) m.changed(me, place, ScreenWork(me, place))
        m.changed(me, "Laptop", ScreenWork(me, "Laptop", doing = "Reading"))
        assertEquals("Studio", m.now?.computer)
        // The one this phone has in hand comes first.
        m.changed(me, "Laptop", ScreenWork(me, "Laptop", taken = ScreenWork.Taken(mine = true)))
        assertEquals("Laptop", m.now?.computer)
        m.changed(me, "Laptop", null)
        assertEquals("Studio", m.now?.computer)
        m.changed(me, "Laptop", ScreenWork(me, "Laptop"))
        m.changed(me, "Studio", null)
        assertEquals("Laptop", m.now?.computer)
        m.changed(ScreenWorker.OfBot("other"), "Laptop", null)
        assertTrue(m.uses)
    }

    /** A picture is asked for only while the card is looked at, one a second at most, and never the one that is here. */
    @Test fun onlyANewPictureIsAskedForAndOnlyWhileItIsLookedAt() = runTest {
        val c = FakeEngineClient(Scenario.quiet)
        val m = model(c)
        val work = ScreenWork(me, SampleData.computerName, picture = 4)
        c.setWork(work, byteArrayOf(1))
        m.list()
        assertTrue(c.workAsks.isEmpty())
        val looks = backgroundScope.launch { m.look() }
        advanceTimeBy(3_500)
        assertNotNull(m.picture)
        assertEquals(listOf<Long?>(null), c.workAsks)
        for (n in 5L..8L) { c.setWork(work.copy(picture = n), byteArrayOf(1)); m.changed(me, work.computer, work.copy(picture = n)); advanceTimeBy(100) }
        advanceTimeBy(1_000)
        assertEquals(listOf<Long?>(null, 4), c.workAsks)
        looks.cancel()
    }

    /** The card has no picture for as short as can be: it is asked for as soon as it is told, and again after a second where that failed. */
    @Test fun theFirstPictureIsAskedForAtOnceAndAgainSoonAfterAFailure() = runTest {
        val c = FakeEngineClient(Scenario.quiet)
        val m = model(c)
        val work = ScreenWork(me, SampleData.computerName)
        m.changed(me, work.computer, work)
        val looks = backgroundScope.launch { m.look() }
        advanceTimeBy(300)
        c.setWork(work.copy(picture = 1), byteArrayOf(1))
        m.changed(me, work.computer, work.copy(picture = 1))
        runCurrent()
        assertEquals(1, c.workAsks.size)
        assertNotNull(m.picture)
        m.changed(me, work.computer, null)
        c.olderScreens = true
        m.changed(me, work.computer, work.copy(picture = 1))
        runCurrent()
        c.olderScreens = false
        assertNull(m.picture)
        advanceTimeBy(1_100)
        assertNotNull(m.picture)
        looks.cancel()
    }

    /** The page the card opens asks the environment the card is about, and gives a session's screen back as the session's. */
    @Test fun theCardsPageAsksWhereTheCardIsAndGivesTheSessionItsScreenBack() = runTest {
        val c = FakeEngineClient(Scenario.screenShare)
        val row = c.sessions().first { it.id == "c2" }
        c.setWork(ScreenWork(session, SampleData.computerName, app = "Notes", doing = "Write the list"))
        val page = BotScreenModel(ConversationModel.Source.OfSession(row), c, SampleData.computerName)
        page.look()
        assertEquals("Write the list", page.title)
        page.takeOver().giveBack()
        assertEquals(listOf("c2"), c.givenBack)
    }

    /** Taken over from a session's card, it is the session that stops, not a bot; from a bot's card the bot. */
    @Test fun takingOverFromASessionsCardNamesTheSession() = runTest {
        val c = FakeEngineClient(Scenario.screenShare)
        val row = c.sessions().first { it.id == "c2" }
        c.setWork(ScreenWork(session, SampleData.computerName, app = "Notes"))
        c.setWork(ScreenWork(me, SampleData.computerName, app = "Notes"))
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        try {
            for ((source, worker) in listOf(ConversationModel.Source.OfSession(row) to session, ConversationModel.Source.OfBot(ember) to me)) {
                val displays = BotScreenModel(source, c, SampleData.computerName).apply { look() }.takeOver().apply { load() }
                val watch = displays.watchModel(displays.displays.first())
                watch.start()
                runCurrent()
                assertEquals(listOf(worker), c.screens.watches.last().takenFrom)
                watch.stop()
                runCurrent()
            }
        } finally { Dispatchers.resetMain() }
    }

    /** At work on two environments, and the card's can't be reached as it is pressed: that is said, and the other's screen is never shown for it. */
    @Test fun thePageStaysWithTheCardsEnvironment() = runTest {
        val c = FakeEngineClient(Scenario.screenShare)
        val row = c.sessions().first { it.id == "c2" }
        c.setWork(ScreenWork(session, "Attic", app = "Notes", doing = "Write the list"))
        c.setWork(ScreenWork(session, SampleData.computerName, app = "Maps", doing = "Find the way"))
        c.setBotScreen("ember", BotScreenNow(app = "Maps"))
        c.offPlaces.add("Attic")
        for (source in listOf(ConversationModel.Source.OfSession(row), ConversationModel.Source.OfBot(ember))) {
            val page = BotScreenModel(source, c, "Attic").apply { look() }
            assertEquals(listOf(true, true, true), listOf(page.now == null, page.away, page.read))
        }
        // There again.
        c.offPlaces.clear()
        val page = BotScreenModel(ConversationModel.Source.OfSession(row), c, "Attic").apply { look() }
        assertEquals("Write the list", page.title)
        assertEquals("Attic", page.on)
        assertFalse(page.away)
    }

    /** Of several tabs of one bot or session the card's own opens, and none in its place; on its environment alone. */
    @Test fun theCardsTabOpensAndNoOther() = runTest {
        val c = FakeEngineClient(Scenario.quiet)
        val row = c.sessions().first { it.id == "c2" }
        fun tab(id: String, owner: ViewableTab.Owner) = ViewableTab(id, SampleData.computerName, owner, id, "https://example.com/$id", 640, 400)
        c.tabs = listOf(tab("t1", ViewableTab.Owner.Session("c2")), tab("t2", ViewableTab.Owner.Session("c2")), tab("b1", ViewableTab.Owner.Bot("ember")), tab("b2", ViewableTab.Owner.Bot("ember")))
        c.offPlaces.add("Attic")
        for ((source, id) in listOf(ConversationModel.Source.OfSession(row) to "t2", ConversationModel.Source.OfBot(ember) to "b2")) {
            val m = ConversationModel(source, c)
            assertEquals(id, m.watchCard(SampleData.computerName, id)?.tab?.id)
            assertNull(m.watchCard(SampleData.computerName, "closed"))
            assertNull(m.watchCard("Attic", id))
        }
    }

    /** While another device has it, the page says which and there is nothing to take over; while this phone has it, that the bot waits. */
    @Test fun thePageSaysWhoHasTheScreen() = runTest {
        val c = FakeEngineClient(Scenario.screenShare)
        val work = ScreenWork(me, SampleData.computerName, app = "Notes", doing = "Write the list")
        val page = BotScreenModel(ConversationModel.Source.OfBot(ember), c, SampleData.computerName)
        for ((taken, title, can) in listOf(Triple(ScreenWork.Taken(by = "iPad"), "Your iPad has control of Studio", false), Triple(ScreenWork.Taken(mine = true), "Ember waits until you give it back", true), Triple(null, "Write the list", true))) {
            c.setWork(work.copy(taken = taken))
            page.look()
            page.learn()
            assertEquals(title, page.title)
            assertEquals(can, page.canTakeOver)
        }
    }
}
