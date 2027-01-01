package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.waifucave.moss.phone.client.*
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.*
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** How far under the person's last word the bot's next stands, whatever that is: 16 under "Seen", and 16 under a question answered in its card. */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h1800dp-mdpi")
class AnswerSpacingTest(private val largest: Boolean) {
    companion object { @JvmStatic @ParameterizedRobolectricTestRunner.Parameters(name = "largest={0}") fun letters() = listOf(arrayOf<Any>(false), arrayOf<Any>(true)) }
    @get:Rule(order = 1) val compose = createAndroidComposeRule<ComponentActivity>()
    /** What the last change still has to say on the app's main loop is said before the next test begins, which has the same loop. */
    @get:Rule(order = 0) val loop = object : org.junit.rules.ExternalResource() { override fun after() = org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle() }

    private val s = "s_ember"
    private val day = AskQuestion("ask_day", text = "Which day?", options = listOf(AskQuestion.Option("Friday"), AskQuestion.Option("Saturday")))

    private fun open(set: FakeEngineClient.() -> Unit = {}): FakeEngineClient {
        if (largest) org.robolectric.RuntimeEnvironment.setFontScale(2f)
        compose.runOnUiThread { compose.activity.actionBar?.hide() }
        val l = FakeLaunch.of(AppLaunch.Screen.conversation, scenario = Scenario.quiet, openID = "ember").still()
        val c = l.client()
        val now = System.currentTimeMillis()
        c.setConversation(s, listOf(ChatMessage("u", MessageRole.user, "Book the train", now - 60_000, delivery = Delivery.Taken)))
        c.set()
        compose.setContent { CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) { MossApp(c, l.launch, false) } }
        compose.waitForIdle()
        return c
    }
    private fun wait(m: SemanticsMatcher) = compose.waitUntil(15_000) { compose.waitForIdle(); compose.onAllNodes(m, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
    private fun top(m: SemanticsMatcher, inside: Float = 0f): Float { wait(m); return compose.onAllNodes(m, useUnmergedTree = true).onLast().fetchSemanticsNode().boundsInRoot.top - inside }
    private fun foot(m: SemanticsMatcher, inside: Float = 0f): Float { wait(m); return compose.onAllNodes(m, useUnmergedTree = true).onLast().fetchSemanticsNode().boundsInRoot.bottom + inside }
    private val seen = hasTestTag("transcript-u")
    /** What is in its card, which goes on 12 over it and 16 under it. */
    private val question = hasTestTag("bot-question")

    @Test fun underSeenEachStandsAsAReplyDoes() {
        val c = open()
        wait(hasContentDescription("Seen", substring = true))
        compose.runOnIdle { c.startTurn(s) }
        assertEquals("the thinking bubble", 16f, top(hasTestTag("thinking-bubble")) - foot(seen), 1f)
        val at = (FakeScreenSamples.pieces(1440, 900)[1] as TabPiece.Frame).data
        compose.runOnIdle { c.setWork(ScreenWork(ScreenWorker.OfBot("ember"), SampleData.computerName, picture = 2), at) }
        wait(hasTestTag("computer-card-picture"))
        assertEquals("the computer", 16f, top(hasTestTag("computer-card")) - foot(seen), 1f)
        compose.runOnIdle { c.endWork(ScreenWorker.OfBot("ember")); c.finishTurn(s, "It is booked.") }
        assertEquals("the reply", 16f, top(hasText("It is booked."), 13f) - foot(seen), 1f)
    }
    @Test fun aQuestionStandsThereToo() {
        val c = open()
        compose.runOnIdle { c.askQuestion(s, day) }
        assertEquals(16f, top(question, 12f) - foot(seen), 1f)
    }
    @Test fun aQuestionWhoseMessageIsntLoadedStandsThereToo() {
        open { askQuestion(s, day); setConversation(s, listOf(ChatMessage("u", MessageRole.user, "Book the train", System.currentTimeMillis() - 60_000, delivery = Delivery.Taken))) }
        assertEquals(16f, top(question, 12f) - foot(seen), 1f)
    }
    @Test fun theSecretCardStandsThereToo() {
        val c = open()
        compose.runOnIdle { c.showPrompts(listOf(SecretPrompt("sample", "ember", "CALENDAR_KEY", "Ember needs your calendar key.", false))) }
        assertEquals(16f, top(hasTestTag("private-entry-card"), 16f) - foot(seen), 1f)
    }

    /** The thinking bubble and the message that takes its place stand alike under the card: nothing moves when it does. */
    @Test fun afterAPickTheBubbleAndTheReplyStandAsUnderAMessage() {
        val c = open { askQuestion(s, day) }
        wait(question)
        compose.onNodeWithText("Saturday").performClick()
        compose.waitForIdle()
        compose.runOnIdle { c.startTurn(s) }
        assertEquals("the thinking bubble", 16f, top(hasTestTag("thinking-bubble")) - foot(question, 16f), 1f)
        compose.runOnIdle { c.finishTurn(s, "It is booked.") }
        assertEquals("the reply, with the line over it", 16f, top(hasContentDescription("Reply to: Which day?")) - foot(question, 16f), 1f)
    }

    /** What was picked stands on the card from the press on: the answer comes back as a message a moment after the question is over. */
    @Test fun thePickStandsBeforeTheAnswerIsAMessage() {
        val asked = AskedQuestion("ask_day", text = "Which day?", options = listOf("Friday", "Saturday"), given = listOf(QuestionAnswer("Which day?", "Saturday")))
        assertEquals("Saturday", readQuestions(listOf(ChatMessage("q", MessageRole.question, "Which day?", 1, question = asked))).given["ask_day"]!!.single().answer)
    }
}
