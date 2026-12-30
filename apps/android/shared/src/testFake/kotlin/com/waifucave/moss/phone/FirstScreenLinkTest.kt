package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.captureScreenRoboImage
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.demo.DemoDoor
import com.waifucave.moss.phone.demo.LocalDemoDoor
import com.waifucave.moss.phone.ui.MossApp
import com.waifucave.moss.phone.ui.MossCodeApp
import com.waifucave.moss.phone.ui.PhoneWords
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** "Try a demo" at the foot of the first screen: under everything on it, wide enough for a finger, on a large and on the smallest phone, at every size of letters. */
@OptIn(ExperimentalRoborazziApi::class)
abstract class FirstScreenLink(private val code: Boolean, private val dark: Boolean, private val largest: Boolean, private val japanese: Boolean, private val phone: String) {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    @After fun ownWords() = PhoneWords.choose("system")

    @Test fun itStandsAtTheFoot() {
        compose.runOnUiThread { compose.activity.actionBar?.hide() }
        val launch = FakeLaunch.of(scenario = Scenario.unpaired).still()
        val client = launch.client()
        val door = DemoDoor()
        compose.setContent {
            Themed(dark, if (largest) 2f else 1f) {
                CompositionLocalProvider(LocalDemoDoor provides door) {
                    if (code) MossCodeApp(client, launch.launch, dark) else MossApp(client, launch.launch, dark)
                }
            }
        }
        if (japanese) compose.runOnIdle { PhoneWords.choose("ja") }
        compose.waitForIdle()
        val name = "first-${if (code) "code" else "moss"}-android-$phone-${if (largest) "largest-" else ""}${if (japanese) "ja-" else ""}${if (dark) "dark" else "light"}"
        captureScreenRoboImage("build/outputs/roborazzi/$name.png")
        val start = compose.onNodeWithText(if (japanese) "始める" else "Get started")
        start.assertExists()
        val link = compose.onNodeWithTag("try-demo")
        link.performScrollTo()
        compose.waitForIdle()
        link.assertIsDisplayed()
        val at = link.getUnclippedBoundsInRoot()
        assertTrue("it covers nothing", at.top >= start.getUnclippedBoundsInRoot().bottom)
        assertTrue("a finger finds it", at.bottom - at.top >= 48.dp)
        assertTrue("it stands at the bottom", compose.onRoot().getUnclippedBoundsInRoot().bottom - at.bottom <= 24.dp)
        if (largest) captureScreenRoboImage("build/outputs/roborazzi/$name-foot.png")
        link.performClick()
        compose.runOnIdle { assertTrue(door.open) }
    }
}

private fun every() = listOf(false, true).flatMap { code -> listOf(false, true).flatMap { dark -> listOf(false, true).map { largest -> arrayOf<Any>(code, dark, largest, false) } } } +
    listOf(false, true).map { code -> arrayOf<Any>(code, false, false, true) }

@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class FirstScreenLinkTest(code: Boolean, dark: Boolean, largest: Boolean, japanese: Boolean) : FirstScreenLink(code, dark, largest, japanese, "phone") {
    companion object { @JvmStatic @ParameterizedRobolectricTestRunner.Parameters(name = "{index}") fun all() = every() }
}

/** The smallest phones: 320 by 533 points. */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w320dp-h533dp-xhdpi")
class FirstScreenLinkSmallTest(code: Boolean, dark: Boolean, largest: Boolean, japanese: Boolean) : FirstScreenLink(code, dark, largest, japanese, "small") {
    companion object { @JvmStatic @ParameterizedRobolectricTestRunner.Parameters(name = "{index}") fun all() = every() }
}
