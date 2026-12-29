package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performTextInput
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.MossApp
import com.waifucave.moss.phone.ui.MossCodeApp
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
        val start = FakeLaunch.of(Screen.conversation).still()
        val client = start.client()
        restart.setContent { if (code) MossCodeApp(client, start.launch) else MossApp(client, start.launch) }
        compose.onNodeWithTag("composer-input").performTextInput("Half a thought, まだ途中")
        restart.emulateSavedInstanceStateRestore()
        compose.onNodeWithTag("composer-input").assertTextEquals("Half a thought, まだ途中")
    }

    @Test fun aBotsMessageBoxKeepsItsWords() = comesBackWithItsWords(code = false)

    @Test fun aSessionsMessageBoxKeepsItsWords() = comesBackWithItsWords(code = true)
}
