package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.MossCodeApp
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The top of a coding session's conversation at the largest text: its title and its subtitle stay inside the top, above the list. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class SessionTopTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun theTitleAndTheSubtitleStayInTheTopAtTheLargestText() {
        val l = FakeLaunch.of(Screen.session).still()
        compose.setContent {
            CompositionLocalProvider(
                LocalActivityResultRegistryOwner provides compose.activity,
                LocalDensity provides Density(LocalDensity.current.density, 2f),
            ) {
                val client = remember { l.client() }
                MossCodeApp(client, l.launch, false)
            }
        }
        compose.waitUntil(20_000) { compose.onAllNodesWithTag("session-top").fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        val top = compose.onNodeWithTag("session-top").getBoundsInRoot()
        val title = compose.onNodeWithTag("session-title", useUnmergedTree = true).getBoundsInRoot()
        val sub = compose.onNodeWithTag("session-subtitle", useUnmergedTree = true).getBoundsInRoot()
        assertTrue("the title ends above the subtitle: title $title, subtitle $sub", title.bottom <= sub.top + 1.dp)
        assertTrue("the subtitle ends inside the top: subtitle $sub, top $top", sub.bottom <= top.bottom + 1.dp)
        // A text squeezed into less room than its lines need overflows its box and is drawn over what is next to it.
        for (tag in listOf("session-title", "session-subtitle")) {
            val node = compose.onNodeWithTag(tag, useUnmergedTree = true).fetchSemanticsNode()
            val results = mutableListOf<TextLayoutResult>()
            node.config[SemanticsActions.GetTextLayoutResult].action?.invoke(results)
            val r = results.firstOrNull()
            // The box it was given is as tall as its lines (a title cut to one line with an ellipsis is a line, not an overflow).
            assertTrue("$tag has its own room: box ${node.size.height}px, lines ${r?.multiParagraph?.height}px", r != null && node.size.height >= r.multiParagraph.height - 1)
        }
    }
}
