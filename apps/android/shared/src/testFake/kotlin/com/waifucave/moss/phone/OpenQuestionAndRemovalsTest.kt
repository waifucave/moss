package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.*
import androidx.compose.runtime.CompositionLocalProvider
import com.waifucave.moss.phone.ui.ConversationScreen
import com.waifucave.moss.phone.ui.LocalNow
import com.waifucave.moss.phone.ui.LocalStill
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.vm.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Open-question parity and live removals on Android: skipping a bot's question, refreshing when a question is asked or
 * closed elsewhere, drawing the question record and the answer bubble, and handling BotRemoved / SessionRemoved in lists,
 * the tab bar and an open conversation.
 */
class OpenQuestionAndRemovalsTest {
    @Test fun questionRefreshOnAskedAndClosedElsewhereAndSkip() = runTest {
        val c = FakeEngineClient(Scenario.quiet)
        val alpha = SampleData.bots.first { it.id == "alpha" }
        val m = ConversationModel(ConversationModel.Source.OfBot(alpha), c)
        val events = Channel<EngineEvent>(Channel.UNLIMITED)
        backgroundScope.launch { c.events().collect { events.send(it) } }
        testScheduler.runCurrent()
        m.load(); m.loadComposer()
        assertNull(m.question)

        // Asked live: QuestionChanged refreshes the open question and adds the asked record.
        val asked = AskQuestion(
            "ask_live_1",
            listOf(
                AskQuestion.Part("Plan", "Ship tonight?", listOf(AskQuestion.Option("Yes"), AskQuestion.Option("Wait"))),
                AskQuestion.Part("Notes", "Include changelog?", listOf(AskQuestion.Option("Yes"))),
            ),
        )
        c.askQuestion(alpha.mainSession, asked)
        while (m.question == null) m.apply(events.receive())
        assertEquals("ask_live_1", m.question?.callId)
        val row = m.messages.last { it.role == MessageRole.question }.question!!
        assertEquals(2, row.parts.size)
        assertEquals(QuestionState.Open, row.state)

        // Closed elsewhere: composer clears and the asked row folds to Answered.
        c.closeQuestionElsewhere(alpha.mainSession, "ask_live_1", QuestionState.Answered)
        while (m.question != null) m.apply(events.receive())
        assertEquals(QuestionState.Answered, m.messages.last { it.role == MessageRole.question }.question?.state)

        // Asked again and skipped here: sends skipQuestion and folds to Skipped.
        val asked2 = AskQuestion("ask_live_2", header = "Reminder", text = "Set a reminder?", options = listOf(AskQuestion.Option("Yes")))
        c.askQuestion(alpha.mainSession, asked2)
        while (m.question == null) m.apply(events.receive())
        assertTrue(m.skipQuestion("ask_live_2"))
        assertEquals(listOf(alpha.mainSession to "ask_live_2"), c.questionsSkipped)
        while (m.messages.last { it.role == MessageRole.question }.question?.state != QuestionState.Skipped) {
            m.apply(events.receive())
        }
        assertNull(m.question)
    }

    @Test fun botRemovedDropsBotFromListAndMarksOpenConversationGone() = runTest {
        val c = FakeEngineClient(Scenario.quiet)
        val luna = SampleData.bots.first { it.id == "luna" }
        val pins = MemoryPinStore(listOf("luna", "alpha"))
        val list = BotsListModel(c, pins)
        val conv = ConversationModel(ConversationModel.Source.OfBot(luna), c)
        list.load(); conv.load(); conv.loadComposer()
        assertTrue(list.rows.any { it.id == "luna" })
        assertTrue(list.isPinned("luna"))
        assertNotNull(conv.question)

        c.removeBot("luna")
        list.apply(EngineEvent.BotRemoved("luna"))
        conv.apply(EngineEvent.BotRemoved("luna"))

        assertFalse(list.rows.any { it.id == "luna" })
        assertFalse(list.isPinned("luna"))
        assertEquals(listOf("alpha"), pins.pinned)
        assertTrue(conv.gone)
        assertNull(conv.question)
        assertNull(conv.turnLine)
        assertEquals("This bot was deleted on your environment.", conv.errorText)
        conv.draft = "hello"
        assertFalse(conv.canSend)
        assertFalse(conv.canPress)
        assertFalse(conv.send())
        assertFalse(conv.sendPress("Monday"))
        assertTrue(c.sent.isEmpty())
    }

