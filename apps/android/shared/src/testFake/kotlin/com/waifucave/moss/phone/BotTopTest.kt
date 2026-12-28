package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.test.assertContentDescriptionEquals
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onChildren
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.height
import androidx.compose.ui.unit.width
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.MossApp
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The top of a bot's conversation: the bot's live face large and centred, its name on a capsule under it, Back at the
 * left, the conversation passing under it.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class BotTopTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private fun open() {
        val l = FakeLaunch.of(Screen.conversation, scrollTop = true).still()
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) {
                val client = remember { l.client() }
                MossApp(client, l.launch, false)
            }
        }
        // The first message is drawn (before and after the change alike): then the top is read.
        compose.waitUntil(20_000) { compose.onAllNodes(hasContentDescription("You: Can you ship the docs fix tonight?")).fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
    }

    @Test fun theBotHeaderHasStandardActionTargetsAndACentredFace() {
        open()
        val header = compose.onNodeWithTag("bot-top").getBoundsInRoot()
        val face = compose.onNodeWithTag("bot-top-face", useUnmergedTree = true).getBoundsInRoot()
        assertTrue("centred face", kotlin.math.abs((face.left + face.right - header.left - header.right).value) < 2f)
        assertTrue(compose.onAllNodes(hasContentDescription("Search bots")).fetchSemanticsNodes().isEmpty())
        for (label in listOf("Open the side panel", "Voice conversation")) {
            val control = compose.onNode(hasContentDescription(label) and hasAnyAncestor(hasTestTag("bot-top"))).getBoundsInRoot()
            assertTrue("$label has a standard touch target: $control", control.width >= 48.dp && control.height >= 48.dp)
        }
    }

    @Test fun theTopShowsTheFaceAndTheName() {
        open()
        val title = compose.onNodeWithTag("bot-top-title")
        title.assertContentDescriptionEquals("Alpha")
        val face = compose.onNodeWithTag("bot-top-face", useUnmergedTree = true)
        val f = face.getBoundsInRoot()
        val t = title.getBoundsInRoot()
        assertTrue("the face is large: ${f.width} by ${f.height}", f.width >= 60.dp && f.height >= 60.dp)
        assertTrue("the face is above the name's capsule: face $f, title $t", f.top <= t.top && f.bottom < t.bottom)
        assertTrue("the title holds the face and the capsule: ${t.height}", t.height >= 76.dp)
    }

    @Test fun theDoubleChevronOpensTheFaceRailOverTheConversation() {
        open()
        compose.onNode(hasContentDescription("Open the side panel") and hasAnyAncestor(hasTestTag("bot-top"))).performClick()
        compose.waitUntil(10_000) {
            compose.onAllNodesWithTag("bot-top").fetchSemanticsNodes().isNotEmpty() &&
                compose.onNodeWithTag("bot-rail").fetchSemanticsNode().boundsInRoot.width > 0f
        }
    }

    @Test fun selectingAFaceReplacesTheOpenConversation() {
        open()
        compose.onNode(hasContentDescription("Open the side panel") and hasAnyAncestor(hasTestTag("bot-top"))).performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("rail-juniper", useUnmergedTree = true).performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("bot-top-title").assertContentDescriptionEquals("Juniper")
    }

    @Test fun atRestTheFirstMessageStartsBelowTheTop() {
        open()
        val title = compose.onNodeWithTag("bot-top-title").getBoundsInRoot()
        val first = compose.onNodeWithTag("conversation-list").onChildren().onFirst().getBoundsInRoot()
        assertTrue("the first row starts below the name: row top ${first.top}, name bottom ${title.bottom}", first.top >= title.bottom)
    }
}
