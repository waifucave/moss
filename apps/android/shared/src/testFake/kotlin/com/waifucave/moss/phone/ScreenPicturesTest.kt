package com.waifucave.moss.phone

import android.view.ViewGroup
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.performClick
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.captureScreenRoboImage
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.client.FakeScreenSamples
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.MossApp
import com.waifucave.moss.phone.ui.MossCodeApp
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.util.Locale
import java.util.TimeZone

/** What the computer has, or why its screen can't be had; the last three are what the page's own buttons open. */
private val KINDS = listOf("two", "one", "hd", "refused", "none", "displays", "sound", "more")

/** A computer's screen in both apps, light and dark, drawn as the other pictures are (`PicturesTest`): `remote-screen-<app>-<kind>-<way>-<look>.png`. */
abstract class ScreenPictures(private val code: Boolean, private val kind: String, private val dark: Boolean, private val way: String, /** The camera's edge, in dp. */ private val left: Int = 0, private val right: Int = 0) {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Before fun fixedClockFace() {
        TimeZone.setDefault(TimeZone.getTimeZone("UTC"))
        Locale.setDefault(Locale.US)
    }

    @OptIn(ExperimentalRoborazziApi::class)
    @Test fun picture() {
        compose.runOnUiThread { compose.activity.actionBar?.hide() }
        val launch = FakeLaunch.of(Screen.screenWatch, scenario = Scenario.screenShare).still()
        val client = launch.client()
        client.screens.apply {
            when (kind) {
                "one" -> displays = displays.take(1)
                "hd" -> { displays = listOf(displays[1].copy(id = 1, x = 0.0, main = true)); script = FakeScreenSamples.pieces(1920, 1080) }
                "refused" -> refusal = "Screen viewing isn't allowed on this Mac yet: allow Screen Recording for MOSS Screen in MOSS's Settings."
                "none" -> displays = emptyList()
            }
        }
        compose.setContent { Themed(dark, 1f) { if (code) MossCodeApp(client, launch.launch, dark) else MossApp(client, launch.launch, dark) } }
        val shown = if (kind == "refused" || kind == "none") null else "Keyboard"
        compose.waitUntil(15_000) {
            compose.waitForIdle()
            (if (shown != null) compose.onAllNodesWithContentDescription(shown) else compose.onAllNodesWithTag("screen-again")).fetchSemanticsNodes().isNotEmpty()
        }
        if (left + right > 0) {
            // No phone's shape is there: its camera's edge is told to the app's own view.
            compose.runOnUiThread {
                val d = compose.activity.resources.displayMetrics.density
                val page = compose.activity.findViewById<ViewGroup>(android.R.id.content).getChildAt(0)
                ViewCompat.dispatchApplyWindowInsets(page, WindowInsetsCompat.Builder().setInsets(WindowInsetsCompat.Type.displayCutout(), Insets.of((left * d).toInt(), 0, (right * d).toInt(), 0)).build())
            }
            compose.waitForIdle()
        }
        when (kind) {
            "displays" -> compose.onNodeWithContentDescription(if (way == "upright") "Display" else "More").performClick()
            "sound" -> compose.onNodeWithContentDescription("Sound").performClick()
            "more" -> compose.onNodeWithContentDescription("More").performClick()
        }
        compose.mainClock.advanceTimeBy(1_000)
        compose.waitForIdle()
        captureScreenRoboImage("build/outputs/roborazzi/remote-screen-${if (code) "code" else "moss"}-$kind-$way-${if (dark) "dark" else "light"}.png")
    }
}

private fun all(kinds: List<String> = KINDS): List<Array<Any>> =
    listOf(false, true).flatMap { code -> kinds.flatMap { k -> listOf(arrayOf<Any>(code, k, false), arrayOf<Any>(code, k, true)) } }

@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class ScreenPicturesUprightTest(code: Boolean, kind: String, dark: Boolean) : ScreenPictures(code, kind, dark, "upright") {
    companion object { @JvmStatic @ParameterizedRobolectricTestRunner.Parameters(name = "{index}") fun pictures() = all() }
}

/** The camera at the page's left. */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w915dp-h412dp-land-xxhdpi")
class ScreenPicturesSideTest(code: Boolean, kind: String, dark: Boolean) : ScreenPictures(code, kind, dark, "side", left = 34) {
    companion object { @JvmStatic @ParameterizedRobolectricTestRunner.Parameters(name = "{index}") fun pictures() = all(KINDS - "displays" - "sound") }
}

/** The phone turned the other way: the camera at the page's right, where the buttons are. */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w915dp-h412dp-land-xxhdpi")
class ScreenPicturesOtherSideTest(code: Boolean, kind: String, dark: Boolean) : ScreenPictures(code, kind, dark, "otherside", right = 34) {
    companion object { @JvmStatic @ParameterizedRobolectricTestRunner.Parameters(name = "{index}") fun pictures() = all(listOf("two", "hd")) }
}
