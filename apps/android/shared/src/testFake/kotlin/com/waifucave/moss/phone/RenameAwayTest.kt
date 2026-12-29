package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.MossCodeApp
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** A session's name is asked for from its own screen, and the app comes to rest with the question up. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class RenameAwayTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun renamingFromASessionComesToRest() {
        val start = FakeLaunch.of(Screen.session, Scenario.quiet).still()
        val client = start.client()
        compose.setContent { MossCodeApp(client, start.launch) }
        compose.onNodeWithContentDescription("Session actions").performClick()
        compose.onNodeWithText("Rename").performClick()
        compose.onNodeWithTag("session-rename").assertExists()
    }
}
