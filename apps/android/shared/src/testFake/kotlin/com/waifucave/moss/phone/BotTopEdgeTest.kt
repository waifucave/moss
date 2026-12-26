package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performSemanticsAction
import com.waifucave.moss.phone.client.FakeLaunch
import com.github.takahirom.roborazzi.captureScreenRoboImage
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.BOT_TOP_HEIGHT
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
 * A bot's conversation reads right up to its top and its composer: nothing of ours is drawn below the top or above the composer
 * (the list fades its own pixels only where they pass under them, Android's fading edge). Ordinary rows, light and dark: at rest
 * from the top, the first message starts right below the top and a user's bubble there is its own colour; at rest at the end,
 * the last message ends right above the composer, never under it, and reads at full contrast. The values are printed.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class BotTopEdgeTest(private val dark: Boolean) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "dark={0}")
        fun cases(): List<Array<Any>> = listOf(arrayOf<Any>(false), arrayOf<Any>(true))
    }

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private fun open(top: Boolean) {
        val l = FakeLaunch.of(Screen.conversation, scrollTop = top).still()
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) {
                val client = remember { l.client() }
                MossApp(client, l.launch, dark)
            }
        }
        compose.waitUntil(20_000) { compose.onAllNodes(hasTestTag("conversation-list")).fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        compose.mainClock.advanceTimeBy(1_000)
        compose.waitForIdle()
    }

    private val density get() = compose.activity.resources.displayMetrics.density

    /** The list's rows as drawn, in px, top to bottom. */
    private fun rows(): List<Rect> = compose.onNodeWithTag("conversation-list").fetchSemanticsNode().children.map { it.boundsInRoot }.sortedBy { it.top }

    @Test fun atRestTheFirstMessageStartsRightBelowTheTopAndABubbleThereIsItsOwnColour() {
        open(top = true)
        val edge = compose.onNodeWithTag("bot-top").fetchSemanticsNode().boundsInRoot.top + BOT_TOP_HEIGHT.value * density
        val first = rows().first { it.bottom > edge }
        val gap = (first.top - edge) / density
        println("EDGES first-below-top ${if (dark) "dark" else "light"}: top ends ${edge / density} dp, first row starts ${first.top / density} dp, gap $gap dp")
        assertTrue("the first row starts below the top (gap $gap dp)", gap >= -0.5f)
        assertTrue("nothing is kept clear below the top: the first row starts right below it (gap $gap dp)", gap <= 16f)
        // The first user bubble below the top is the bot’s colour (black in light, white in dark) in its first rows.
        val bubble = compose.onAllNodes(hasContentDescription("You:", substring = true) and hasAnyAncestor(hasTestTag("conversation-list")))
            .fetchSemanticsNodes().map { it.boundsInRoot }.filter { it.top >= edge - 1 }.minByOrNull { it.top } ?: return
        val px = compose.onRoot().captureToImage().toPixelMap()
        // Alpha has a pinned coral face in both themes.
        val fill = com.waifucave.moss.phone.ui.CardPalette.bubble("coral", dark).luminance()
        var near = 0; var n = 0
        var x = (bubble.left + 8 * density).toInt()
        while (x < (bubble.right - 8 * density).toInt()) {
            var y = (bubble.top + 2 * density).toInt()
            while (y < (bubble.top + 8 * density).toInt()) { if (abs(px[x, y].luminance() - fill) < 0.12f) near++; n++; y += 1 }
            x += 3
        }
        val share = if (n > 0) near.toFloat() / n else 0f
        println("EDGES bubble-below-top ${if (dark) "dark" else "light"}: bubble ${bubble.top / density} dp, share at its colour ${"%.2f".format(share)} ($n samples)")
        assertTrue("the bubble right below the top is its own colour (share $share)", share >= 0.6f)
    }

    /** A conversation a little longer than the screen rests with its first line, the day, where the name ends: that line is gone there, not cut in half. */
    @OptIn(com.github.takahirom.roborazzi.ExperimentalRoborazziApi::class)
    @Test fun aDaysLineIsGoneBeforeItComesUnderTheName() {
        open(top = true)
        val foot = compose.onNodeWithTag("bot-top").fetchSemanticsNode().boundsInRoot.top + BOT_TOP_HEIGHT.value * density
        val line = compose.onAllNodes(SemanticsMatcher.keyIsDefined(SemanticsProperties.Heading) and hasAnyAncestor(hasTestTag("conversation-list")))
            .fetchSemanticsNodes().map { it.boundsInRoot }.filter { it.top >= foot }.minBy { it.top }
        fun farthest(up: Float): Float {
            val px = compose.onRoot().captureToImage().toPixelMap()
            fun luma(c: androidx.compose.ui.graphics.Color) = 0.2126f * c.red + 0.7152f * c.green + 0.0722f * c.blue
            val page = luma(px[2, line.center.y.toInt()])
            var far = 0f
            // From the name's foot down: the pill itself stands above it.
            for (y in maxOf(line.top - up, foot).toInt() + 1 until (line.bottom - up).toInt()) for (x in (line.center.x - 40 * density).toInt() until (line.center.x + 40 * density).toInt()) far = maxOf(far, abs(luma(px[x, y]) - page))
            return far
        }
        val whole = farthest(0f)
        val up = line.top - foot
        compose.onNodeWithTag("conversation-list").performSemanticsAction(androidx.compose.ui.semantics.SemanticsActions.ScrollBy) { it(0f, up) }
        compose.waitForIdle()
        val under = farthest(up)
        captureScreenRoboImage("build/outputs/roborazzi/day-line-at-the-name-${if (dark) "dark" else "light"}.png")
        println("EDGES day-line ${if (dark) "dark" else "light"}: starts ${line.top / density} dp, name ends ${foot / density} dp; farthest from the page ${"%.3f".format(whole)} below the name, ${"%.3f".format(under)} at its foot")
        assertTrue("below the name the line is there ($whole)", whole >= 0.2f)
        assertTrue("at the name's foot it is gone ($under)", under < 0.04f)
    }

    /** A message sent from another of the person's devices says nothing of which one (Alpha's "Great. Anything waiting on me?" came from the laptop). */
    @Test fun aMessageSaysNotWhichDeviceItCameFrom() {
        open(top = true)
        compose.waitUntil(10_000) { compose.onAllNodes(hasContentDescription("You: Great. Anything waiting on me?", substring = true)).fetchSemanticsNodes().isNotEmpty() }
        assertTrue("no message shows a \"from\" line", compose.onAllNodes(hasText("from ", substring = true)).fetchSemanticsNodes().isEmpty())
    }

    @Test fun atRestAtTheEndTheLastMessageEndsRightAboveTheComposerAndReadsFully() {
        open(top = false)
        val composer = compose.onNodeWithTag("composer-area").fetchSemanticsNode().boundsInRoot
        // Measure the last message's row, not the last text inside its bubble's own padding.
        val last = compose.onAllNodes(androidx.compose.ui.test.SemanticsMatcher("transcript row") {
            it.config.getOrNull(androidx.compose.ui.semantics.SemanticsProperties.TestTag)?.startsWith("transcript-") == true
        }, useUnmergedTree = true).fetchSemanticsNodes().maxBy { it.boundsInRoot.bottom }.boundsInRoot
        val gap = (composer.top - last.bottom) / density
        println("EDGES last-above-composer ${if (dark) "dark" else "light"}: composer starts ${composer.top / density} dp, last row ends ${last.bottom / density} dp, gap $gap dp")
        assertTrue("the last message is never under the composer (gap $gap dp)", gap >= -0.5f)
        assertTrue("the last message ends 16 dp above the composer (gap $gap dp)", abs(gap - 16f) < 1f)
        // The last message's last text: its lowest text node that is not a button's label (a card's muted Deny is not its text).
        val button = SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Button)
        val text = compose.onAllNodes(
            SemanticsMatcher.keyIsDefined(SemanticsProperties.Text) and hasAnyAncestor(hasTestTag("conversation-list")) and !button and !hasAnyAncestor(button),
            useUnmergedTree = true,
        ).fetchSemanticsNodes().map { it.boundsInRoot }.filter { last.contains(it.center) && it.bottom <= composer.top }.maxBy { it.bottom }
        val px = compose.onRoot().captureToImage().toPixelMap()
        // Read as the iPhone row does: the encoded (sRGB) luma, so a thin caption's smoothed edges count the same on both phones.
        fun luma(c: androidx.compose.ui.graphics.Color) = 0.2126f * c.red + 0.7152f * c.green + 0.0722f * c.blue
        val page = luma(px[px.width - 3, last.center.y.toInt()])
        var far = 0f
        var y = text.top.toInt()
        while (y < text.bottom.toInt()) {
            var x = text.left.toInt()
            while (x < text.right.toInt()) { far = maxOf(far, abs(luma(px[x, y]) - page)); x += 1 }
            y += 1
        }
        // Full contrast: at least 60% of what the theme's quietest text colour (secondary, 0xFF5C5C5C / 0xFFADADAD) gives on this
        // page; a small caption's smoothed glyphs reach about 75%, and the old fade left about 1%.
        val need = 0.6f * abs((if (dark) 0xAD else 0x5C) / 255f - page)
        println("EDGES last-contrast ${if (dark) "dark" else "light"}: last text ${text.top / density}-${text.bottom / density} dp, page ${"%.3f".format(page)}, farthest from the page ${"%.3f".format(far)}, needed ${"%.3f".format(need)}")
        assertTrue("the last message's last text reads at full contrast ($far, needed $need)", far >= need)
    }
}
