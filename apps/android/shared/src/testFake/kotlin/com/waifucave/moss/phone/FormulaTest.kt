package com.waifucave.moss.phone

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.ChatMessage
import com.waifucave.moss.phone.model.MessageRole
import com.waifucave.moss.phone.ui.FormulaLines
import com.waifucave.moss.phone.ui.Formulas
import com.waifucave.moss.phone.ui.MarkdownParser
import com.waifucave.moss.phone.ui.MarkdownTables
import com.waifucave.moss.phone.ui.tableBaselineOffsets
import com.waifucave.moss.phone.ui.MarkdownText
import com.waifucave.moss.phone.ui.MdBlock
import com.waifucave.moss.phone.ui.MdInline
import com.waifucave.moss.phone.ui.MossTheme
import kotlin.coroutines.intrinsics.suspendCoroutineUninterceptedOrReturn
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/** Formulas among the words, on lines of their own and in a list; wider than the page, in a table, and one that can't be drawn. */
internal val formulaPages: Map<String, List<ChatMessage>> = run {
    fun said(question: String, vararg pieces: String) = listOf(ChatMessage("s_alpha#1", MessageRole.user, question, SampleData.now - 90000),
        ChatMessage("s_alpha#2", MessageRole.bot, pieces.joinToString("\n\n"), SampleData.now - 60000))
    val words = said("How do I solve x² − 5x + 6 = 0?", "The roots of \$ax^2+bx+c=0\$ are", "$$\nx=\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}\n$$",
        "With \$a=1\$, \$b=-5\$ and \$c=6\$:\n\n- \$x_1=\\frac{5+1}{2}=3\$\n- \$x_2=\\frac{5-1}{2}=2\$", "One ticket is $5, two are $10.")
    val wide = said("Show me the series and the areas", "The first terms:", "$\$e^x = 1 + x + \\frac{x^2}{2!} + \\frac{x^3}{3!} + \\frac{x^4}{4!} + \\frac{x^5}{5!} + \\frac{x^6}{6!} + \\cdots$$", "$\$(a+b)^2 = (a+b)(a+b) = a^2 + 2ab + b^2$$",
        "| Shape | Area |\n|---|---|\n| Circle | \$\\pi r^2\$ |\n| Triangle | \$\\frac{1}{2}bh\$ |\n| Ellipse | \$\\pi ab\$ |", "This one stays as it was written: \$\\unknownsign{x}\$.")
    fun rows(source: String, writing: Boolean = false) = listOf(
        ChatMessage("s_alpha#1", MessageRole.bot, source, SampleData.now - 60000, coming = writing))
    val heading = "| Cut | Share \$\\frac{a}{b}\$ | From 24 |\n|---|---|---|"
    val half = "| Half | Use \$\\frac{1}{2}\$ | 12 |"
    val grid = rows("$heading\n$half\n| Third | Use \$\\frac{1}{3}\$ | 8 |\n| All | Use \$1\$ | 24 |")
    val wideGrid = rows("| Cut | Share \$\\frac{a}{b}\$ | From 24 | From 36 | From 48 | From 60 | From 72 | From 96 |\n" +
        "|---|---|---|---|---|---|---|---|\n| Half | Use \$\\frac{1}{2}\$ | 12 | 18 | 24 | 30 | 36 | 48 |\n" +
        "| Third | Use \$\\frac{1}{3}\$ | 8 | 12 | 16 | 20 | 24 | 32 |")
    mapOf("words" to words, "wordslargest" to words, "wide" to wide, "widelargest" to wide, "widemoved" to wide, "widemovedlargest" to wide,
        "grid" to grid, "gridlargest" to grid, "gridwide" to wideGrid,
        "gridwriting" to rows("$heading\n$half\n| Third | Use \$\\frac{1}{", writing = true),
        "gridheadlargest" to rows(heading, writing = true))
}

/** The renderer reads its fonts beside the page and draws again when it has them: a picture waits for them. */
internal fun formulaFonts() = runBlocking {
    val loader = Class.forName("com.hrm.latex.renderer.font.DefaultLatexFontsKt").getDeclaredField("defaultFonts").apply { isAccessible = true }.get(null)!!
    val await = loader.javaClass.declaredMethods.first { it.name == "await" }.apply { isAccessible = true }
    suspendCoroutineUninterceptedOrReturn<Any?> { await.invoke(loader, it) }
}

