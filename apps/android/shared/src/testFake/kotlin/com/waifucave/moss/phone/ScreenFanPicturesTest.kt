package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.click
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performTouchInput
import com.github.takahirom.roborazzi.captureRoboImage
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.ScreenFlow
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** A tap on the menu's small handle, where the page draws it: the edge itself takes none. */
internal fun ComposeTestRule.tapFanHandle() {
    val page = onRoot().fetchSemanticsNode().size
    onNodeWithTag("screen-fan-edge").performTouchInput { click(Offset(6 * density, height * (if (page.height > page.width) 0.66f else 0.5f))) }
}

/** Keep the pointer down across the capture so the end choices are shown exactly as touched. */
abstract class ScreenFanPictures(private val device: String) {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    private fun pictures(dark: Boolean, largest: Boolean = false) {
        rule.runOnUiThread { rule.activity.actionBar?.hide() }
        val client = FakeEngineClient(FakeEngineClient.Scenario.screenShare)
        rule.setContent { Themed(dark, if (largest) 2f else 1f) { MossTheme(dark) { ScreenFlow(client, "Studio") {} } } }
        rule.waitUntil(15_000) { rule.waitForIdle(); rule.onAllNodesWithTag("screen-fan-edge").fetchSemanticsNodes().isNotEmpty() }
        val edge = rule.onNodeWithTag("screen-fan-edge")
        fun shot(which: String) {
            rule.mainClock.advanceTimeBy(600)
            rule.waitForIdle()
            rule.onRoot().captureRoboImage("build/outputs/roborazzi/screen-fan-$device-${if (dark) "dark" else "light"}-$which.png")
        }
        if (largest) {
            rule.tapFanHandle()
            rule.onNodeWithTag("screen-fan-keyboard").assertExists()
            rule.onNodeWithTag("screen-fan-copy").assertExists()
            shot("largest")
        } else {
            edge.performTouchInput { down(center); moveTo(center + Offset(82f, 0f) * density) }
            for ((action, y) in listOf("search" to -136f, "screenshot" to 136f)) {
                edge.performTouchInput { moveTo(center + Offset(20f, y) * density) }
                rule.onNodeWithTag("screen-fan-$action").assertIsSelected()
                shot(action)
            }
            edge.performTouchInput { moveTo(center); up() }
            rule.onNodeWithTag("screen-fan-copy").assertExists()
            shot("open")
        }
    }

    @Test fun light() = pictures(false)
    @Test fun dark() = pictures(true)
    @Test fun largestLetters() = pictures(false, true)
}

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class ScreenFanPhoneTest : ScreenFanPictures("phone")

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w915dp-h412dp-land-xxhdpi")
class ScreenFanSideTest : ScreenFanPictures("side")

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w840dp-h1194dp-xhdpi")
class ScreenFanTabletTest : ScreenFanPictures("tablet")
