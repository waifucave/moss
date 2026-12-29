package com.waifucave.moss.phone

import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.BotScreenModel
import com.waifucave.moss.phone.vm.ComputerInUse
import com.waifucave.moss.phone.vm.ConversationModel
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runTest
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
        assertEquals("One of your devices has control of Studio", line(work.copy(taken = ScreenWork.Taken())))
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
}
