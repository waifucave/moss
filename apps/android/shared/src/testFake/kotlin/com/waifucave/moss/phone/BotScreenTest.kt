package com.waifucave.moss.phone

import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.model.BotScreenNow
import com.waifucave.moss.phone.model.Pt
import com.waifucave.moss.phone.model.TabPicture
import com.waifucave.moss.phone.vm.BotScreenModel
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** What a bot does on a screen, as its page shows it, and its screen given back. */
@RunWith(RobolectricTestRunner::class)
class BotScreenTest {
    @Test fun nothingThenItsPictureAndPointerAndTheOneThatIsHereIsNotSentAgain() = runTest {
        val c = FakeEngineClient(Scenario.screenShare)
        val bot = c.bots()[0]
        val m = BotScreenModel(bot, c, decode = { TabPicture(null) })
        m.look()
        assertTrue(m.read && m.now == null && !m.away)
        c.setBotScreen(bot.id, BotScreenNow(app = "Notes", doing = "Write the list", number = 4, picture = byteArrayOf(1), pointer = Pt(0.25, 0.5)))
        m.look()
        assertEquals(listOf<Any?>("Write the list", Pt(0.25, 0.5)), listOf(m.title, m.now?.pointer))
        val first = m.picture
        assertNotNull(first)
        m.look()
        assertEquals(4L, c.botScreenAsks.last())
        assertSame(first, m.picture)
        c.setBotScreen(bot.id, null)
        m.look()
        assertNull(m.now)
        assertNull(m.picture)
    }

    /** The card's bar: who uses which computer, or who has it. */
    @Test fun theCardNamesTheComputerAndWhoHasIt() = runTest {
        val c = FakeEngineClient(Scenario.screenShare)
        val bot = c.bots()[0]
        val m = BotScreenModel(bot, c)
        val here = c.hosts().first { it.isActive }.name
        suspend fun line(now: BotScreenNow): String { c.setBotScreen(bot.id, now); m.look(); return m.line("Ember") }
        assertEquals("", m.line("Ember"))
        assertEquals("Ember is using $here", line(BotScreenNow(whole = true)))
        assertEquals("Ember is using a browser", line(BotScreenNow(browser = true)))
        assertEquals("You have control of $here", line(BotScreenNow(taken = true)))
        assertEquals("Your iPad has control of $here", line(BotScreenNow(taken = true, holder = "Your iPad")))
        m.ends()
        assertTrue(!m.uses && m.line("Ember").isEmpty())
    }

    /** The bot's own environment is off, and it takes five seconds to say so. */
    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    @Test fun anEnvironmentThatIsOffHoldsUpNobodysAnswer() = runTest {
        val c = FakeEngineClient(Scenario.screenShare)
        val bot = c.bots()[0].copy(computer = "Attic")
        c.offPlaces += "Attic"
        // At work on the connected one: shown at once.
        c.setBotScreen(bot.id, BotScreenNow(app = "Notes"))
        val first = BotScreenModel(bot, c)
        first.look()
        assertEquals(listOf("Using Notes", null), listOf(first.title, first.on))
        assertTrue(testScheduler.currentTime < 1_000)
        // At work nowhere: that is said while the one that is off is still asked, and what begins meanwhile is shown.
        c.setBotScreen(bot.id, null)
        val m = BotScreenModel(bot, c)
        val follows = backgroundScope.launch { m.follow() }
        testScheduler.advanceTimeBy(1_500)
        assertTrue(m.read && m.now == null && !m.away)
        c.setBotScreen(bot.id, BotScreenNow(app = "Maps"))
        testScheduler.advanceTimeBy(500)
        assertEquals("Using Maps", m.title)
        follows.cancel()
    }

    @Test fun oneThatCouldNotBeReachedIsLetBeForAWhile() = runTest {
        val c = FakeEngineClient(Scenario.screenShare)
        val bot = c.bots()[0].copy(computer = "Attic")
        c.offPlaces += "Attic"
        val m = BotScreenModel(bot, c)
        m.look()
        m.look()
        assertEquals(listOf(1, 2), listOf("Attic", "").map { place -> c.placesAsked.count { it == place } })
        assertTrue(m.read && !m.away)
    }

    @Test fun givingBackNamesTheBotAndAComputersOwnScreenIsTakenFromNobody() = runTest {
        val c = FakeEngineClient(Scenario.screenShare)
        val bot = c.bots()[0]
        c.setBotScreen(bot.id, BotScreenNow(whole = true))
        val m = BotScreenModel(bot, c)
        m.look()
        assertEquals("Using this environment", m.title)
        c.setBotScreen(bot.id, BotScreenNow(app = "Notes"))
        m.look()
        assertEquals("Using Notes", m.title)
        assertTrue(!m.canTakeOver)
        m.learn()
        assertTrue(m.canTakeOver)
        m.takeOver().giveBack()
        com.waifucave.moss.phone.vm.ScreenDisplaysModel(c).giveBack()
        assertEquals(listOf(bot.id), c.givenBack)
    }
}
