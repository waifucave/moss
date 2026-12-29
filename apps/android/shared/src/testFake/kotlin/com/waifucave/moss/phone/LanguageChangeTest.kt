package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.MossApp
import com.waifucave.moss.phone.ui.PhoneWords
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** A language picked while a screen stands is what that screen says at once, and back again. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class LanguageChangeTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun theScreenSpeaksTheLanguagePickedAtOnce() {
        val start = FakeLaunch.of(Screen.settings, Scenario.quiet).still()
        val client = start.client()
        compose.setContent { MossApp(client, start.launch) }
        fun says(line: String) = compose.onAllNodesWithText(line).fetchSemanticsNodes().isNotEmpty()
        val before = PhoneWords.choice
        try {
            compose.waitForIdle()
            assertTrue(says("Environments"))
            compose.runOnIdle { PhoneWords.choose("ja") }
            compose.waitForIdle()
            assertTrue(says("環境") && !says("Environments"))
            compose.runOnIdle { PhoneWords.choose("en") }
            compose.waitForIdle()
            assertTrue(says("Environments"))
        } finally { PhoneWords.choose(before) }
    }
}
