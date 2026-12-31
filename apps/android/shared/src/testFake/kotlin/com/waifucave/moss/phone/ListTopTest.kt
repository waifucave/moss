package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.unit.Density
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.MossApp
import com.waifucave.moss.phone.ui.MossCodeApp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Both first screens: the top row (Settings, the bell, search and plus) stays fixed at the top while the list scrolls under it,
 * and the list starts below it. At twice the text size, so the list is taller than the screen.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class ListTopTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private fun check(code: Boolean, list: String, row: String) {
        val inList = hasContentDescription(row, substring = true) and hasAnyAncestor(hasTestTag(list))
        val l = FakeLaunch.of(Screen.search).still()
        compose.setContent {
            CompositionLocalProvider(
                LocalActivityResultRegistryOwner provides compose.activity,
                LocalDensity provides Density(LocalDensity.current.density, 2f),
            ) {
                val client = remember { l.client() }
                if (code) MossCodeApp(client, l.launch, false) else MossApp(client, l.launch, false)
            }
        }
        compose.waitUntil(20_000) { compose.onAllNodes(inList).fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        val top0 = compose.onNodeWithTag("list-top").fetchSemanticsNode().boundsInRoot
        val row0 = compose.onNode(inList).fetchSemanticsNode().boundsInRoot
        compose.onNodeWithTag(list).performTouchInput { swipeUp(startY = bottom * 0.85f, endY = bottom * 0.45f, durationMillis = 600) }
        compose.waitForIdle()
        val top1 = compose.onNodeWithTag("list-top").fetchSemanticsNode().boundsInRoot
        val rows = compose.onAllNodes(inList).fetchSemanticsNodes()
        val row1 = rows.firstOrNull()?.boundsInRoot
        println("LISTTOP ${if (code) "code" else "moss"} top $top0 -> $top1, row $row0 -> $row1")
        assertTrue("the list scrolled: the row moved up ($row0 -> $row1)", row1 == null || row1.top < row0.top - 100f)
        assertEquals("the top did not move", top0.top, top1.top, 1f)
        assertEquals("the top kept its size", top0.bottom, top1.bottom, 1f)
        compose.onNodeWithTag(list).performTouchInput { swipeDown(startY = bottom * 0.2f, endY = bottom * 0.95f, durationMillis = 200) }
        compose.onNodeWithTag(list).performTouchInput { swipeDown(startY = bottom * 0.2f, endY = bottom * 0.95f, durationMillis = 200) }
        compose.waitForIdle()
        val back = compose.onNode(inList).fetchSemanticsNode().boundsInRoot
        assertTrue("scrolled back, the row is below the top ($back, top $top1)", back.top >= top1.bottom - 1f)
    }

    @Test fun mossKeepsItsTopInPlaceWhileTheListScrolls() = check(false, "bots-list", "Pip")

    @Test fun mossCodeKeepsItsTopInPlaceWhileTheListScrolls() = check(true, "sessions-list", "Fix the flaky pairing test")

    /** The circle at the list's foot stands in the list's own column, not at the panel's edge. */
    @Test fun mossCodesAccountStandsInTheListsColumn() {
        val l = FakeLaunch.of(Screen.search).still()
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) { MossCodeApp(remember { l.client() }, l.launch, false) }
        }
        val circle = hasContentDescription("Settings") and hasAnyAncestor(hasTestTag("list-account"))
        compose.waitUntil(20_000) { compose.onAllNodes(circle).fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        val density = compose.activity.resources.displayMetrics.density
        val panel = compose.onNodeWithTag("list-top").fetchSemanticsNode().boundsInRoot
        val left = compose.onNodeWithTag("list-account").fetchSemanticsNode().boundsInRoot.left
        assertEquals("20 dp in from the panel's edge, as its rows", 20 * density, left - panel.left, 1f)
        assertTrue("the circle is not further out", compose.onNode(circle, useUnmergedTree = true).fetchSemanticsNode().boundsInRoot.left >= left - 1f)
    }
}
