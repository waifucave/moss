package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.MarkdownParser
import com.waifucave.moss.phone.ui.MarkdownText
import com.waifucave.moss.phone.ui.MdBlock
import com.waifucave.moss.phone.ui.MdInline
import com.waifucave.moss.phone.ui.MossTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** A reply's Markdown: each block kind, the inline styles, which links are links, no HTML, a fence with no end, and an empty report. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class MarkdownTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private fun parse(s: String) = MarkdownParser.parse(s)
    private fun plain(runs: List<MdInline>) = runs.joinToString("") { it.text }
    private fun inl(s: String) = MarkdownParser.inlines(s)

    @Test fun paragraphsSplitOnBlankLines() {
        val b = parse("one\ntwo\n\nthree")
        assertEquals(2, b.size)
        assertEquals("one\ntwo", plain((b[0] as MdBlock.Paragraph).inlines))
        assertEquals("three", plain((b[1] as MdBlock.Paragraph).inlines))
    }

    @Test fun headingsCarryTheirLevel() {
        val b = parse("# One\n\n### Three ###\n\n####### not a heading")
        assertEquals(1, (b[0] as MdBlock.Heading).level)
        val h3 = b[1] as MdBlock.Heading
        assertEquals(3, h3.level); assertEquals("Three", plain(h3.inlines))
        assertTrue(b[2] is MdBlock.Paragraph)
    }

    @Test fun bulletedListsNest() {
        val b = parse("- a\n  - a1\n  - a2\n- b") .single() as MdBlock.ListBlock
        assertNull(b.start)
        assertEquals(2, b.items.size)
        val first = b.items[0]
        assertEquals("a", plain((first[0] as MdBlock.Paragraph).inlines))
        val inner = first[1] as MdBlock.ListBlock
        assertEquals(listOf("a1", "a2"), inner.items.map { plain((it.single() as MdBlock.Paragraph).inlines) })
    }

    @Test fun numberedListsKeepTheirStartAndNest() {
        val b = parse("3. c\n4. d\n   1. d1") .single() as MdBlock.ListBlock
        assertEquals(3, b.start)
        assertEquals(2, b.items.size)
        assertTrue(b.items[1][1] is MdBlock.ListBlock)
    }

    @Test fun aBulletedListThenANumberedOneAreTwoLists() {
        val b = parse("- a\n1. b")
        assertEquals(2, b.size)
        assertNull((b[0] as MdBlock.ListBlock).start)
        assertEquals(1, (b[1] as MdBlock.ListBlock).start)
    }

    @Test fun blockQuotesHoldBlocks() {
        val q = parse("> quoted\n> - item") .single() as MdBlock.Quote
        assertEquals("quoted", plain((q.blocks[0] as MdBlock.Paragraph).inlines))
        assertTrue(q.blocks[1] is MdBlock.ListBlock)
    }

    @Test fun aFencedBlockIsCodeWhateverItsLanguage() {
        for (lang in listOf("kotlin", "openui", "")) {
            val c = parse("```$lang\nval a = 1\n  # not a heading\n```\nafter") .first() as MdBlock.Code
            assertEquals("val a = 1\n  # not a heading", c.text)
            assertEquals(lang.ifEmpty { null }, c.language)
        }
        // Text after the fence is its own block.
        assertEquals(2, parse("```\nx\n```\nafter").size)
    }

    @Test fun anUnterminatedFenceRunsToTheEnd() {
        val b = parse("intro\n\n```sh\nline 1\nline 2")
        val c = b[1] as MdBlock.Code
        assertEquals("line 1\nline 2", c.text)
        assertEquals(2, b.size)
    }

    @Test fun aLongerFenceIsNotClosedByAShorterOne() {
        val c = parse("````\n```\ninner\n```\n````").single() as MdBlock.Code
        assertEquals("```\ninner\n```", c.text)
    }

    @Test fun inlineStyles() {
        val r = inl("a **b** *c* _d_ `e` ~~f~~ ***g***")
        assertEquals("a b c d e f g", plain(r))
        fun run(t: String) = r.single { it.text == t }
        assertTrue(run("b").bold && !run("b").italic)
        assertTrue(run("c").italic && !run("c").bold)
        assertTrue(run("d").italic)
        assertTrue(run("e").code)
        assertTrue(run("f").strike)
        assertTrue(run("g").bold && run("g").italic)
    }

    @Test fun styleNestsAndStaysLiteralWhenNotClosed() {
        val both = inl("**bold and *both* here**")
        assertEquals("bold and both here", plain(both))
        assertTrue(both.first { it.text == "both" }.let { it.bold && it.italic })
        assertEquals("2 * 3 * 4", plain(inl("2 * 3 * 4")))
        assertEquals("**open", plain(inl("**open")))
        assertEquals("snake_case_name", plain(inl("snake_case_name")))
        assertTrue(inl("**a `b` c**").first { it.text == "b" }.let { it.bold && it.code })
    }

    @Test fun codeSpansTakeNoStyle() {
        val r = inl("`**not bold**`")
        assertEquals("**not bold**", r.single().text)
        assertTrue(!r.single().bold && r.single().code)
    }

    @Test fun onlyHttpHttpsAndMailtoBecomeLinks() {
        assertEquals("https://example.com/a", inl("[x](https://example.com/a)").single().link)
        assertEquals("http://example.com", inl("[x](HTTP://example.com)").single().link)
        assertEquals("mailto:a@b.co", inl("[mail](mailto:a@b.co)").single().link)
        for (bad in listOf("javascript:alert(1)", "JaVaScRiPt:alert(1)", "file:///etc/hosts", "data:text/html,x", "intent://x", "relative/path", "https:")) {
            val r = inl("[label]($bad)")
            assertEquals("label", plain(r))
            assertTrue("$bad is no link", r.all { it.link == null })
        }
    }

    @Test fun aBareUrlIsALinkWithoutItsTrailingPunctuation() {
        val r = inl("see https://example.com/notes, then go")
        assertEquals("https://example.com/notes", r.single { it.link != null }.link)
        assertEquals("see https://example.com/notes, then go", plain(r))
    }

    @Test fun htmlStaysText() {
        val src = "<b>bold</b> <script>alert(1)</script> <a href=\"javascript:x\">y</a> <img src=x>"
        val b = parse(src).single() as MdBlock.Paragraph
        assertEquals(src, plain(b.inlines))
        assertTrue(b.inlines.all { it.link == null && !it.bold })
    }

    @Test fun emptyInputHasNoBlocks() {
        assertTrue(parse("").isEmpty())
        assertTrue(parse("  \n\n ").isEmpty())
        assertTrue(inl("").isEmpty())
    }

    @Test fun anEmptyReportIsAFinishedNote() {
        for (blank in listOf("", "  ", "\n")) {
            val m = ChatMessage.agentReport("a1", blank, 5)
            assertEquals(MessageRole.note, m.role)
            assertEquals("Agent finished", m.text)
        }
        val m = ChatMessage.agentReport("a2", "Done: 3 files changed", 5)
        assertEquals(MessageRole.agent, m.role)
        assertEquals("Done: 3 files changed", m.text)
    }

    @Test fun theBlocksAreDrawnAsText() {
        compose.setContent { MossTheme(false) { MarkdownText("## Title\n\n- one\n- two\n\n1. first\n\n```\ncode <b>x</b>\n```\n\n<b>raw</b>") } }
        for (t in listOf("Title", "one", "two", "first", "code <b>x</b>", "<b>raw</b>")) {
            assertTrue("$t drawn", compose.onAllNodes(hasText(t)).fetchSemanticsNodes().isNotEmpty())
        }
    }
}
