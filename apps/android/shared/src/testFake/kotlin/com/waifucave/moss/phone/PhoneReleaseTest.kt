package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.captureScreenRoboImage
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.model.PhoneRelease
import com.waifucave.moss.phone.ui.LocalStill
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.SettingsScreen
import com.waifucave.moss.phone.vm.SettingsModel
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** What a copy from the website says of a newer version, and the way to the privacy policy. */
@OptIn(ExperimentalRoborazziApi::class)
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class PhoneReleaseTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val opened = mutableListOf<String>()

    private fun settings(there: String?, own: String = "0.124.0") {
        val client = FakeEngineClient().also { it.environmentRuns = there }
        compose.setContent {
            CompositionLocalProvider(LocalUriHandler provides object : UriHandler { override fun openUri(uri: String) { opened += uri } }) {
                MossTheme { SettingsScreen(SettingsModel(client, own), "MOSS", onUnpaired = {}, onBack = {}) }
            }
        }
        compose.waitForIdle()
    }

    @Test fun aLaterVersionIsThreeLargerNumbers() {
        assertTrue(PhoneRelease.isLater("0.125.0", "0.124.9"))
        assertTrue(PhoneRelease.isLater("0.124.10", "0.124.9"))
        assertTrue(PhoneRelease.isLater("1.0.0", "0.124.9"))
        for (there in listOf("0.124.9", "0.124.8", "0.9.0", null, "", "test", "0.125")) assertFalse("$there", PhoneRelease.isLater(there, "0.124.9"))
    }

    @Test fun anEnvironmentWithALaterVersionLeadsToTheDownloads() {
        settings("0.125.0")
        compose.onNodeWithText("Your environment has 0.125.0, this app 0.124.0.").assertIsDisplayed()
        compose.onNodeWithTag("settings-newer").performClick()
        assertEquals(listOf("https://moss.waifucave.com/#phones"), opened)
    }

    @Test fun theSameVersionSaysNothing() {
        settings("0.124.0")
        assertEquals(0, compose.onAllNodesWithTag("settings-newer").fetchSemanticsNodes().size)
    }

    @Test fun aCopyFromTheShopSaysNothing() {
        val app = compose.activity.applicationContext
        shadowOf(app.packageManager).setInstallSourceInfo(app.packageName, "com.android.vending", "com.android.vending")
        settings("0.125.0")
        assertEquals(0, compose.onAllNodesWithTag("settings-newer").fetchSemanticsNodes().size)
    }

    @Test fun aboutLeadsToThePrivacyPolicy() {
        settings(null)
        compose.onNodeWithTag("settings-privacy-policy").assertDoesNotExist()
        compose.onNodeWithContentDescription("About MOSS").performClick()
        compose.onNodeWithTag("settings-privacy-policy").performClick()
        assertEquals(listOf(PhoneRelease.privacyPolicy), opened)
    }

    private fun drawn(name: String, dark: Boolean, largest: Boolean, about: Boolean) {
        compose.runOnUiThread { compose.activity.actionBar?.hide() }
        val client = FakeEngineClient().also { it.environmentRuns = "0.125.0" }
        compose.setContent {
            Themed(dark, if (largest) 2f else 1f) {
                CompositionLocalProvider(LocalStill provides true) { MossTheme(dark) { SettingsScreen(SettingsModel(client, "0.124.0"), "MOSS", onUnpaired = {}, onBack = {}) } }
            }
        }
        compose.waitForIdle()
        if (about) compose.onNodeWithContentDescription("About MOSS").performClick()
        compose.waitForIdle()
        captureScreenRoboImage("build/outputs/roborazzi/$name-android-${if (largest) "largest-" else ""}${if (dark) "dark" else "light"}.png")
    }
    @Test fun newerLight() = drawn("newer", dark = false, largest = false, about = false)
    @Test fun newerDark() = drawn("newer", dark = true, largest = false, about = false)
    @Test fun newerLargest() = drawn("newer", dark = false, largest = true, about = false)
    @Test fun aboutLight() = drawn("about", dark = false, largest = false, about = true)
    @Test fun aboutDark() = drawn("about", dark = true, largest = false, about = true)
    @Test fun aboutLargest() = drawn("about", dark = false, largest = true, about = true)
}
