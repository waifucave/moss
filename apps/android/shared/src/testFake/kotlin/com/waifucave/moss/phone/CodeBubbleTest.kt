package com.waifucave.moss.phone

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithContentDescription


import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.ui.*
import com.waifucave.moss.phone.vm.SessionsListModel
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/** A block of code in a bot's answer (`CodeBubble`), the height of the session blocks, and a heading in a bubble. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class CodeBubbleTest {
    @get:Rule val compose = createAndroidComposeRule<androidx.activity.ComponentActivity>()

    @Test fun codeWearsTheColoursItHasOnTheDesktop() {
        val cases = JSONObject(generateSequence(File(System.getProperty("user.dir")!!).absoluteFile) { it.parentFile }
            .map { File(it, "plugins/moss/plugins/conversation/bubble-cases.json") }.first { it.isFile }.readText()).getJSONArray("code")
        assertTrue(cases.length() > 5)
        for (n in 0 until cases.length()) {
            val c = cases.getJSONObject(n)
            val code = c.getString("code"); val language = c.getString("language"); val pieces = c.getJSONArray("pieces")
            assertEquals(language, List(pieces.length()) { pieces.getJSONArray(it).run { getString(0) to getString(1) } },
                CodeColours.pieces(code, language).orEmpty().map { it.kind.name to code.substring(it.start, it.end) })
            assertEquals(c.getString("name"), CodeColours.name(language))
            assertEquals("the code itself is never changed", code, CodeColours.coloured(code, language, false, Color.Gray).text)
        }
        assertEquals("Code", CodeColours.name(null))
        assertNull("a very long block stays plain", CodeColours.pieces("1".repeat(CodeColours.MOST + 1), "ts"))
    }

    private fun ratio(a: Color, b: Color) = (maxOf(a.luminance(), b.luminance()) + 0.05f) / (minOf(a.luminance(), b.luminance()) + 0.05f)

    @Test fun everyColourIsReadOnTheBubblesGround() {
        val seen = mutableListOf<Triple<Boolean, Color, Color>>()
        compose.setContent { for (dark in listOf(false, true)) MossTheme(dark) { seen.add(Triple(dark, MossTheme.colors.text, MossTheme.colors.botBubble)) } }
        compose.waitForIdle()
        for ((dark, ink, bubble) in seen) for (kind in CodeColours.Kind.entries)
            assertTrue("$kind $dark", ratio(CodeColours.colour(kind, dark, ink.copy(alpha = SESSION_LINE).compositeOver(bubble)), bubble) >= 4.5f)
    }

    private fun code(text: String) = replyPieces(MarkdownParser.segments(text), always = true)!!.map { it is ReplyPiece.Code }

    @Test fun codeIsAPieceOfItsOwn() {
        assertEquals(listOf(false, true, false), code("Run:\n\n```sh\nls\n```\n\nDone."))
        assertEquals(listOf(false, true, false), code("1. Get it:\n\n   ```sh\n   ls\n   ```\n\n2. Look."))
        assertEquals("a number stays with the code its item begins with", listOf(false), code("1. ```sh\n   ls\n   ```\n2. Look."))
        assertEquals(listOf(false), code("Pick:\n\n```moss-bot\n{}\n```"))
        assertEquals(listOf(true), code("```\nls\n```"))
    }

    /** The numbers go on below the code. */
    @Test fun aListGoesOnWithItsNumbersBelowItsCode() {
        val lists = replyPieces(MarkdownParser.segments("3. One\n   ```\n   a\n   ```\n4. Two\n5. Three"))!!.filterIsInstance<ReplyPiece.Words>().map { it.blocks.single() as MdBlock.ListBlock }
        assertEquals(listOf(3 to 1, 4 to 2), lists.map { it.start to it.items.size })
    }

    private fun draw(scale: Float = 1f, what: @androidx.compose.runtime.Composable () -> Unit) = compose.setContent {
        CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, scale)) { MossTheme { Column(Modifier.width(368.dp)) { what() } } }
    }

    /** As wide as its longest line needs, and never wider than the conversation; however short, its language and the button have their room. */
    @Test fun codeIsAsWideAsItsLongestLine() {
        val codes = listOf("ls", "bun install", "ls\n" + "x".repeat(30), "x".repeat(37), "ls " + "long ".repeat(80))
        draw { for (code in codes) CodeBubble(MdBlock.Code("sh", code)) }
        val sizes = compose.onAllNodesWithTag("code-bubble", useUnmergedTree = true).fetchSemanticsNodes().map { it.size }
        val (tiny, small, some, more, long) = sizes.map { with(compose.density) { it.width.toDp() } }
        assertTrue("$tiny", tiny > 120.dp && tiny < 190.dp)
        assertEquals("its head's own width", tiny, small)
        assertTrue("$some $more", some > tiny + 40.dp && more > some + 20.dp && more < 368.dp)
        assertEquals("a longer line runs on under the edge", 368.dp, long)
        assertEquals("and stays one line", sizes[0].height, sizes[4].height)
        assertEquals(codes.size, compose.onAllNodes(SemanticsMatcher.expectValue(SemanticsProperties.ContentDescription, listOf("Copy code"))).fetchSemanticsNodes().size)
        assertEquals(codes.size, compose.onAllNodes(androidx.compose.ui.test.hasText("Shell"), useUnmergedTree = true).fetchSemanticsNodes().size)
    }

    /** Whatever its name and its state say, and before anything is known, a block is as high as every other. */
    @Test fun everySessionBlockIsAsHighAsTheNext() {
        val known = SessionsListModel(FakeEngineClient(FakeEngineClient.Scenario.quiet))
        val long = "A session with a name that goes on for much longer than any block could ever be wide"
        val items = listOf("c1" to "One", "c2" to "Two", "c3" to "Three", "c4" to "Four", "gone" to "Short", "gone2" to long).map { (id, title) -> basicPart("""{"type":"session","id":"$id","title":"$title"}""")!!.rows.single() }
        var scale by mutableStateOf(1f)
        compose.setContent {
            CompositionLocalProvider(LocalLinkedSessions provides known, LocalDensity provides Density(LocalDensity.current.density, scale)) { MossTheme { Column(Modifier.width(368.dp)) { SessionBlocks(items) } } }
        }
        fun heights() = compose.onAllNodesWithTag("session-block").fetchSemanticsNodes().map { it.size.height }.toSet()
        val before = heights()
        assertEquals(1, before.size)
        runBlocking { known.load() }
        compose.waitForIdle()
        assertEquals("they don't grow when their state comes", before, heights())
        for (s in listOf(1.3f, 1.6f, 2f)) {
            scale = s; compose.waitForIdle()
            assertEquals("$s", 1, heights().size)
            // Two whole lines of the name are seen: it is given no less room than they take.
            if (s >= 1.6f) {
                val layouts = mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
                compose.onAllNodes(androidx.compose.ui.test.hasText("Move the settings page to the new form"), useUnmergedTree = true).fetchSemanticsNodes().single()
                    .config[androidx.compose.ui.semantics.SemanticsActions.GetTextLayoutResult].action!!(layouts)
                assertEquals("$s", 2, layouts.single().lineCount)
                assertFalse("$s", layouts.single().didOverflowHeight)
            }
        }
    }

    @Test fun aHeadingInABubbleIsAsLargeAsTheWordsAndStaysAHeading() {
        draw { for (marks in listOf("", "# ", "## ", "### ", "#### ")) MarkdownText(marks + "Extra usage", tables = true); MarkdownText("## Rates\n\nFifty a minute.", speaker = "Alpha", tables = true) }
        val heights = compose.onAllNodes(androidx.compose.ui.test.hasText("Extra usage"), useUnmergedTree = true).fetchSemanticsNodes().map { it.size.height }
        assertEquals(5, heights.size)
        assertEquals("all levels alike", 1, heights.toSet().size)
        compose.onNodeWithContentDescription("Alpha: Rates").assert(SemanticsMatcher.keyIsDefined(SemanticsProperties.Heading))
        compose.onNodeWithContentDescription("Fifty a minute.").assert(SemanticsMatcher.keyNotDefined(SemanticsProperties.Heading))
    }
}
