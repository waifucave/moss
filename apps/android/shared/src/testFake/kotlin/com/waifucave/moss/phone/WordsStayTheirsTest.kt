package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextReplacement
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.HeldBubble
import com.waifucave.moss.phone.model.HostCalls
import com.waifucave.moss.phone.model.RoutinePatch
import com.waifucave.moss.phone.ui.BotInstructions
import com.waifucave.moss.phone.ui.KeptForms
import com.waifucave.moss.phone.ui.LocalKeptForms
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.RoutineEditor
import com.waifucave.moss.phone.vm.BotInstructionsModel
import com.waifucave.moss.phone.vm.ConversationModel
import com.waifucave.moss.phone.vm.HostDraftStore
import com.waifucave.moss.phone.vm.RoutineEditModel
import com.waifucave.moss.phone.vm.RoutinesModel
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

/** What is kept through Android ending the app goes back where it was written, once, and never over what came since unasked. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class WordsStayTheirsTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val client = FakeEngineClient(Scenario.quiet)
    private val restart by lazy { StateRestorationTester(compose) }

    /** A form as the apps hold one: the kept words in the state Android is handed. */
    private fun shown(form: @Composable () -> Unit) = restart.setContent {
        val words = rememberSaveable(saver = HostDraftStore.Saver) { HostDraftStore() }
        CompositionLocalProvider(LocalKeptForms provides KeptForms(words, "h")) { MossTheme { form() } }
    }

    private fun waitForTag(tag: String) = compose.waitUntil(10_000) { compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }
    private fun waitForWords(words: String) = compose.waitUntil(10_000) { compose.onAllNodesWithText(words).fetchSemanticsNodes().isNotEmpty() }

    @Test fun anotherBotOfTheSameNameNeverGetsTheFirstOnesDraft() {
        var bot = "alpha"
        shown { BotInstructions("Alpha", remember { BotInstructionsModel(bot, client) }) }
        waitForTag("bot-instructions")
        compose.onNodeWithTag("bot-instructions").performTextReplacement("Only for the first")
        compose.waitForIdle()
        bot = SampleData.bots.first { it.id != "alpha" }.id
        restart.emulateSavedInstanceStateRestore()
        waitForTag("bot-instructions")
        compose.onNodeWithText("Only for the first", substring = true).assertDoesNotExist()
    }

    @Test fun instructionsChangedMeanwhileAreSaidAndTheirsCanBeTaken() {
        shown { BotInstructions("Alpha", remember { BotInstructionsModel("alpha", client) }) }
        waitForTag("bot-instructions")
        compose.onNodeWithTag("bot-instructions").performTextReplacement("Written on the phone")
        compose.waitForIdle()
        runBlocking { client.host(HostCalls.setInstructions("alpha", "Changed on the desktop")) }
        restart.emulateSavedInstanceStateRestore()
        waitForWords("Changed on your environment")
        compose.onNodeWithText("Use what is there").performClick()
        compose.onNodeWithTag("bot-instructions").assertTextContains("Changed on the desktop", substring = true)
    }

    @Test fun aRoutineChangedMeanwhileIsSaidAndOnesOwnCanBeKept() {
        val (bot, routine) = runBlocking {
            SampleData.bots.firstNotNullOf { b -> RoutinesModel(b, client).also { it.load() }.routines?.firstOrNull()?.let { b to it } }
        }
        shown { RoutineEditor(remember { RoutineEditModel(routine, RoutinesModel(bot, client)) }, bot) {} }
        waitForTag("routine-instructions")
        compose.onNodeWithTag("routine-instructions").performTextReplacement("Written on the phone")
        compose.waitForIdle()
        runBlocking { client.host(HostCalls.editRoutine(routine.id, bot.id, RoutinePatch(instructions = "Changed on the desktop"))) }
        restart.emulateSavedInstanceStateRestore()
        waitForWords("Changed on your environment")
        compose.onNodeWithText("Keep mine").performClick()
        compose.onNodeWithTag("routine-instructions").assertTextContains("Written on the phone", substring = true)
    }

    @Test fun aSendWhoseAnswerWasLostGoesUnderTheSameIdAfterARestart() = runTest {
        val ids = mutableListOf<String>()
        fun lost(id: String) { ids += id; if (ids.size == 1) throw IllegalStateException("no answer came") }
        val lossy = object : EngineClient by client {
            override suspend fun send(session: String, text: String, clientMessageId: String, images: List<String>, files: List<String>) {
                client.send(session, text, clientMessageId, images, files); lost(clientMessageId)
            }
            override suspend fun send(session: String, text: String, clientMessageId: String, images: List<String>, files: List<String>, replyTo: String?, on: HeldBubble?) {
                client.send(session, text, clientMessageId, images, files, replyTo, on); lost(clientMessageId)
            }
        }
        fun box(words: HostDraftStore) =
            ConversationModel(ConversationModel.Source.OfBot(SampleData.bots.first { it.id == "alpha" }), lossy, hostID = "h", draftStore = words)
        val words = HostDraftStore()
        val before = box(words)
        before.load()
        before.draft = "Book the table"
        assertFalse(before.send())

        val kept = HostDraftStore.of(words.saved())
        val after = box(kept)
        after.load()
        assertEquals("Book the table", after.draft)
        assertTrue(after.send())
        assertEquals(2 to 1, ids.size to ids.toSet().size)
        // (Answered for, it is held no more: the same words written again are a new message.)
        after.draft = "Book the table"
        assertTrue(after.send())
        assertEquals(2, ids.toSet().size)
    }
}
