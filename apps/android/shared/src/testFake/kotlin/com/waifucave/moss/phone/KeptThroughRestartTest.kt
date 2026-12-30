package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performTextInput
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.MossApp
import com.waifucave.moss.phone.ui.MossCodeApp
import com.waifucave.moss.phone.vm.HostDraftStore
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Android ends a process that was put away, and starts it again where the person comes back: words not yet sent are still theirs. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class KeptThroughRestartTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private fun comesBackWithItsWords(code: Boolean) {
        val restart = StateRestorationTester(compose)
        // (With nothing waiting: a card or a question would stand where the message box is.)
        val start = FakeLaunch.of(if (code) Screen.session else Screen.conversation, Scenario.quiet).still()
        val client = start.client()
        restart.setContent { if (code) MossCodeApp(client, start.launch) else MossApp(client, start.launch) }
        compose.onNodeWithTag("composer-input").performTextInput("Half a thought, まだ途中")
        restart.emulateSavedInstanceStateRestore()
        compose.onNodeWithTag("composer-input").assertTextEquals("Half a thought, まだ途中")
    }

    @Test fun aBotsMessageBoxKeepsItsWords() = comesBackWithItsWords(code = false)

    @Test fun aSessionsMessageBoxKeepsItsWords() = comesBackWithItsWords(code = true)

    @Test fun mossCodeOpensAgainOnTheSessionThatWasOpen() {
        val restart = StateRestorationTester(compose)
        val start = FakeLaunch.of(Screen.home, Scenario.quiet).still()
        val client = start.client()
        val title = runBlocking { client.sessions() }.filter { it.isListed && !it.isPrivate && it.archived != true }.maxBy { it.updatedAt }.title!!
        restart.setContent { MossCodeApp(client, start.launch) }
        compose.onNodeWithContentDescription("Open the side panel").performClick()
        // (A row of the panel says its title, where it is and how it stands in one.)
        compose.onAllNodesWithContentDescription(title, substring = true).onFirst().performClick()
        compose.onNodeWithTag("session-top").assertExists()
        restart.emulateSavedInstanceStateRestore()
        compose.onNodeWithTag("session-top").assertExists()
    }

    @Test fun aNewBotHalfFilledInIsThereAgain() {
        val restart = StateRestorationTester(compose)
        val start = FakeLaunch.of(Screen.home, Scenario.quiet).still()
        val client = start.client()
        restart.setContent { MossApp(client, start.launch) }
        // (The panel has its button once the bots are read.)
        compose.waitUntil(10_000) { compose.onAllNodesWithContentDescription("New bot").fetchSemanticsNodes().isNotEmpty() }
        compose.onAllNodesWithContentDescription("New bot").onFirst().performClick()
        compose.onNodeWithTag("new-bot-task").performTextInput("Plan our meals")
        restart.emulateSavedInstanceStateRestore()
        compose.onNodeWithTag("new-bot-task").assertTextContains("Plan our meals", substring = true)
    }

    @Test fun whatWasWrittenAsABotsInstructionsIsThereWhenTheyAreOpenedAgain() {
        val restart = StateRestorationTester(compose)
        val start = FakeLaunch.of(Screen.conversation, Scenario.quiet, openID = "alpha").still()
        val client = start.client()
        restart.setContent { MossApp(client, start.launch) }
        fun open() {
            compose.onNodeWithTag("bot-top-face", useUnmergedTree = true).performTouchInput { longClick() }
            compose.onNodeWithText("Instructions").performClick()
            compose.waitUntil(10_000) { compose.onAllNodesWithTag("bot-instructions").fetchSemanticsNodes().isNotEmpty() }
        }
        open()
        compose.onNodeWithTag("bot-instructions").performTextInput("Answer in one line. ")
        restart.emulateSavedInstanceStateRestore()
        open()
        compose.onNodeWithTag("bot-instructions").assertTextContains("Answer in one line.", substring = true)
    }

    @Test fun mossCodesUnsentFirstMessageIsThereAgain() {
        val restart = StateRestorationTester(compose)
        val start = FakeLaunch.of(Screen.home, Scenario.quiet).still()
        val client = start.client()
        restart.setContent { MossCodeApp(client, start.launch) }
        compose.onNodeWithTag("new-prompt").performTextInput("Tidy the release notes")
        restart.emulateSavedInstanceStateRestore()
        compose.onNodeWithTag("new-prompt").assertTextContains("Tidy the release notes", substring = true)
    }

    @Test fun aPrivateChatsFirstWordsAreWrittenDownNowhere() {
        val restart = StateRestorationTester(compose)
        val start = FakeLaunch.of(Screen.home, Scenario.quiet).still()
        val client = start.client()
        restart.setContent { MossCodeApp(client, start.launch) }
        compose.onAllNodesWithTag("start-in").onFirst().performClick()
        compose.onNodeWithTag("start-private").performSemanticsAction(SemanticsActions.OnClick)
        // (The pill under the sheet says it: the box is a private chat's from here.)
        compose.waitUntil(10_000) { compose.onAllNodesWithContentDescription("Private chat").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("new-prompt").performTextInput("Only between us")
        restart.emulateSavedInstanceStateRestore()
        compose.onNodeWithText("Only between us").assertDoesNotExist()
    }

    @Test fun whatIsSavedStaysWithinWhatAndroidHandsOver() {
        val store = HostDraftStore()
        store.setDraft("short", "h", "a")
        store.setQuote("quoted", "h", "a")
        store.setDraft("x".repeat(HostDraftStore.SAVED_LETTERS + 1), "h", "b")
        val back = HostDraftStore.of(store.saved())
        assertEquals("short", back.draft("h", "a"))
        assertEquals("quoted", back.quote("h", "a"))
        assertEquals("", back.draft("h", "b"))
        assertNull(back.quote("h", "b"))
    }
}