/** Formulas in a reply (`Formulas`): where they are, that they are drawn, what stays as typed, and what is read out. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class FormulaTest {
    @get:Rule val compose = createAndroidComposeRule<androidx.activity.ComponentActivity>()

    private fun runs(blocks: List<MdBlock>): List<MdInline> = blocks.flatMap { b ->
        when (b) {
            is MdBlock.Paragraph -> b.inlines
            is MdBlock.Heading -> b.inlines
            is MdBlock.Quote -> runs(b.blocks)
            is MdBlock.ListBlock -> b.items.flatMap(::runs)
            is MdBlock.Table -> (listOf(b.head) + b.rows).flatten().flatten()
            else -> emptyList()
        }
    }
    private fun formulas(text: String) = runs(MarkdownParser.parse(text, tables = true)).filter { it.formula }.map { it.text }

    private fun cases() = JSONObject(generateSequence(File(System.getProperty("user.dir")!!).absoluteFile) { it.parentFile }
        .map { File(it, "plugins/moss/plugins/conversation/bubble-cases.json") }.first { it.isFile }.readText())

    /** The table every surface keeps (bubble-cases.json). */
    @Test fun theSameFormulasAsOnTheDesktop() {
        val cases = cases().getJSONArray("formulas")
        assertTrue(cases.length() > 10)
        for (i in 0 until cases.length()) {
            val case = cases.getJSONObject(i)
            val want = case.getJSONArray("formulas").let { all -> List(all.length()) { all.getString(it) } }
            assertEquals(case.getString("name"), want.map { it.replace('\n', ' ') }, formulas(case.getString("text")))
            for (source in want) assertTrue(source, Formulas.read(source).drawable)
        }
    }

    /** Where a formula may go on in the next line (bubble-cases.json, `breaks`), and that each piece is drawn. */
    @Test fun aFormulaBreaksBeforeAnEqualsSign() {
        val cases = cases().getJSONArray("breaks")
        assertTrue(cases.length() > 5)
        for (i in 0 until cases.length()) {
            val case = cases.getJSONObject(i)
            val want = case.getJSONArray("parts").let { all -> List(all.length()) { all.getString(it) } }
            assertEquals(case.getString("name"), want, Formulas.pieces(case.getString("tex")))
            if (want.size > 1) for (piece in want) assertTrue(piece, Formulas.read("$$$piece$$").drawable)
        }
    }

    @Test fun theLinesOfABrokenFormula() {
        val three = FormulaLines(listOf(20f, 100f, 40f), 5f, 17f)
        assertEquals("it fits", listOf(0..2), three.lines(170f)?.first)
        assertEquals("the next line begins under the first sign", listOf(0..1, 2..2) to 25f, three.lines(130f))
        assertEquals("or a little way in", listOf(0..0, 1..1, 2..2) to 17f, three.lines(118f))
        assertEquals(0f, three.lines(100f)?.second)
        assertEquals("a piece wider than the room: it is moved sideways", null, three.lines(99f))
    }

    @Test fun theWordsAroundAFormulaAndWhatIsCopiedStayAsWritten() {
        val text = "**Note** that \$a_1*b_1\$ is [here](https://example.org/\$x\$), and `\$y\$` is code."
        val runs = runs(MarkdownParser.parse(text))
        assertEquals("Note that \$a_1*b_1\$ is here, and \$y\$ is code.", runs.joinToString("") { it.text })
        assertEquals("https://example.org/\$x\$", runs.first { it.link != null }.link)
        assertEquals(listOf("\$a_1*b_1\$"), formulas(text))
        assertEquals("\u2022 \$x_i\$\n\u2022 two", MarkdownParser.plainText(MarkdownParser.parse("- \$x_i\$\n- two")))
    }

    @Test fun oneThatCannotBeDrawnStaysAsTyped() {
        for (source in listOf("\$\\unknownsign{x}\$", "\$\\frac{1}{\$", "$$ $$", "\$\\rule{900pt}{900pt}\$")) assertFalse(source, Formulas.read(source).drawable)
        val text = "So \$\\unknownsign{x}\$ it is."
        assertEquals(text, MarkdownParser.plainText(MarkdownParser.parse(text), spoken = true))
    }

    /** The commands answers are written with. */
    @Test fun whatAnswersAreWrittenWithIsDrawn() {
        for (tex in listOf("\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}", "\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}", "\\lim_{x \\to 0} \\frac{\\sin x}{x} = 1", "\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}",
            "\\begin{cases} x & \\text{if } x \\ge 0 \\\\ -x & \\text{otherwise} \\end{cases}", "\\begin{aligned} a &= b + c \\\\ &= d \\end{aligned}", "\\vec{F} = m\\vec{a}", "\\mathbb{R}^n", "\\hat{y} \\approx \\beta_0",
            "\\binom{n}{k}", "\\left( \\frac{a}{b} \\right)^2", "P(A \\mid B)", "\\nabla \\cdot \\mathbf{E} = \\frac{\\rho}{\\varepsilon_0}", "\\operatorname{Var}(X)", "\\overline{AB} \\perp \\ell", "x \\in \\{1, 2, \\dots, n\\}", "\\boxed{42}", "f'(x)", "10\\,\\text{m/s}^2"))
            assertTrue(tex, Formulas.read("$$" + tex + "$$").drawable)
    }

    @Test fun aFormulaIsReadByWhatItMeans() {
        fun said(tex: String) = Formulas.read("\$" + tex + "\$").said
        assertEquals("x squared", said("x^2"))
        assertEquals("fraction: 1 over 2", said("\\frac{1}{2}"))
        assertEquals("square root of 12", said("\\sqrt{12}"))
        assertEquals("a to the power of n", said("a^n"))
        assertEquals("x sub i minus 1", said("x_i - 1"))
    }

    private fun show(text: String, scale: Float = 1f, speaker: String? = null, tables: Boolean = true) = compose.setContent {
        CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, scale)) {
            MossTheme(false) { Column(Modifier.width(256.dp)) { MarkdownText(text, speaker = speaker, tables = tables) } }
        }
    }

    /** One wider than its room moves in it. */
    @Test fun aWideFormulaKeepsToItsRoom() {
        formulaFonts()
        show(formulaPages.getValue("wide")[1].text.split("\n\n")[1])
        val formula = compose.onAllNodesWithTag("reply-formula", useUnmergedTree = true).fetchSemanticsNodes().single()
        assertTrue("${formula.size}", formula.size.width <= with(compose.density) { 257.dp.toPx() })
        assertTrue("it moves", formula.config[SemanticsProperties.HorizontalScrollAxisRange].maxValue() > 0f)
    }

    /** One that fits in two lines takes them and stays inside its room. */
    @Test fun aFormulaThatFitsInTwoLinesTakesThem() {
        formulaFonts()
        show("$\$(a+b)^2 = (a+b)(a+b) = a^2 + 2ab + b^2$$")
        val formula = compose.onAllNodesWithTag("reply-formula", useUnmergedTree = true).fetchSemanticsNodes().single()
        assertTrue("${formula.size}", formula.size.width <= with(compose.density) { 257.dp.toPx() })
        assertEquals("nothing to move", 0f, formula.config[SemanticsProperties.HorizontalScrollAxisRange].maxValue())
        assertTrue("${formula.size}", formula.size.height > with(compose.density) { 36.dp.toPx() })
    }

    @Test fun aReplyIsReadWithItsFormulas() {
        show("It is \$x^2\$.", speaker = "Alpha")
        compose.onNode(hasContentDescription("Alpha: It is x squared.")).assertExists()
    }

    @Test fun aRowIsReadWithItsFormulas() {
        show("| Shape | Area |\n|---|---|\n| Square | \$a^2\$ |")
        val row = compose.onAllNodesWithTag("table-row", useUnmergedTree = true).fetchSemanticsNodes().single()
        assertEquals("Shape: Square. Area: a squared", row.config[SemanticsProperties.ContentDescription].single())
    }

    private fun codeGrid(page: String, scale: Float = 1f) {
        formulaFonts()
        val message = formulaPages.getValue(page).single()
        val text = if (message.coming) MarkdownTables.writing(message.text) else message.text
        compose.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, scale)) {
                MossTheme(false) { Column(Modifier.width(340.dp)) { MarkdownText(text, across = true, speaker = "Agent") } }
            }
        }
        compose.onNode(hasContentDescription("Table: Cut, Share fraction: a over b, From 24", substring = true), useUnmergedTree = true).assertExists()
    }

    @Test fun formulaHeadingsAndRowsShareTheSpokenWordsAtTheLargestSize() {
        codeGrid("gridlargest", 2f)
        compose.onNode(hasContentDescription("Cut: Half. Share fraction: a over b: Use fraction: 1 over 2. From 24: 12"),
            useUnmergedTree = true).assertExists()
    }

    @Test fun anUnfinishedTableCanSpeakItsHeadingBeforeItsFirstRow() {
        codeGrid("gridheadlargest", 2f)
        assertTrue(compose.onAllNodesWithTag("table-row", useUnmergedTree = true).fetchSemanticsNodes().isEmpty())
    }

    @Test fun theNextFractionWaitsForItsWholeRow() {
        codeGrid("gridwriting")
        val row = compose.onAllNodesWithTag("table-row", useUnmergedTree = true).fetchSemanticsNodes().single()
        assertTrue(row.config[SemanticsProperties.ContentDescription].single().contains("Use fraction: 1 over 2"))
        assertTrue(formulaPages.getValue("gridwriting").single().text.endsWith("\\frac{1}{"))
    }

    @Test fun theHeaderAndDataRowsMakeRoomForTallFractions() {
        codeGrid("gridwide")
        val heads = compose.onAllNodesWithTag("table-heads", useUnmergedTree = true).fetchSemanticsNodes().single()
        val rows = compose.onAllNodesWithTag("table-row", useUnmergedTree = true).fetchSemanticsNodes()
        assertEquals(2, rows.size)
        assertTrue(heads.size.width > with(compose.density) { 340.dp.toPx() })
        assertTrue(heads.positionInRoot.y + heads.size.height <= rows[0].positionInRoot.y + 1)
        assertTrue(rows[0].positionInRoot.y + rows[0].size.height <= rows[1].positionInRoot.y + 1)
        assertEquals(listOf(10, 0, 7), tableBaselineOffsets(listOf(15, 25, 18)))
        assertEquals(listOf(0, 0, 0), tableBaselineOffsets(listOf(20, androidx.compose.ui.layout.AlignmentLine.Unspecified, 20)))
    }

    @Test fun anAnswerInMossCodeIsReadWithItsFormulasAtTheLargestLetters() {
        show("It is \$x^2\$.", scale = 2f, tables = false)
        compose.onNode(hasContentDescription("It is x squared."), useUnmergedTree = true).assertExists()
    }
}
