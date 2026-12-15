package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.MossApp
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import kotlin.math.abs

/**
 * What passes under a bot's top or behind the composer never shows as a block or an edge. A user's bubble (black in light, white in
 * dark) is put at several places by scrolling the conversation (the reply-interface conversation, opened with message [at] at the top of the list, then
 * moved by [by] dp), and the pixels behind the face and the name (right of the capsule, down to the top's lower edge), or just above the
 * composer's top edge, are read: each must be the page colour. The values are printed.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class BotTopEdgeTest(private val where: String, private val at: String, private val by: Int, private val dark: Boolean) {
    companion object {
        /** The bubble's bottom edge, at the top: 112, 90 (in the band's last dp), 72 (half under the name), 32 (behind the face); at the bottom: just above, half under, and behind the composer. */
        private val POSITIONS = listOf(
            Triple("top-bubble-bottom-112", "v2", 0), Triple("top-bubble-bottom-90", "v2", 22), Triple("top-bubble-bottom-72", "v2", 40), Triple("top-bubble-bottom-32", "v2", 80),
            Triple("bottom-bubble-above-fade", "v5", -665), Triple("bottom-bubble-half-under", "v5", -724), Triple("bottom-bubble-behind", "v5", -760))
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0} {2}")
        fun cases(): List<Array<Any>> = POSITIONS.flatMap { (n, m, b) -> listOf(arrayOf<Any>(n, m, b, false), arrayOf<Any>(n, m, b, true)) }
    }

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun nothingShowsBehindTheTopOrTheComposerAsABlockOrAnEdge() {
        val l = FakeLaunch.of(Screen.conversation, scenario = Scenario.visualReply, scrollTo = at, scrollBy = by).still()
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) {
                val client = remember { l.client() }
                MossApp(client, l.launch, dark)
            }
        }
        compose.waitForIdle()
        compose.mainClock.advanceTimeBy(1_000)
        compose.waitForIdle()
        val px = compose.onRoot().captureToImage().toPixelMap()
        val d = 3f // 480 dpi
        val page = if (dark) 0f else 1f
        val top = where.startsWith("top")
        // The rows (in dp) the band covers, and the columns: right of the capsule at the top, the middle of the width at the composer's edge.
        val (y0, y1) = if (top) 40f to 92f else {
            val c = compose.onNodeWithTag("conversation-composer").getBoundsInRoot().top.value
            (c - 5f) to (c - 1.5f)
        }
        val (x0, x1) = if (top) 0.66f to 0.95f else 0.30f to 0.90f
        var worst = 0f; var sum = 0.0; var n = 0
        var x = (px.width * x0).toInt()
        while (x < (px.width * x1).toInt()) {
            var y = (y0 * d).toInt()
            while (y < (y1 * d).toInt()) {
                val diff = abs(px[x, y].luminance() - page)
                if (diff > worst) worst = diff
                sum += diff; n++
                y += 1
            }
            x += 4
        }
        println("BOTTOP-EDGE $where ${if (dark) "dark" else "light"}: rows ${y0.toInt()} to ${y1.toInt()} dp, mean distance from the page ${"%.3f".format(sum / n)}, worst ${"%.3f".format(worst)} ($n samples)")
        assertTrue("$where: the band is the page colour (worst distance $worst)", worst <= 0.06f)
    }
}
