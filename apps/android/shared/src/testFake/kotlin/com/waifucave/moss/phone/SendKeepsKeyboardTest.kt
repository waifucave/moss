package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.SoftwareKeyboardController
import androidx.compose.ui.test.*
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.ChatMessage
import com.waifucave.moss.phone.model.MessageRole
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.ui.*
import com.waifucave.moss.phone.vm.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Both apps: sending a message leaves the keyboard up (the owner, 2026-12-22: "sending a message shouldnt close the keyboard"). The
 * field keeps its focus, empty, for the next message; with no focus a send takes none; a send that fails keeps the words and the focus.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class SendKeepsKeyboardTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private var hidden = 0
    private var shown = 0
    private val keyboard = object : SoftwareKeyboardController {
        override fun show() { shown++ }
        override fun hide() { hidden++ }
    }
    private lateinit var model: ConversationModel
    private val field get() = compose.onNodeWithTag("composer-input", useUnmergedTree = true)

    private fun show(code: Boolean, scenario: Scenario = Scenario.quiet, reading: Boolean = false): FakeEngineClient {
        val client = FakeEngineClient(scenario)
        val session = if (reading) "c1" else "c2"
        val source = if (code) ConversationModel.Source.OfSession(SampleData.sessions.first { it.id == session }) else ConversationModel.Source.OfBot(SampleData.bots.first())
        model = ConversationModel(source, client)
        val cards = CardsModel(client, if (code) PhoneApp.code else PhoneApp.moss, now = { SampleData.now })
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity, LocalSoftwareKeyboardController provides keyboard, LocalStill provides !reading) {
                MossTheme(false) { ConversationScreen(model, cards, onBack = {}, startsAtTop = reading) }
            }
        }
        compose.waitUntil(20_000) { model.offers != null }
        compose.waitForIdle()
        return client
    }
    private fun send() { compose.onNodeWithContentDescription("Send").performClick(); compose.waitForIdle() }

    private fun theFocusStays(code: Boolean) {
        show(code)
        field.performClick(); field.performTextInput("First message")
        send()
        compose.waitUntil(10_000) { model.draft.isEmpty() }
        compose.waitForIdle()
        assertEquals("", model.draft)
        field.assertIsFocused()
        field.performTextInput("Second")
        assertEquals("Second", model.draft)
        assertEquals("nothing puts the keyboard away", 0, hidden)
    }
    @Test fun aBotsComposerStaysOpen() = theFocusStays(code = false)

    @Test fun aFollowUpCanGoWhileTheBotIsStillAnswering() {
        val client = show(code = false)
        field.performClick(); field.performTextInput("First")
        send()
        compose.waitUntil(10_000) { model.isRunning }
        field.performTextInput("One more detail")
        send()
        assertEquals(listOf("First", "One more detail"), client.sent.map { it.second })
        compose.onNodeWithContentDescription("Stop").assertExists()
    }
    @Test fun aSessionsComposerStaysOpen() = theFocusStays(code = true)

    @Test fun controlEnterOnATabletSendsOnceAndKeepsFocus() {
        val client = show(code = true)
        field.performClick(); field.performTextInput("From the keyboard")
        field.performKeyInput {
            keyDown(Key.CtrlLeft)
            keyDown(Key.Enter); keyUp(Key.Enter)
            keyUp(Key.CtrlLeft)
        }
        compose.waitUntil(10_000) { model.draft.isEmpty() }
        assertEquals(listOf("From the keyboard"), client.sent.map { it.second })
        field.assertIsFocused()
    }

    @Test fun aFileAloneOffersSendAndGoesWithoutACaption() {
        val client = show(code = true)
        compose.runOnIdle { kotlinx.coroutines.runBlocking { model.stageFile("notes.txt", 1) { byteArrayOf(1) } } }
        send()
        compose.waitUntil(10_000) { model.stagedFiles.isEmpty() }
        assertEquals("", client.sent.single().second)
        assertFalse(model.canSend)
    }

    @Test fun anAnswerKeepsTheReadingPositionAndSendingGoesToTheEnd() {
        val client = show(code = true, scenario = Scenario.newRepliesDone, reading = true)
        val first = compose.onNodeWithTag("transcript-c1#2", useUnmergedTree = true)
        compose.runOnUiThread { model.draft = "Please check the totals again." }
        compose.waitForIdle()
        val top = first.assertIsDisplayed().getUnclippedBoundsInRoot().top
        compose.runOnUiThread { client.hear("c1", ChatMessage("c1#20", MessageRole.agent, "The totals agree.", SampleData.now)) }
        compose.waitUntil(10_000) { model.messages.lastOrNull()?.id == "c1#20" }
        compose.waitForIdle()
        assertEquals(top, first.assertIsDisplayed().getUnclippedBoundsInRoot().top)
        // The fake keeps working after a send. Its dots request frames forever,
        // so drive the clock and check the view throughout the send.
        compose.mainClock.autoAdvance = false
        compose.onNodeWithContentDescription("Send").performClick()
        repeat(30) { frame ->
            compose.mainClock.advanceTimeByFrame()
            compose.waitForIdle()
            if (frame >= 3) {
                compose.onNodeWithTag("transcript-" + model.messages.last().rowId, useUnmergedTree = true).assertIsDisplayed()
            }
        }
        assertEquals("", model.draft)
        assertEquals("Please check the totals again.", model.messages.last().text)
        compose.onNodeWithTag("jump-to-end").assertDoesNotExist()
    }

    @Test fun withTheKeyboardDownASendOpensNothing() {
        show(code = false)
        compose.runOnUiThread { model.draft = "From the rest" }
        compose.waitForIdle()
        send()
        compose.waitUntil(10_000) { model.draft.isEmpty() }
        compose.waitForIdle()
        field.assertIsNotFocused()
        assertEquals(0, shown)
    }

    @Test fun aSendThatFailsKeepsTheWordsAndTheFocus() {
        show(code = false, scenario = Scenario.sendFails)
        field.performClick(); field.performTextInput("Do not lose me")
        send()
        compose.waitUntil(10_000) { model.errorText != null }
        compose.waitForIdle()
        assertEquals("Do not lose me", model.draft)
        field.assertIsFocused()
        assertEquals(0, hidden)
    }
}
