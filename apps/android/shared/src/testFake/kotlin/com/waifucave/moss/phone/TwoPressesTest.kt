package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.MossApp
import com.waifucave.moss.phone.ui.MossCodeApp
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** A second press can arrive before the first one's screen is gone, on a phone that is busy: it takes nothing more away. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class TwoPressesTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private fun closedTwice(code: Boolean, under: String) {
        val start = FakeLaunch.of(Screen.settings).still()
        val client = start.client()
        compose.setContent { if (code) MossCodeApp(client, start.launch) else MossApp(client, start.launch) }
        val press = compose.onNodeWithContentDescription("Close").fetchSemanticsNode().config[SemanticsActions.OnClick].action!!
        compose.runOnUiThread { press(); press() }
        compose.waitForIdle()
        compose.onNodeWithTag(under).assertExists()
    }

    @Test fun settingsClosedTwiceLeaveMossOnItsBots() = closedTwice(code = false, under = "bots-list")

    @Test fun settingsClosedTwiceLeaveMossCodeOnItsSessions() = closedTwice(code = true, under = "new-prompt")
}
