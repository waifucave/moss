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
        assertEquals("https://example.com/a", inl("[x](https://example.com/a)").first { it.link != null }.link)
        assertEquals("HTTP://example.com", inl("[x](HTTP://example.com)").first { it.link != null }.link)
        assertEquals("mailto:a@b.co", inl("[mail](mailto:a@b.co)").first { it.link != null }.link)
        for (bad in listOf("javascript:alert(1)", "JaVaScRiPt:alert(1)", "file:///etc/hosts", "data:text/html,x", "intent://x", "relative/path", "https:", "https:x", "http:/x", "https:///x", "mailto:")) {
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

    @Test fun aLinkWhoseWordsAreNotItsTargetShowsTheRealHost() {
        val r = inl("[https://bank.com](https://evil.example/login)")
        val note = r.single { it.muted }
        assertEquals(" (evil.example)", note.text)
        assertTrue(note.link == null)
        // The host after a user@ is the real one.
        assertEquals(" (evil.example)", inl("[bank](https://bank.com@Evil.Example/x)").single { it.muted }.text)
        assertEquals(" (a@b.co)", inl("[write](mailto:a@b.co)").single { it.muted }.text)
        // Words that are the target or its host need no note; a bare URL none either.
        assertTrue(inl("[https://example.com/a](https://example.com/a)").none { it.muted })
        assertTrue(inl("[example.com](https://example.com/a)").none { it.muted })
        assertTrue(inl("see https://example.com/a").none { it.muted })
        // A refused target gets no link and no note.
        assertTrue(inl("[x](javascript:alert(1))").none { it.muted || it.link != null })
    }

    @Test fun aBackslashInAWebAddressIsNotALink() {
        val r = inl("[good.com](https://evil.com\\@good.com)")
        assertEquals("good.com", plain(r))
        assertTrue(r.none { it.link != null || it.muted })
        assertNull(MarkdownParser.safeLink("http://evil.com\\@good.com"))
        assertEquals("evil.com", MarkdownParser.hostOf("https://evil.com\\@good.com"))
    }

    @Test fun aScreenReaderGetsTheRenderedText() {
        val plainText = MarkdownParser.plainText(parse("## Title\n\n**bold** and [a link](https://example.com/x)\n\n- one\n- two\n\n1. first"))
        assertEquals("Title\nbold and a link (example.com)\n\u2022 one\n\u2022 two\n1. first", plainText)
        assertTrue(!plainText.contains("**") && !plainText.contains("]("))
        compose.setContent { MossTheme(false) { MarkdownText("**bold** [a link](https://example.com/x)", speaker = "Alpha") } }
        assertTrue(compose.onAllNodes(androidx.compose.ui.test.hasContentDescription("Alpha: bold a link (example.com)")).fetchSemanticsNodes().isNotEmpty())
    }

    @Test fun deepNestingDoesNotThrow() {
        val n = 15_000
        val cases = listOf(
            ">".repeat(n) + " x", "- ".repeat(n) + "x", "1. ".repeat(n / 2) + "x", "> - ".repeat(n / 3) + "x",
            "[".repeat(n) + "x" + "](https://a.b)".repeat(n / 14), "*a ".repeat(n / 3) + "x" + "*".repeat(n / 3),
            "**".repeat(n / 2) + "x" + "**".repeat(n / 2), "~~a ".repeat(n / 4), "`".repeat(n),
        )
        for (c in cases) { val b = parse(c); assertTrue(MarkdownParser.plainText(b).contains("x") || c.startsWith("~~") || c.startsWith("`")) }
        // Past the depth cap the rest is text, not a deeper structure.
        val deep = parse(">".repeat(40) + " tail").single()
        var q: MdBlock = deep; var depth = 0
        while (q is MdBlock.Quote) { q = q.blocks.single(); depth++ }
        assertTrue(depth <= MarkdownParser.MAX_DEPTH)
        assertTrue(q is MdBlock.Paragraph)
    }

    @Test fun hostileTextFinishesInTime() {
        val big = 200_000
        val lines = listOf(
            "#" + " ".repeat(big) + "x", "```" + "a".repeat(big) + "`", "[".repeat(big), "*a ".repeat(big / 3), "_a ".repeat(big / 3), "`a ".repeat(big / 3),
            "~~a ".repeat(big / 4), "h".repeat(big), "https://".repeat(big / 8), "\n".repeat(big), "> ".repeat(big / 2), "- \n".repeat(big / 3),
        )
        for (l in lines) {
            val t0 = System.nanoTime()
            val over = parse(l)
            assertTrue("a reply past the cap is plain text", over.size <= 1)
            // Just under the cap, where the full parser runs.
            val under = l.take(MarkdownParser.MAX_CHARS)
            val t1 = System.nanoTime()
            parse(under)
            val ms = (System.nanoTime() - t1) / 1_000_000
            assertTrue("${l.take(8)} took $ms ms", ms < 3_000 && (t1 - t0) / 1_000_000 < 3_000)
        }
        val long = parse("word ".repeat(MarkdownParser.MAX_CHARS)).single() as MdBlock.Paragraph
        assertEquals(1, long.inlines.size)
        assertNull(long.inlines.single().link)
    }

    @Test fun theBlocksAreDrawnAsText() {
        compose.setContent { MossTheme(false) { MarkdownText("## Title\n\n- one\n- two\n\n1. first\n\n```\ncode <b>x</b>\n```\n\n<b>raw</b>") } }
        for (t in listOf("Title", "one", "two", "first", "code <b>x</b>", "<b>raw</b>")) {
            assertTrue("$t drawn", compose.onAllNodes(hasText(t)).fetchSemanticsNodes().isNotEmpty())
        }
    }
}
