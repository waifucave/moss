package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.AskQuestion
import com.waifucave.moss.phone.model.AskedQuestion
import com.waifucave.moss.phone.model.ChatMessage
import com.waifucave.moss.phone.model.MessageRole
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.model.QuestionAnswer
import com.waifucave.moss.phone.model.QuestionState
import com.waifucave.moss.phone.ui.ConversationScreen
import com.waifucave.moss.phone.ui.FileKind
import com.waifucave.moss.phone.ui.LocalNow
import com.waifucave.moss.phone.ui.LocalStill
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.readQuestions
import com.waifucave.moss.phone.vm.CardsModel
import com.waifucave.moss.phone.vm.ConversationModel
import com.waifucave.moss.phone.vm.QuestionRun
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class QuestionRunTest {
    private fun part(text: String, vararg options: String, several: Boolean = false) = AskQuestion.Part(null, text, options.map { AskQuestion.Option(it) }, several)

    @Test fun aPressAnswersAndAllGoOnceEachHasItsOwn() {
        val run = QuestionRun(AskQuestion("q", listOf(part("Day?", "Friday", "Saturday"), part("With?", "Ana", "Ben", several = true))))
        assertNull(run.press(1, 0))
        assertNull("one that takes several waits for Done", run.press(0, 1))
        run.press(1, 1)
        assertNull("the first may still be changed", run.press(0, 0))
        assertEquals(mapOf("Day?" to "Friday", "With?" to "Ana, Ben"), run.end(1))
    }

    @Test fun theOwnWordsAnswerWhatHasNoAnswerYet() {
        val run = QuestionRun(AskQuestion("q", listOf(part("Day?", "Friday", "Saturday"), part("When?", "Noon", "Evening"))))
        assertEquals(mapOf("Day?" to "Any", "When?" to "Any"), run.withWords("Any"))
        run.press(0, 0)
        assertEquals(mapOf("Day?" to "Friday", "When?" to "Any"), run.withWords("Any"))
    }

    @Test fun whatWasPickedStaysOnTheCardAndOwnWordsAreAMessage() {
        val asked = AskedQuestion("q", text = "Day?", options = listOf("Friday", "Saturday"), state = QuestionState.Answered)
        fun read(answer: String) = readQuestions(listOf(ChatMessage("1", MessageRole.question, "Day?", 1, question = asked),
            ChatMessage("2", MessageRole.user, answer, 2, answersQuestion = "q", answers = listOf(QuestionAnswer("Day?", answer)))))
        assertEquals(listOf("1"), read("Friday").messages.map { it.id })
        assertEquals("Friday", read("Friday").given.getValue("q").single().answer)
        val own = read("Neither, next week").messages.last()
        assertEquals("Neither, next week", own.text)
        assertNull(own.answersQuestion)
        assertEquals(listOf("1"), read("Skipped").messages.map { it.id })
    }

    @Test fun aBotsChatLeavesOutWhatOnlyTheBotIsTold() = runTest {
        val m = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots.first { it.id == "alpha" }), FakeEngineClient(Scenario.quiet))
        m.load()
        assertTrue(m.messages.none { it.forBot })
        assertEquals("an agent it started is there as its session's block", listOf("c2"), m.messages.mapNotNull { it.opened })
        assertEquals("Settings page", com.waifucave.moss.phone.ui.basicPart(m.messages.first { it.opened != null }.text.lines()[1])!!.rows.single().title)
    }

    @Test fun aFileIsToldByItsName() {
        assertEquals(listOf("PDF", "Image", "File"), listOf("Plan.pdf", "Map.PNG", "Makefile").map(FileKind::word))
        assertEquals(listOf("Trip plan", "Makefile", ".profile"), listOf("Trip plan.pdf", "Makefile", ".profile").map(FileKind::short))
    }

    @Test fun whatIsWrittenWhileABotsQuestionWaitsIsItsAnswer() = runTest {
        val c = FakeEngineClient(Scenario.quiet)
        val m = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots.first { it.id == "alpha" }), c)
        c.askQuestion("s_alpha", AskQuestion("ask_own", listOf(part("Day?", "Friday"))))
        m.load(); m.loadComposer(); m.refreshQuestion()
        m.draft = "Sunday"
        assertTrue(m.send())
        assertEquals(listOf("s_alpha" to mapOf("Day?" to "Sunday")), c.questionsAnswered)
        assertTrue(c.sent.isEmpty())
        assertEquals("", m.draft)
        assertNull(m.question)
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class BotQuestionTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    /** A bot's question stands in the conversation, and the message box stays. */
    @Test fun aPressOnAnOptionAnswersInTheConversation() {
        val fake = FakeEngineClient(Scenario.quiet)
        fake.askQuestion("s_alpha", AskQuestion("ask_day", text = "Which day?", options = listOf(AskQuestion.Option("Friday"), AskQuestion.Option("Saturday"))))
        val model = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots.first { it.id == "alpha" }), fake)
        val cards = CardsModel(fake, PhoneApp.moss) { SampleData.now }
        compose.setContent { MossTheme(false) { CompositionLocalProvider(LocalNow provides SampleData.now, LocalStill provides true) { ConversationScreen(model, cards, onBack = {}) } } }
        compose.waitUntil(10_000) { model.question != null }
        compose.waitForIdle()
        compose.onNodeWithTag("composer-row").assertIsDisplayed()
        compose.onNodeWithText("Saturday").assertIsNotSelected().performClick()
        compose.waitUntil(10_000) { model.question == null }
        compose.waitForIdle()
        assertEquals(listOf("s_alpha" to mapOf("Which day?" to "Saturday")), fake.questionsAnswered)
        compose.onNodeWithText("Saturday").assertIsSelected().assertIsNotEnabled()
        compose.onNodeWithText("Friday").assertIsNotSelected()
    }
}
