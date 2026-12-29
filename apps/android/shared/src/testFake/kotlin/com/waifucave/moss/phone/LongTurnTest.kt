package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.MessagePage
import com.waifucave.moss.phone.client.PageReach
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.ChatMessage
import com.waifucave.moss.phone.model.ConnectionState
import com.waifucave.moss.phone.model.EngineEvent
import com.waifucave.moss.phone.model.MessageRole
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.model.ToolAction
import com.waifucave.moss.phone.ui.ConversationScreen
import com.waifucave.moss.phone.ui.LocalStill
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.vm.CardsModel
import com.waifucave.moss.phone.vm.ConversationModel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * A turn of hundreds of calls after the last message, over an engine whose pages are so many events: what the conversation shows when it is opened,
 * read again and read further back.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class LongTurnTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    /** A session's log as an engine keeps it, by its places: a message, or what the person isn't shown (`null`). */
    private class Log(var rows: List<ChatMessage?>, val session: String = "s_alpha", fake: FakeEngineClient = FakeEngineClient(Scenario.quiet)) : EngineClient by fake {
        val reads = mutableListOf<Long?>()
        var down = false
        private suspend fun read(before: Long?, limit: Int, from: Long?, back: Long?): MessagePage {
            val seq = { r: Pair<Long, ChatMessage?> -> r.first }
            val said = { r: Pair<Long, ChatMessage?> -> r.second?.role in setOf(MessageRole.user, MessageRole.bot, MessageRole.agent) }
            val p = PageReach.read(if (before == null) null else from, back, seq, said, { it.second != null }) { at ->
                if (down) throw FakeEngineClient.Failure("down")
                reads += at
                val end = minOf(at?.toInt() ?: rows.size, rows.size)
                val start = maxOf(0, end - limit)
                PageReach.Read((start until end).map { it.toLong() to rows[it] }, start > 0, seq)
            }
            return MessagePage(session, p.items.mapNotNull { it.second }, p.hasMore, p.low, p.high)
        }
        override suspend fun conversation(bot: String, before: Long?, limit: Int) = read(before, limit, null, null)
        override suspend fun conversation(bot: String, before: Long?, limit: Int, from: Long?, back: Long?) = read(before, limit, from, back)
        override suspend fun history(session: String, before: Long?, limit: Int) = read(before, limit, null, null)
        override suspend fun history(session: String, before: Long?, limit: Int, from: Long?, back: Long?) = read(before, limit, from, back)
    }

    private fun row(seq: Int, text: String = "Message $seq.", session: String = "s_alpha", bot: MessageRole = MessageRole.bot) =
        ChatMessage("$session#$seq", if (seq % 2 == 0) MessageRole.user else bot, text, SampleData.now - (5_000 - seq) * 1_000L)
    private fun rows(n: Int) = (0 until n).map { row(it) }
    private fun names(r: IntRange) = r.map { "Message $it." }
    /** Of each call what the bot thought, the call and its result. */
    private fun calls(n: Int) = List<ChatMessage?>(n * 3) { null }
    private val alpha = ConversationModel.Source.OfBot(SampleData.bots.first { it.id == "alpha" })
    private fun texts(m: ConversationModel) = m.messages.map { it.text }

    @Test fun theLatestMessagesShowHoweverLongTheTurnHasWorked() = runTest {
        val m = ConversationModel(alpha, Log(rows(130) + calls(300)))
        m.load()
        assertEquals(names(70..129), texts(m))
        assertTrue(m.hasEarlier)
        m.loadEarlier(); m.loadEarlier()
        assertEquals(names(0..129), texts(m))
    }

    @Test fun readAgainWhileItRunsTakesNothingAway() = runTest {
        val log = Log(rows(130) + calls(300))
        val m = ConversationModel(alpha, log)
        m.load(); m.loadEarlier()
        assertEquals(names(10..129), texts(m))
        repeat(3) {
            log.rows += calls(30)
            log.reads.clear()
            m.apply(EngineEvent.EventsMissed)
            assertEquals(names(10..129), texts(m))
            assertTrue(m.hasEarlier)
            // Only as far back as was read already: the page, and one more where it doesn't reach that.
            assertTrue("${log.reads}", log.reads.size <= 2)
        }
        m.loadEarlier()
        assertEquals(names(0..129), texts(m))
        assertFalse(m.hasEarlier)
    }

    @Test fun withinItsStretchThePageIsRight() = runTest {
        val log = Log(rows(130))
        val m = ConversationModel(alpha, log)
        m.load(); m.loadEarlier()
        // Corrected, and gone: in the page. Before it: as it stands.
        log.rows = log.rows.mapIndexed { i, r -> when (i) { 128 -> row(128, "corrected"); 127 -> null; 20 -> row(20, "corrected long ago"); else -> r } } + row(130)
        m.apply(EngineEvent.EventsMissed)
        assertEquals(names(10..126) + "corrected" + names(129..130), texts(m))
    }

    @Test fun whatWasMissedIsFilledInBeforeWhatWasHeardSince() = runTest {
        val log = Log(rows(70))
        val m = ConversationModel(alpha, log)
        m.load()
        assertEquals(names(10..69), texts(m))
        // 200 more, of which the phone heard only the last, right after it was told that it had missed some; the link is gone just then.
        log.rows = rows(270)
        log.down = true
        m.apply(EngineEvent.EventsMissed)
        m.apply(EngineEvent.Message("s_alpha", row(269)))
        assertEquals("Message 269.", texts(m).last())
        log.down = false
        m.apply(EngineEvent.Connection(ConnectionState.Connected))
        assertEquals("nothing is missing between the two", names(10..269), texts(m))
    }

    @Test fun aLogThatBeganAnewLeavesNothingOfTheOldOne() = runTest {
        val log = Log(rows(130))
        val m = ConversationModel(alpha, log)
        m.load(); m.loadEarlier()
        // Longer than a page, but not as long as it was.
        log.rows = (0 until 90).map { row(it, "new $it") }
        m.apply(EngineEvent.EventsMissed)
        assertEquals((30..89).map { "new $it" }, texts(m))
        assertTrue(m.hasEarlier)
        log.rows = listOf(row(0, "a new beginning"), row(1, "hello"))
        m.apply(EngineEvent.EventsMissed)
        assertEquals(listOf("a new beginning", "hello"), texts(m))
        assertFalse(m.hasEarlier)
    }

    @Test fun anOlderVersionOpensAtTheActualForkInsteadOfTheFirstLoadedQuestion() = runTest {
        val session = SampleData.sessions.first { it.id == "c1" }.copy(chat = true)
        val log = Log((0 until 180).map { row(it, session = "c1", bot = MessageRole.agent) }, "c1")
        val m = ConversationModel(ConversationModel.Source.OfSession(session), log)
        m.startsAt = 35
        m.load()
        assertTrue(m.needsVersionPage)
        assertEquals(null, m.startsAtMessage)
        m.loadEarlier()
        assertTrue(m.needsVersionPage)
        m.loadEarlier()
        assertFalse(m.needsVersionPage)
        assertEquals("c1#36", m.startsAtMessage)
    }

    @Test fun aCodingSessionsPageReachesItsLastMessage() = runTest {
        val session = SampleData.sessions.first { it.id == "c1" }
        val log = Log((0 until 20).map { row(it, session = "c1", bot = MessageRole.agent) } + calls(300), "c1")
        val m = ConversationModel(ConversationModel.Source.OfSession(session), log)
        m.load()
        assertEquals(names(0..19), texts(m))
        log.rows += calls(100)
        m.apply(EngineEvent.EventsMissed)
        assertEquals(names(0..19), texts(m))
    }

    /** A coding session's calls as Android draws them, one row each; a message now and then ([every], 0: none). */
    private fun worked(from: Int, n: Int, every: Int) = (from until from + n).map { i ->
        if (every > 0 && i % every == 0) row(i, session = "c1", bot = MessageRole.agent)
        else ChatMessage("c1#$i", MessageRole.note, "", SampleData.now - (5_000 - i) * 1_000L, action = ToolAction("call_$i", null, "Bash", null))
    }
    private fun places(m: ConversationModel) = m.messages.map { it.id.substringAfter('#').toInt() }

    @Test fun afterThousandsOfMissedEventsTheNewestStandAloneAndTheButtonGoesOnFromThem() = runTest {
        val log = Log((0 until 20).map { row(it, session = "c1", bot = MessageRole.agent) }, "c1")
        val m = ConversationModel(ConversationModel.Source.OfSession(SampleData.sessions.first { it.id == "c1" }), log)
        m.load()
        assertEquals((0..19).toList(), places(m))
        log.rows += worked(20, 3_000, every = 30)
        log.reads.clear()
        m.apply(EngineEvent.EventsMissed)
        // Five pages, and not one more: the newest 300, with nothing of the old conversation right above them.
        assertEquals(5, log.reads.size)
        assertEquals((2_720..3_019).toList(), places(m))
        assertTrue(m.hasEarlier)
        // On from there, every event once, down to what was shown before.
        repeat(60) { if (m.hasEarlier) m.loadEarlier() }
        assertEquals((0..3_019).toList(), places(m))
    }

    @Test fun aSessionThatOnlyWorkedShowsThatFirstAndItsMessagesWhereTheyAreInReach() = runTest {
        // 300 calls: the message before them comes in above. 3,000: the newest stand, after fifteen pages at most.
        for ((n, reads) in listOf(840 to 15, 9_000 to 15)) {
            val log = Log((0 until 20).map { row(it, session = "c1", bot = MessageRole.agent) } + worked(20, n, every = 0), "c1")
            val m = ConversationModel(ConversationModel.Source.OfSession(SampleData.sessions.first { it.id == "c1" }), log)
            m.load()
            assertTrue("$n: ${log.reads.size}", log.reads.size <= reads)
            assertEquals("$n", (n + 19), places(m).last())
            assertEquals("$n: no gap", places(m).first()..places(m).last(), places(m).let { it.first()..(it.first() + it.size - 1) })
            assertEquals("$n", n == 840, m.messages.any { it.role == MessageRole.agent })
        }
    }

    /** A bot's messages are never let go for its work, however much of it there was: an older engine gives nothing else. */
    @Test fun aBotsMessagesStayBehindThousandsOfMissedCalls() = runTest {
        val log = Log(rows(130))
        val m = ConversationModel(alpha, log)
        m.load()
        log.rows += calls(1_000)
        m.apply(EngineEvent.EventsMissed)
        assertEquals(names(70..129), texts(m))
        // But for more messages than five pages hold, the newest of them.
        log.rows += (3_130 until 4_130).map { row(it) }
        m.apply(EngineEvent.EventsMissed)
        assertEquals(names(3_830..4_129), texts(m))
        assertTrue(m.hasEarlier)
    }

    /** On the screen: the last message in sight, when it opens and after it is read again; the button brings the ones before; never the line of the start. */
    @Test fun theScreenKeepsTheMessagesAndTheButtonWorks() {
        val log = Log(rows(130) + calls(300))
        val model = ConversationModel(alpha, log)
        val cards = CardsModel(log, PhoneApp.moss, now = { SampleData.now })
        compose.setContent {
            CompositionLocalProvider(LocalStill provides true) { MossTheme(false) { ConversationScreen(model, cards, onBack = {}) } }
        }
        fun seen(text: String) = compose.onAllNodes(hasText(text, substring = true), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
        compose.waitUntil(10_000) { model.messages.isNotEmpty() }
        compose.waitForIdle()
        assertTrue(seen("Message 129."))
        assertFalse(seen("This is the start of your conversation"))
        log.rows += calls(100)
        compose.runOnIdle { runBlocking { model.apply(EngineEvent.EventsMissed) } }
        compose.waitForIdle()
        assertTrue("still in sight after it was read again", seen("Message 129."))
        assertFalse(seen("This is the start of your conversation"))
        compose.onNodeWithTag("conversation-list").performScrollToIndex(0)
        compose.waitForIdle()
        compose.onNodeWithText("Show earlier messages").performClick()
        compose.waitUntil(10_000) { model.messages.first().text == "Message 10." }
        compose.waitForIdle()
        assertTrue("where they were reading", seen("Message 70."))
    }
}
