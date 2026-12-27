package com.waifucave.moss.phone

import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.model.BotScreenNow
import com.waifucave.moss.phone.model.Pt
import com.waifucave.moss.phone.model.TabPicture
import com.waifucave.moss.phone.vm.BotScreenModel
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

    @Test fun givingBackNamesTheBotAndAComputersOwnScreenIsTakenFromNobody() = runTest {
        val c = FakeEngineClient(Scenario.screenShare)
        val bot = c.bots()[0]
        c.setBotScreen(bot.id, BotScreenNow(whole = true))
        val m = BotScreenModel(bot, c)
        m.look()
        assertEquals("Using this computer", m.title)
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