    @Test fun sessionRemovedDropsFromListAndTabBarAndMarksOpenConversationGone() = runTest {
        val c = FakeEngineClient(Scenario.tabBar)
        val sessions = SessionsListModel(c)
        val barStore = MemoryBarStore(mutableMapOf(SampleData.computerName to listOf("c1", "c2")))
        val bar = TabBarModel(c, sessions, barStore, SampleData.computerName, backgroundScope)
        sessions.load()
        val c2 = sessions.sessions.first { it.id == "c2" }
        val conv = bar.conversation(c2)
        bar.show("c2")
        testScheduler.runCurrent()
        assertTrue(sessions.sessions.any { it.id == "c2" })
        assertTrue(bar.isOnBar("c2"))

        c.removeSession("c2")
        bar.apply(EngineEvent.SessionRemoved("c2"))
        testScheduler.runCurrent()

        assertFalse(sessions.sessions.any { it.id == "c2" })
        assertFalse(bar.isOnBar("c2"))
        assertEquals(listOf("c1"), barStore.ids(SampleData.computerName))
        assertTrue(conv.gone)
        assertEquals("This conversation was deleted on your environment.", conv.errorText)
        conv.draft = "still there?"
        assertFalse(conv.send())
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class OpenQuestionUiTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun drawsMultiPartQuestionRecordAndAnswerBubbleAndHidesComposerWhenGone() {
        val c = FakeEngineClient(Scenario.quiet)
        val alpha = SampleData.bots.first { it.id == "alpha" }
        val asked = AskedQuestion(
            callId = "ask_ui_1",
            header = "Day",
            text = "Which day suits you?",
            options = listOf("Tuesday", "Thursday"),
            state = QuestionState.Answered,
            parts = listOf(
                AskedQuestion.Part("Day", "Which day suits you?", listOf("Tuesday", "Thursday")),
                AskedQuestion.Part("Time", "Morning or afternoon?", listOf("Morning", "Afternoon")),
            ),
        )
        c.setConversation(
            alpha.mainSession,
            listOf(
                ChatMessage("q1", MessageRole.question, asked.text, SampleData.ago(120), question = asked),
                ChatMessage("a1", MessageRole.user, "Tuesday", SampleData.ago(110), answersQuestion = "ask_ui_1"),
                ChatMessage("a2", MessageRole.user, "Earlier answer", SampleData.ago(100), answersQuestion = "ask_old", answersQuestionText = "Earlier question?"),
            ),
        )
        val model = ConversationModel(ConversationModel.Source.OfBot(alpha), c)
        val cards = CardsModel(c, PhoneApp.moss, now = { SampleData.now })

        compose.setContent {
            CompositionLocalProvider(LocalNow provides SampleData.now, LocalStill provides true) {
                MossTheme(dark = false) {
                    ConversationScreen(model, cards, onBack = {}, startsAtTop = true)
                }
            }
        }
        compose.waitForIdle()

        // The question keeps its card, with what was picked: that needs no bubble of the person's. An answer to one that isn't read here has its caption.
        compose.onAllNodesWithText("Which day suits you?").assertCountEquals(1)
        compose.onNodeWithText("Morning or afternoon?").assertIsDisplayed()
        compose.onNodeWithText("Tuesday").assertIsSelected()
        compose.onNodeWithText("Thursday").assertIsNotSelected()
        compose.onNodeWithText("Earlier question?").assertIsDisplayed()
        compose.onNodeWithContentDescription("Your answer: Tuesday").assertDoesNotExist()

        // Once the bot is deleted, the deletion notice shows and the composer is gone.
        c.removeBot(alpha.id)
        compose.waitUntil(5_000) {
            compose.onAllNodesWithText("This bot was deleted on your environment.").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithText("This bot was deleted on your environment.").assertIsDisplayed()
        assertTrue(compose.onAllNodesWithText("Message Alpha").fetchSemanticsNodes().isEmpty())
    }
}
