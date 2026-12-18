package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.captureScreenRoboImage
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.Foreground
import com.waifucave.moss.phone.ui.MossApp
import com.waifucave.moss.phone.ui.MossCodeApp
import com.waifucave.moss.phone.vm.RECONNECTING_TEXT
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.util.Locale
import java.util.TimeZone

/**
 * The "Reconnecting…" line over a long conversation read from its top (the newest message far below), in light and dark, in
 * both apps: written to `build/outputs/roborazzi/keepalive-<app>-reconnecting-<light|dark>.png` with the other pictures.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class KeepAlivePicturesTest(private val code: Boolean, private val dark: Boolean) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "code={0} dark={1}")
        fun cases(): List<Array<Any>> = listOf(false, true).flatMap { c -> listOf(arrayOf<Any>(c, false), arrayOf<Any>(c, true)) }
    }

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Before fun fixedClockFace() {
        TimeZone.setDefault(TimeZone.getTimeZone("UTC"))
        Locale.setDefault(Locale.US)
    }

    private val aMessageOfYours = SemanticsMatcher("a message of the person's") { n ->
        n.config.getOrNull(SemanticsProperties.ContentDescription)?.any { it.startsWith("You: ") } == true
    }
    private fun shows(m: SemanticsMatcher) = compose.onAllNodes(m, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()

    @OptIn(ExperimentalRoborazziApi::class)
    @Test fun reconnectingOverALongConversationReadFromItsTop() {
        compose.runOnUiThread { compose.activity.actionBar?.hide() }
        val launch = if (code) FakeLaunch.of(Screen.session, openID = "c1", scrollTop = true).still() else FakeLaunch.of(Screen.conversation, scrollTop = true).still()
        val fake = launch.client()
        val front = Foreground()
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) {
                Themed(dark, 1f) {
                    val client = remember { fake }
                    if (code) MossCodeApp(client, launch.launch, dark, foreground = front) else MossApp(client, launch.launch, dark, foreground = front)
                }
            }
        }
        compose.waitUntil(20_000) { shows(aMessageOfYours) }
        compose.runOnIdle { front.inFront = false }
        fake.holdsDial = true
        fake.dropLink()
        compose.waitForIdle()
        compose.runOnIdle { front.inFront = true }
        compose.waitUntil(5_000) { shows(hasText(RECONNECTING_TEXT, substring = true)) }
        compose.waitForIdle()
        captureScreenRoboImage("build/outputs/roborazzi/keepalive-${if (code) "code" else "moss"}-reconnecting-${if (dark) "dark" else "light"}.png")
    }
}
