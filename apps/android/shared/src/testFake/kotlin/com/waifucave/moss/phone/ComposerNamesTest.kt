package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.NameFade
import com.waifucave.moss.phone.ui.MossApp
import com.waifucave.moss.phone.ui.MossCodeApp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The composer's row at the largest text, where a short conversation starts, and the names that fade out. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class ComposerNamesTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private fun show(l: FakeLaunch, code: Boolean = false, fontScale: Float = 1f) {
        val launch = l.still()
        compose.setContent {
            CompositionLocalProvider(
                LocalActivityResultRegistryOwner provides compose.activity,
                LocalDensity provides Density(LocalDensity.current.density, fontScale),
            ) {
                val client = remember { launch.client() }
                if (code) MossCodeApp(client, launch.launch, false) else MossApp(client, launch.launch, false)
            }
        }
    }

    private fun layoutOf(node: SemanticsNode): TextLayoutResult? {
        val results = mutableListOf<TextLayoutResult>()
        node.config.getOrNull(SemanticsActions.GetTextLayoutResult)?.action?.invoke(results)
        return results.firstOrNull()
    }
    private fun textOf(node: SemanticsNode): String = node.config.getOrNull(SemanticsProperties.Text)?.joinToString("") { it.text } ?: ""

    // MARK: The composer row at font scale 2.0

    @Test fun everythingInTheComposerRowLiesInsideItAtFontScale2AndTheHintIsNotCut() {
        // A bot with a long name: its hint ("Message <name>") is the longest the composer has to show.
        show(FakeLaunch.of(Screen.conversation, scenario = Scenario.longNames, openID = "longbot"), fontScale = 2f)
        compose.waitUntil(20_000) { compose.onAllNodesWithTag("composer-hint", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        val row = compose.onNodeWithTag("composer-row").getBoundsInRoot()
        val parts = listOf("composer-plus", "composer-hint", "composer-trailing").associateWith { compose.onNodeWithTag(it, useUnmergedTree = true).getBoundsInRoot() }
        println("COMPOSER EDGES font 2.0: row $row; " + parts.entries.joinToString("; ") { "${it.key} ${it.value}" })
        for ((tag, b) in parts) {
            assertTrue("$tag starts inside the row: $b in $row", b.left >= row.left - 1.dp)
            assertTrue("$tag ends inside the row: $b in $row", b.right <= row.right + 1.dp)
            assertTrue("$tag is not above the row: $b in $row", b.top >= row.top - 1.dp)
            assertTrue("$tag is not below the row: $b in $row", b.bottom <= row.bottom + 1.dp)
        }
        val hint = compose.onNodeWithTag("composer-hint", useUnmergedTree = true).fetchSemanticsNode()
        val r = layoutOf(hint)
        println("COMPOSER HINT: lines ${r?.lineCount}, visual overflow ${r?.hasVisualOverflow}, text '${textOf(hint)}'")
        assertTrue("the hint has a layout", r != null)
        // At most two lines, shortened at its end with an ellipsis: the row stays compact, and the first word is whole ("Message").
        assertTrue("the hint takes at most 2 lines, not ${r!!.lineCount}", r.lineCount <= 2)
        val first = textOf(hint).substring(0, r.getLineEnd(0, visibleEnd = true)).trim()
        assertTrue("the first word of the hint is whole: '$first'", first.startsWith("Message"))
        assertTrue("the row stays compact: ${row.bottom - row.top}", (row.bottom - row.top) <= 100.dp)
    }

    // MARK: A short conversation stands at the foot (as on the iPhone)

    @Test fun aTwoMessageConversationStandsAtTheFootAboveTheBox() {
        show(FakeLaunch.of(Screen.conversation, scenario = Scenario.shortChat))
        compose.waitUntil(20_000) { compose.onAllNodesWithText("Can you check the docs for the same typo?").fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        val list = compose.onNodeWithTag("conversation-list").getBoundsInRoot()
        val first = compose.onNodeWithText("Can you check the docs for the same typo?").getBoundsInRoot()
        println("SHORT CHAT: list $list, first message $first")
        val row = compose.onNodeWithTag("composer-row").getBoundsInRoot()
        // Its room is over it, and its end is over the box, not under it.
        assertTrue("the first message leaves its room above it: $first in $list", first.top - list.top > 170.dp)
        assertTrue("it stands above the box: $first over $row", first.bottom < row.top)
        assertTrue("near the box: $first over $row", row.top - first.bottom < (list.bottom - list.top) / 2)
    }

    @Test fun aLongConversationStillOpensAtItsEnd() {
        // Alpha's conversation is longer than the screen: it opens at its end, so its last words are in view (not its first).
        show(FakeLaunch.of(Screen.conversation))
        val last = "I put Claude Code on the settings page."
        compose.waitUntil(20_000) { compose.onAllNodesWithText(last, substring = true).fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        compose.onNodeWithText(last, substring = true).assertIsDisplayed()
        assertTrue("the start of the conversation is scrolled out of view", compose.onAllNodesWithText("Can you ship the docs fix tonight?").fetchSemanticsNodes().isEmpty())
    }

    // MARK: Names that fade

    private fun nameNodes(): List<SemanticsNode> = compose.onAllNodesWithTag("name", useUnmergedTree = true).fetchSemanticsNodes()

    @Test fun sessionHeadingAtOrdinarySize() = heading(code = true, scale = 1f)
    @Test fun sessionHeadingAtLargestSize() = heading(code = true, scale = 2f)
    @Test fun botHeadingAtOrdinarySize() = heading(code = false, scale = 1f)
    @Test fun botHeadingAtLargestSize() = heading(code = false, scale = 2f)

    private fun heading(code: Boolean, scale: Float) {
        val name = if (code) SampleData.longNameSessions.first().title!! else SampleData.longNameBots.first().name
        val launch = FakeLaunch.of(if (code) Screen.session else Screen.conversation, scenario = Scenario.longNames,
            openID = if (code) "ln1" else "longbot", scrollTop = true)
        show(launch, code, scale)
        val top = if (code) "session-top" else "bot-top"
        val title = if (code) "session-title" else "name"
        compose.waitUntil(20_000) {
            compose.onAllNodesWithTag(title, useUnmergedTree = true).fetchSemanticsNodes().any { textOf(it) == name } &&
                compose.onAllNodesWithTag("conversation-list").fetchSemanticsNodes().any { it.children.isNotEmpty() }
        }
        compose.waitForIdle()
        val bar = compose.onNodeWithTag(top).fetchSemanticsNode().boundsInRoot
        val node = compose.onAllNodesWithTag(title, useUnmergedTree = true).fetchSemanticsNodes().first { textOf(it) == name && it.boundsInRoot.top < bar.bottom }
        val layout = requireNotNull(layoutOf(node))
        assertEquals(if (scale == 1f) 1 else 2, layout.lineCount)
        assertFalse(layout.isLineEllipsized(layout.lineCount - 1))
        assertTrue(node.size.height >= layout.multiParagraph.height - 1)
        assertTrue(node.boundsInRoot.bottom <= bar.bottom + 1)
        val first = compose.onNodeWithTag("conversation-list").fetchSemanticsNode().children.first().boundsInRoot
        assertTrue("transcript $first starts below $bar", first.top >= bar.bottom - 1)
    }

    @Test fun anArabicTitleStartsAtTheRightInAnEnglishWindow() {
        show(FakeLaunch.of(Screen.session, scenario = Scenario.longNames, openID = "ln-ar"), code = true)
        val name = SampleData.longNameSessions.first { it.id == "ln-ar" }.title!!
        compose.waitUntil(20_000) { compose.onAllNodesWithTag("session-title", useUnmergedTree = true).fetchSemanticsNodes().any { textOf(it) == name } }
        val node = compose.onAllNodesWithTag("session-title", useUnmergedTree = true).fetchSemanticsNodes().first { textOf(it) == name }
        val layout = requireNotNull(layoutOf(node))
        assertEquals(androidx.compose.ui.text.style.ResolvedTextDirection.Rtl, layout.getParagraphDirection(0))
        assertTrue(layout.hasVisualOverflow)
        val line = androidx.compose.ui.geometry.Rect(layout.getLineLeft(0), layout.getLineTop(0), layout.getLineRight(0), layout.getLineBottom(0))
        assertEquals(node.size.width.toFloat(), line.right + NameFade.offset(line, node.size.width.toFloat(), true), 1f)
        assertFalse(layout.isLineEllipsized(0))
    }

    @Test fun aLongBotNameFadesOutInsteadOfEndingInAnEllipsis() {
        show(FakeLaunch.of(Screen.search, scenario = Scenario.longNames))
        compose.waitUntil(20_000) { nameNodes().any { textOf(it).startsWith("Quarterly Receipts") } }
        compose.waitForIdle()
        checkLongNames(listOf("Quarterly Receipts And Travel Planning Helper", "Marlowe The Keeper Of Every Archive"))
    }

    @Test fun aLongSessionNameFadesOutInsteadOfEndingInAnEllipsis() {
        show(FakeLaunch.of(Screen.search, scenario = Scenario.longNames), code = true)
        compose.waitUntil(20_000) { nameNodes().any { textOf(it).startsWith("Move the whole settings page") } }
        compose.waitForIdle()
        checkLongNames(listOf("Move the whole settings page to the new form component and delete the old form folder afterwards"))
    }

    private fun checkLongNames(names: List<String>) {
        val nodes = nameNodes()
        for (name in names) {
            val node = nodes.firstOrNull { textOf(it) == name } ?: nodes.firstOrNull { textOf(it).startsWith(name.take(12)) }
            assertTrue("a row shows '$name' (names drawn: ${nodes.map { textOf(it) }})", node != null)
            val r = layoutOf(node!!)
            assertTrue("'$name' has a layout", r != null)
            println("NAME '$name': overflow ${r!!.layoutInput.overflow}, ellipsized ${r.isLineEllipsized(0)}, visual overflow ${r.hasVisualOverflow}, text '${textOf(node)}'")
            assertEquals("the whole name is the text (nothing cut off it)", name, textOf(node))
            assertTrue("'$name' is not set to end in an ellipsis", r.layoutInput.overflow != TextOverflow.Ellipsis)
            assertFalse("'$name' is not ellipsized", r.isLineEllipsized(0))
        }
        // A name that fits is not faded.
        val short = nodes.firstOrNull { textOf(it) == "Alpha" || textOf(it) == "A short one" }
        if (short != null) assertFalse("a name that fits has no overflow to fade", layoutOf(short)!!.hasVisualOverflow)
    }
}
