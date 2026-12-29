package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.performClick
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
        compose.onAllNodesWithText(title).onFirst().performClick()
        compose.onNodeWithTag("session-top").assertExists()
        restart.emulateSavedInstanceStateRestore()
        compose.onNodeWithTag("session-top").assertExists()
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
