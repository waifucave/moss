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
        // The scheme is read in any letter case and handed on in lower case, the form the system opens.
        assertEquals("http://example.com", inl("[x](HTTP://example.com)").first { it.link != null }.link)
        assertEquals("https://Example.com/A", inl("[x](HtTpS://Example.com/A)").first { it.link != null }.link)
        assertEquals("mailto:a@b.co", inl("[mail](MAILTO:a@b.co)").first { it.link != null }.link)
        assertEquals("mailto:a@b.co", inl("[mail](mailto:a@b.co)").first { it.link != null }.link)
        for (bad in listOf("javascript:alert(1)", "JaVaScRiPt:alert(1)", "file:///etc/hosts", "data:text/html,x", "intent://x", "relative/path", "https:", "https:/", "https:///", "mailto:")) {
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

    @Test fun aBareAddressIsLinkedInAnyLetterCase() {
        val r = inl("see HTTPS://Example.com/Notes now")
        assertEquals("https://Example.com/Notes", r.single { it.link != null }.link)
        assertEquals("HTTPS://Example.com/Notes", r.single { it.link != null }.text)
        // A bare address with a backslash is no link.
        assertTrue(inl("see https://evil.com\\good.com now").none { it.link != null })
    }

    @Test fun aReplyPastTheCapIsPlainTextWithItsAddressesLinked() {
        val long = "word ".repeat(MarkdownParser.MAX_CHARS / 5) + "**not bold** see https://example.com/end, and HTTP://example.org/x."
        val p = parse(long).single() as MdBlock.Paragraph
        assertEquals(long, plain(p.inlines))
        assertEquals(listOf("https://example.com/end", "http://example.org/x"), p.inlines.mapNotNull { it.link })
        assertTrue(p.inlines.none { it.bold })
        // Many addresses: linked up to a bound, the rest stays text.
        val many = "https://a.example/x ".repeat(2_000)
        val linked = (parse(many).single() as MdBlock.Paragraph).inlines.count { it.link != null }
        assertTrue("at most a bounded number are links ($linked)", linked in 1..1_000)
        assertEquals(many, plain((parse(many).single() as MdBlock.Paragraph).inlines))
    }

    @Test fun aReportNamesTheAgentAndHowItEnded() {
        assertEquals("Codex finished", ChatMessage.agentTitle("codex", AgentEnd.finished))
        assertEquals("Claude Code needs sign-in", ChatMessage.agentTitle("claude-code", AgentEnd.signIn))
        assertEquals("Codex was stopped", ChatMessage.agentTitle("codex", AgentEnd.stopped))
        assertEquals("Codex crashed", ChatMessage.agentTitle("codex", AgentEnd.crashed))
        assertEquals("Codex declined (the model refused)", ChatMessage.agentTitle("codex", AgentEnd.declined))
        assertEquals("Codex stopped making progress", ChatMessage.agentTitle("codex", AgentEnd.stalled))
        assertEquals("Codex failed", ChatMessage.agentTitle("codex", AgentEnd.failed))
        assertEquals("Codex", ChatMessage.agentTitle("codex", null))
        assertEquals("Agent finished", ChatMessage.agentTitle(null, AgentEnd.finished))
    }

    @Test fun anEndNobodyKnowsIsEndedNeverFinished() {
        assertEquals(AgentEnd.ended, AgentEnd.of("a-new-end"))
        assertEquals(AgentEnd.ended, AgentEnd.of(null))
        assertEquals("Codex ended", ChatMessage.agentTitle("codex", AgentEnd.of("a-new-end")))
        assertEquals(
            listOf(AgentEnd.finished, AgentEnd.stopped, AgentEnd.stopped, AgentEnd.declined, AgentEnd.stalled, AgentEnd.signIn, AgentEnd.crashed, AgentEnd.failed),
            listOf("end_turn", "stopped", "cancelled", "refusal", "stalled", "sign-in", "crashed", "error").map { AgentEnd.of(it) },
        )
    }

    @Test fun aFinishWithoutWordsIsTheTitleAloneAsANote() {
        for (blank in listOf("", "  ", "\n")) {
            val m = ChatMessage.agentFinished("a1", "codex", AgentEnd.finished, blank, 5)
            assertEquals(MessageRole.note, m.role)
            assertEquals("Codex finished", m.text)
            assertNull(m.title)
        }
    }

    @Test fun aFinishWithWordsIsTheTitleThenTheReportAsTheAgentsReply() {
        val m = ChatMessage.agentFinished("a2", "codex", AgentEnd.crashed, "Out of memory.", 5)
        assertEquals(MessageRole.agent, m.role)
        assertEquals("Out of memory.", m.text)
        assertEquals("Codex crashed", m.title)
    }

    @Test fun anAgentMessageHasANameAndNoEnd() {
        val m = ChatMessage.agentMessage("a3", "codex", "Tests pass.", 5)!!
        assertEquals(MessageRole.agent, m.role)
        assertEquals("Codex", m.title)
        assertNull("no words: nothing to draw, never a finish", ChatMessage.agentMessage("a3", "codex", " ", 5))
    }

    @Test fun anAgentMessageTakesTheBackendOfItsAgentsEndOnTheSamePage() {
        val said = ChatMessage.agentMessage("a", null, "Working.", 1, "s_a")!!
        assertEquals("Agent", said.title)
        val end = ChatMessage.agentFinished("b", "codex", AgentEnd.finished, "Done.", 2, "s_a")
        val other = ChatMessage.agentMessage("c", null, "Hi.", 3, "s_other")!!
        val named = ChatMessage.named(listOf(said, end, other))
        assertEquals(listOf("Codex", "Codex finished", "Agent"), named.map { it.title })
        assertEquals(listOf(said, other), ChatMessage.named(listOf(said, other)))
    }

    @Test fun routineResultReadsAsOneNamedReply() {
        val result = com.waifucave.moss.phone.client.SampleData.conversation("wren").single()
        assertEquals("Morning brief", result.title)
        assertEquals("Morning brief failed", ChatMessage.routine("failed", result.title, "", true, 0).title)
        compose.setContent {
            MossTheme(false) {
                com.waifucave.moss.phone.ui.MessageRow(result, "Wren", com.waifucave.moss.phone.ui.ReplyStyle.Bubbles)
            }
        }
        val words = "Morning brief: Two updates before the team meeting.\n• The release checks passed.\n• Three new issues need review.\nRead the weekly report (example.com)."
        assertEquals(1, compose.onAllNodes(androidx.compose.ui.test.hasContentDescription(words)).fetchSemanticsNodes().size)
        for (mark in listOf("**", "](")) {
            assertTrue(compose.onAllNodes(hasText(mark, substring = true), useUnmergedTree = true).fetchSemanticsNodes().isEmpty())
        }
    }

    @Test fun theReportRowsOfTheSampleDataDrawTheirTitles() {
        val rows = ChatMessage.named(com.waifucave.moss.phone.client.SampleData.conversation("alpha")).filter { it.id in setOf("m10", "m11", "m12", "m13", "m14", "m15", "m16") }
        assertEquals(
            listOf("Codex", "Codex finished", "Claude Code finished", "OpenCode was stopped", "Gemini needs sign-in", "Codex crashed", "Claude Code ended"),
            rows.map { it.title ?: it.text },
        )
        compose.setContent { MossTheme(false) { MarkdownText("Fixed it.", speaker = "Codex finished") } }
        assertTrue(compose.onAllNodes(androidx.compose.ui.test.hasContentDescription("Codex finished: Fixed it.")).fetchSemanticsNodes().isNotEmpty())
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

/** A faster mode is its own catalog row (`variantOf`): the pickers show each base once, with its modes as a choice. */
class ModelGroupTest {
    private val gpt = ModelChoice("gpt-5", "GPT-5", listOf("low"))
    private val fast = ModelChoice("gpt-5-fast", "GPT-5 Fast", listOf("low"), ModelVariant("gpt-5", "fast"))
    private val kimi = ModelChoice("kimi", "Kimi")
    private val orphan = ModelChoice("x-turbo", "X", variantOf = ModelVariant("x-missing", "turbo"))

    @Test fun eachBaseIsShownOnceWithItsModes() {
        val g = ModelGroup.groups(listOf(gpt, kimi, fast))
        assertEquals(listOf("gpt-5", "kimi"), g.map { it.id })
        assertEquals(listOf("gpt-5-fast"), g[0].modes.map { it.id })
        assertEquals(listOf("Standard", "Fast"), g[0].speeds.map { it.label })
        assertTrue(!g[1].hasModes)
    }

    @Test fun aModeIsFoundByItsFieldNeverItsName() {
        val plain = ModelChoice("gpt-5-fast", "GPT-5 Fast")
        assertEquals(listOf("gpt-5", "gpt-5-fast"), ModelGroup.groups(listOf(gpt, plain)).map { it.id })
    }

    @Test fun aModeSelectsInsideItsBase() {
        val g = ModelGroup.groups(listOf(gpt, fast))
        assertEquals("gpt-5", ModelGroup.groupOf("gpt-5-fast", g)?.id)
        assertEquals("Fast", g[0].speedOf("gpt-5-fast"))
        assertEquals("Standard", g[0].speedOf("gpt-5"))
        assertNull(g[0].speedOf("kimi"))
        assertEquals("GPT-5 \u00B7 Fast", ModelGroup.summary("gpt-5-fast", listOf(gpt, fast)))
        assertEquals("GPT-5", ModelGroup.summary("gpt-5", listOf(gpt, fast)))
    }

    @Test fun aModeWhoseBaseIsNotListedIsARowOfItsOwn() {
        val g = ModelGroup.groups(listOf(kimi, orphan))
        assertEquals(listOf("kimi", "x-turbo"), g.map { it.id })
        assertTrue(!g[1].hasModes)
        assertEquals("X \u00B7 Turbo", g[1].title)
        assertEquals("x-turbo", ModelGroup.groupOf("x-turbo", g)?.id)
        // A name that already says the label isn't doubled.
        assertEquals("A Fast", ModelGroup.groups(listOf(ModelChoice("a", "A Fast", variantOf = ModelVariant("gone", "fast"))))[0].title)
    }

    @Test fun aModelThatEndsSoonSaysTheDayInItsRow() {
        val g = ModelGroup.groups(listOf(ModelChoice("a", "Model A", shortName = "A", endsOn = "2027-02-18"), kimi, ModelOption("b", "B", endsOn = "soon").choice))
        assertTrue(g[0].row.startsWith("Model A \u00B7 ends 18 ") && g[0].shortRow.startsWith("A \u00B7 ends 18 "))
        assertEquals(listOf("Model A", "Kimi", "B"), g.map { it.title })
        assertEquals(listOf("Kimi", "B"), g.drop(1).map { it.row })
    }

    @Test fun theNewSessionPickerGroupsTheSameWay() {
        val options = listOf(ModelOption("gpt-5", "GPT-5"), ModelOption("gpt-5-fast", "GPT-5 Fast", variantOf = ModelVariant("gpt-5", "fast")))
        val g = ModelGroup.groups(options.map { it.choice })
        assertEquals(listOf("gpt-5"), g.map { it.id })
        assertEquals(listOf("Standard", "Fast"), g[0].speeds.map { it.label })
    }

    @Test fun choosingAModeNamesTheModesOwnRow() {
        val sp = ModelGroup.groups(listOf(gpt, fast))[0].speeds
        assertEquals(listOf("gpt-5", "gpt-5-fast"), sp.map { it.choice.id })
        assertEquals(listOf("low"), sp[1].choice.efforts)
    }
}
