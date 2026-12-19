package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.model.ConnectionState
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.Foreground
import com.waifucave.moss.phone.ui.MossApp
import com.waifucave.moss.phone.ui.MossCodeApp
import com.waifucave.moss.phone.vm.LinkKeeper
import com.waifucave.moss.phone.vm.RECONNECTING_TEXT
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
 * Putting an app away and coming back: the phone dials the computer at once, and until the link is up the screens keep what
 * they showed, with a quiet "Reconnecting…" line and no "Can't reach" notice. Both apps, on the fake client.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class KeepAliveTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val aMessageOfYours = SemanticsMatcher("a message of the person's") { n ->
        n.config.getOrNull(SemanticsProperties.ContentDescription)?.any { it.startsWith("You: ") } == true
    }

    private fun shows(m: SemanticsMatcher) = compose.onAllNodes(m, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
    private fun showsText(t: String) = shows(hasText(t, substring = true))

    /** Opens an app on the fake, waits for `ready`, puts it away with the link gone, and brings it back. */
    private fun awayAndBack(code: Boolean, launch: FakeLaunch, ready: () -> Boolean): FakeEngineClient {
        val fake = launch.client()
        val front = Foreground()
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) {
                val client = remember { fake }
                if (code) MossCodeApp(client, launch.launch, false, foreground = front) else MossApp(client, launch.launch, false, foreground = front)
            }
        }
        compose.waitUntil(20_000) { ready() }
        compose.waitForIdle()
        assertEquals("no dial before the app is put away", 0, fake.networkChangedCount)
        // Put away: the computer closes the link as silent; the phone's dial on return is answered only later.
        compose.runOnIdle { front.inFront = false }
        fake.holdsDial = true
        fake.dropLink()
        compose.waitForIdle()
        compose.runOnIdle { front.inFront = true }
        compose.waitForIdle()
        return fake
    }

    /** `fixedBar`: a conversation, where the line stands in a fixed place under the top (not a row of the list). */
    private fun assertReconnectingThenLive(fake: FakeEngineClient, fixedBar: Boolean = false, stillShown: () -> Boolean) {
        assertEquals("dialled once, at once, on the return", 1, fake.networkChangedCount)
        compose.waitUntil(5_000) { showsText(RECONNECTING_TEXT) }
        if (fixedBar) assertTrue("the line is in its fixed place under the top", shows(hasTestTag("reconnecting")))
        assertTrue("what was shown stays", stillShown())
        assertFalse("no Can't reach notice while it comes back", showsText("Can't reach"))
        // The computer answers: the quiet line goes, and the screen is as it was.
        fake.comeBack()
        compose.waitUntil(5_000) { !showsText(RECONNECTING_TEXT) }
        assertTrue(stillShown())
        assertFalse(showsText("Can't reach"))
    }

    @Test fun mossBotsListBackFromTheBackgroundDialsAtOnceAndKeepsTheBots() {
        val fake = awayAndBack(false, FakeLaunch.of(Screen.search).still()) { showsText("Juniper") }
        assertReconnectingThenLive(fake) { showsText("Juniper") }
    }

    @Test fun mossConversationBackFromTheBackgroundDialsAtOnceAndKeepsTheConversation() {
        // The long conversation, read from its top: the newest message is far below, and the line is still seen.
        val fake = awayAndBack(false, FakeLaunch.of(Screen.conversation, scrollTop = true).still()) { shows(aMessageOfYours) }
        assertReconnectingThenLive(fake, fixedBar = true) { shows(aMessageOfYours) }
    }

    @Test fun codeSessionsListBackFromTheBackgroundDialsAtOnceAndKeepsTheSessions() {
        val fake = awayAndBack(true, FakeLaunch.of(Screen.search).still()) { showsText("Fix the flaky pairing test") }
        assertReconnectingThenLive(fake) { showsText("Fix the flaky pairing test") }
    }

    @Test fun codeConversationBackFromTheBackgroundDialsAtOnceAndKeepsTheConversation() {
        val fake = awayAndBack(true, FakeLaunch.of(Screen.session, openID = "c1").still()) { shows(aMessageOfYours) }
        assertReconnectingThenLive(fake, fixedBar = true) { shows(aMessageOfYours) }
    }

    /** The quiet line stands in for the notice only for a while: a link still down after the window shows the notice again. */
    @Test fun theQuietLineLastsTheWindowThenTheNoticeIsBack() = runTest {
        var now = 1_000_000L
        val fake = FakeEngineClient()
        val link = LinkKeeper(fake, backgroundScope, now = { now })
        fake.holdsDial = true
        link.heard(ConnectionState.Connected)
        assertFalse(link.reconnecting)
        link.heard(ConnectionState.Unreachable(now))
        assertTrue("dropped: coming back", link.reconnecting)
        now += LinkKeeper.WINDOW_MS
        testScheduler.advanceTimeBy(LinkKeeper.WINDOW_MS + 1)
        testScheduler.runCurrent()
        assertFalse("past the window: the notice", link.reconnecting)
        link.returnedToFront()
        assertTrue("back in front: the window starts again", link.reconnecting)
        assertEquals(1, fake.networkChangedCount)
        link.heard(ConnectionState.Connected)
        assertFalse(link.reconnecting)
    }
}
