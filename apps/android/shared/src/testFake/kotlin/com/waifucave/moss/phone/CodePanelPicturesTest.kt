package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.captureScreenRoboImage
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.MossCodeApp
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35])
class CodePanelPicturesTest(private val dark: Boolean) {
    companion object {
        @JvmStatic @ParameterizedRobolectricTestRunner.Parameters(name = "dark={0}")
        fun cases() = listOf(arrayOf<Any>(false), arrayOf<Any>(true))
    }
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun phone() = picture("phone", false)
    @Test @Config(qualifiers = "w960dp-h720dp-xhdpi")
    fun tablet() = picture("tablet", false)
    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun largeCard() = picture("phone-card", true)
    @Test @Config(qualifiers = "w960dp-h720dp-xhdpi")
    fun largeCardTablet() = picture("tablet-card", true)

    @OptIn(ExperimentalRoborazziApi::class)
    private fun picture(name: String, card: Boolean) {
        compose.runOnUiThread { compose.activity.actionBar?.hide() }
        val launch = (if (card) FakeLaunch.of(Screen.cards, scenario = Scenario.proposal)
            else FakeLaunch.of(Screen.session, scenario = Scenario.quiet, openID = "c1")).still()
        val fake = launch.client()
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) {
                Themed(dark, if (card) 2f else 1f) { MossCodeApp(fake, launch.launch, dark) }
            }
        }
        compose.waitForIdle()
        if (card) {
            val deny = hasContentDescription("Deny") and hasClickAction() and isEnabled()
            compose.waitUntil(10_000) { compose.onAllNodes(deny).fetchSemanticsNodes().isNotEmpty() }
            compose.onNode(deny).assertIsDisplayed()
            compose.onNodeWithContentDescription("Approve").assertHasClickAction().assertIsDisplayed()
        } else {
            compose.onNodeWithContentDescription("Session actions").performClick()
            compose.onNodeWithText("Session tools").performClick()
            compose.onNodeWithTag("tool-Context").performScrollTo().performClick()
            compose.onNodeWithText("Summarise now").assertHasClickAction()
        }
        compose.waitForIdle()
        captureScreenRoboImage("build/outputs/roborazzi/code-tools-$name-${if (dark) "dark" else "light"}.png")
    }
}
