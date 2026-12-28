package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.assertHasNoClickAction
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.assertIsNotDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onLast
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.ChatMessage
import com.waifucave.moss.phone.model.EngineEvent
import com.waifucave.moss.phone.model.HeldBubble
import com.waifucave.moss.phone.model.MessageRole
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.model.ReplyLink
import com.waifucave.moss.phone.ui.ConversationScreen
import com.waifucave.moss.phone.ui.LocalNow
import com.waifucave.moss.phone.ui.LocalStill
import com.waifucave.moss.phone.ui.LocalReplyReader
import com.waifucave.moss.phone.ui.ReplyReader
import com.waifucave.moss.phone.ui.ordinaryReader
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.readQuestions
import com.waifucave.moss.phone.vm.CardsModel
import com.waifucave.moss.phone.vm.ConversationModel
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** A reply says what it answers, a press on that opens the thread, and holding a piece offers its reactions, Reply and Copy. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class ReplyThreadTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val fake = FakeEngineClient(Scenario.quiet).apply { keepsThreads = true; setConversation("s_ember", SampleData.threadConversation) }
    private lateinit var model: ConversationModel

    private fun open(reader: ReplyReader = ordinaryReader) {
        model = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots.first { it.id == "ember" }), fake)
        val cards = CardsModel(fake, PhoneApp.moss, now = { SampleData.now })
        compose.setContent { MossTheme(false) { CompositionLocalProvider(LocalNow provides SampleData.now, LocalStill provides true, LocalReplyReader provides reader) { ConversationScreen(model, cards, onBack = {}) } } }
        compose.waitUntil(10_000) { model.messages.isNotEmpty() }
        settle()
    }
    private fun settle() { compose.waitForIdle(); compose.mainClock.advanceTimeBy(1_000); compose.waitForIdle() }

    @Test fun aReplySaysWhatItAnswersAndItsThreadIsReadFromTheFirstMessageOn() {
        val read = readQuestions(SampleData.threadConversation)
        val by = SampleData.threadConversation.associateBy { it.id }
        assertEquals("Booked: the 9:40, coach 4, seats 31 and 32.", read.line(by.getValue("ember-4")))
        assertNull(read.line(by.getValue("ember-8")))
        assertEquals(listOf("ember-2", "ember-4", "ember-5", "ember-9"), SampleData.threadConversation.map { it.id }.filter { read.root(it) == "ember-2" })
        // One that isn't loaded is named as the environment says it begins.
val far = ChatMessage("b", MessageRole.bot, "Yes.", 2, replyTo = "a", thread = "a", replied = ReplyLink.Said(true, "At nine?"))
        assertEquals("At nine?", readQuestions(listOf(far)).line(far))
    }

    @Test fun theLineOverAReplyOpensItsThreadAndAMessageBesideItClosesIt() {
        open()
        compose.onNodeWithText("Ember took this message back").assertExists()
        compose.onNodeWithText("Edited").assertExists()
        // Just over the line, in the gap to the message above it: that is the line's too.
        compose.onAllNodesWithTag("reply-line").onLast().performTouchInput { click(Offset(centerX, -2.dp.toPx())) }
        settle()
        compose.onNodeWithTag("reply-thread").assertIsDisplayed()
        assertEquals(listOf("ember-2", "ember-4", "ember-5", "ember-9"), model.thread.messages.map { it.id })
        // What is written goes to the thread's last message.
        assertEquals("Reply", model.placeholder)
        // The message box stands over the thread: a press on it writes, it doesn't close the thread.
        compose.onNodeWithTag("composer-input").performClick()
        settle()
        assertEquals("ember-2", model.openThread)
        compose.onNodeWithTag("composer-input").assertIsFocused()
        runBlocking { model.draft = "Which coach?"; assertTrue(model.send()) }
        settle()
        assertEquals("ember-9", model.messages.last().replyTo)
        compose.onNodeWithTag("reply-thread").assertIsDisplayed()
        runBlocking { model.apply(EngineEvent.Message("s_ember", ChatMessage("ember-20", MessageRole.bot, "By the way, it rains on Friday.", SampleData.now + 5_000))) }
        settle()
        compose.onNodeWithTag("reply-thread").assertDoesNotExist()
        assertNull(model.openThread)
    }

    @Test fun aReplyThatCannotBeReadStaysInTheThread() {
        val words = SampleData.threadConversation.first { it.id == "ember-9" }.text
        open(throwingReader(words))
        compose.onNodeWithTag("plain-reply", useUnmergedTree = true).assertExists()
        compose.onAllNodesWithTag("reply-line").onLast().performClick()
        settle()
        compose.onNode(hasText(words) and hasAnyAncestor(hasTestTag("reply-thread")), useUnmergedTree = true).assertExists()
        compose.onNodeWithContentDescription("Close the thread").performClick()
        settle()
        compose.onNodeWithTag("plain-reply", useUnmergedTree = true).assertExists()
    }

    @Test fun theThreadOwnsAccessibilityUntilItCloses() {
        open()
        compose.onNodeWithTag("bot-top-title").assertExists()
        compose.onAllNodesWithTag("reply-line").onLast().performClick()
        settle()
        compose.onNodeWithTag("reply-thread").assertIsDisplayed()
        compose.onNodeWithTag("composer-input").assertExists()
        compose.onNodeWithTag("bot-top-title").assertDoesNotExist()
        compose.onNodeWithTag("reply-line").assertDoesNotExist()
        compose.onNodeWithText("Ember took this message back").assertDoesNotExist()
        compose.onNodeWithContentDescription("Close the thread").performClick()
        settle()
        compose.onNodeWithTag("reply-thread").assertDoesNotExist()
        compose.onNodeWithTag("bot-top-title").assertExists()
        compose.onAllNodesWithTag("reply-line").onLast().assertIsFocused()
    }

    @Test fun aHeldPieceTakesAReactionAndLetsItGo() {
        open()
        fun hold() { compose.onNode(hasContentDescription("Ember: It's in your calendar.", substring = true) and hasAnyAncestor(hasTestTag("transcript-ember-8"))).performTouchInput { longClick() }; settle() }
        hold()
        compose.onNodeWithTag("message-menu").assertIsDisplayed()
        compose.onNodeWithContentDescription("React with \u2705").performClick()
        settle()
        assertEquals(listOf(listOf("ember-8", "0", "\u2705", "It's in your calendar.")), fake.reacted)
        compose.onNodeWithTag("message-menu").assertDoesNotExist()
        compose.onNodeWithContentDescription("Your reaction: \u2705").performClick()
        settle()
        assertEquals(null, fake.reacted.last()[2])
    }

    /** A reaction is its bubble's: it is lifted with it, and it stands in the thread too, where nothing is pressed. */
    @Test fun aReactionGoesWithItsBubbleAndStandsInTheThread() {
        val thumb = hasContentDescription("Your reaction: \uD83D\uDC4D")
        fake.setConversation("s_ember", basicMessages("report"))
        open()
        compose.onNode(thumb).assertIsDisplayed()
        compose.onAllNodes(hasText("the guestbook", substring = true), useUnmergedTree = true)[0].performTouchInput { longClick() }
        settle()
        compose.onNodeWithTag("message-menu").assertIsDisplayed()
        compose.onNode(thumb).assertDoesNotExist()
        compose.onNodeWithText("Reply").performClick()
        settle()
        compose.onNode(thumb and hasAnyAncestor(hasTestTag("reply-thread"))).assertIsDisplayed().assertHasNoClickAction()
    }

    /** A pull to the left answers the bubble it began on. */
    @Test fun aPullAnswersTheBubbleItBeganOn() {
        fake.setConversation("s_ember", basicMessages("report"))
        open()
        // (By a distance of its own: letters are a pixel wide here, and a pull across the words is a short one.)
        compose.onAllNodes(hasText("the guestbook", substring = true), useUnmergedTree = true)[0].performTouchInput { down(center); repeat(8) { moveBy(Offset(-10.dp.toPx(), 0f)) }; up() }
        settle()
        assertEquals("the pull opens the thread", "report-2", model.openThread)
        assertEquals("to answer that message", "report-2", model.answering)
        assertEquals("and that bubble of it", "1", model.answeringOn?.piece)
    }

    /** A report longer than the page: its first bubble, held to be answered, is in sight in the thread; once the answer is there, the thread is at its end. */
    @Test fun theHeldBubbleOfALongReportStaysInSight() {
        fake.setConversation("s_ember", listOf(ChatMessage("long", MessageRole.bot, (1..24).joinToString("\n\n") { "Part $it of it." }, SampleData.now - 60_000)))
        open()
        fun inThread(words: String) = compose.onNode(hasText(words) and hasAnyAncestor(hasTestTag("reply-thread")), useUnmergedTree = true)
        runBlocking { model.openThread("long", answer = true, on = HeldBubble("0", "Part 1 of it.")) }
        settle()
        inThread("Part 1 of it.").assertIsDisplayed()
        inThread("Part 24 of it.").assertIsNotDisplayed()
        runBlocking { model.draft = "That one."; assertTrue(model.send()) }
        settle()
        inThread("Part 24 of it.").assertIsDisplayed()
    }

    /** The bubble that is held is the one that is answered: the line says its words, and an older reply how the message begins. */
    @Test fun theHeldBubbleIsTheOneThatIsAnswered() {
        val report = basicMessages("report")
        fake.setConversation("s_ember", report.filter { it.id != "report-4" && it.id != "report-5" })
        open()
        fun bubble(words: String) = compose.onAllNodes(hasText(words, substring = true), useUnmergedTree = true)[0]
        bubble("Can you sign in there today?").performTouchInput { longClick() }
        settle()
        compose.onNodeWithText("Reply").performClick()
        settle()
        assertEquals(HeldBubble("3", "Can you sign in there today?"), model.answeringOn)
        assertEquals(mapOf("report-2" to setOf("3")), model.answered)
        runBlocking { model.draft = "Yes, tonight after eight."; assertTrue(model.send()) }
        settle()
        assertNull(model.answeringOn)
        val answer = model.messages.last()
        assertEquals(HeldBubble("3", "Can you sign in there today?"), answer.repliedOn)
        assertEquals("Can you sign in there today?", readQuestions(model.messages).line(answer))
        assertEquals("the thread shows which one", mapOf("report-2" to setOf("3")), model.answered)
        val before = answer.copy(repliedOn = null)
        assertEquals("Your site runs at the new place now. Two things didn't come along.", readQuestions(report.take(2) + before).line(before))
    }

    @Test fun replyInTheMenuOpensTheThreadWithThatMessage() {
        open()
        compose.onNode(hasContentDescription("Ember: It's in your calendar.", substring = true) and hasAnyAncestor(hasTestTag("transcript-ember-8"))).performTouchInput { longClick() }
        settle()
        compose.onNodeWithText("Reply").performClick()
        settle()
        assertEquals("ember-8", model.answering)
        assertEquals(listOf("ember-8"), model.thread.messages.map { it.id })
    }

    /** An environment that keeps none of it names no messages: a reply then carries the words it answers. */
    @Test fun withoutTheEnvironmentAReplyCarriesTheWords() {
        fake.keepsThreads = false
        open()
        assertFalse(model.keepsReplies("ember-8"))
        compose.onNode(hasContentDescription("Ember: It's in your calendar.", substring = true) and hasAnyAncestor(hasTestTag("transcript-ember-8"))).performTouchInput { longClick() }
        settle()
        compose.onNodeWithContentDescription("Another reaction").assertDoesNotExist()
        compose.onNodeWithText("Reply").performClick()
        settle()
        assertEquals("It's in your calendar.", model.quote)
        assertNull(model.openThread)
    }
}
