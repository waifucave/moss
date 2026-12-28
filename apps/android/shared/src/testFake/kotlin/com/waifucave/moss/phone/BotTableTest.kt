package com.waifucave.moss.phone

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeLeft
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.*
import com.waifucave.moss.phone.vm.ConversationModel
import com.waifucave.moss.phone.vm.SessionsListModel
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File
import kotlin.math.abs

private fun table(vararg rows: List<Any>) = (listOf(rows[0], rows[0].map { "---" }) + rows.drop(1)).joinToString("\n") { "| " + it.joinToString(" | ") + " |" }
private val STOPS = listOf("Lisbon", "Coimbra", "Porto", "Braga", "Faro", "Évora", "Aveiro", "Viseu", "Guarda", "Beja")
private val FOUR = table(listOf("Model", "Coding", "Reasoning", "Price"), listOf("Ember 2", "82.4%", "91%", "$3"), listOf("**Sol Large**", "79.1%", "93.5%", "$12.50"), listOf("Astra Mini", "64%", "78.2%", "$0.40"))
private val SEVEN = table(listOf("Train", "Leaves", "Arrives", "Changes", "Seats left", "Class", "Price"), listOf("Alfa 121", "8:05", "11:10", 0, 42, "Comfort", "€34.20"),
    listOf("Intercity 523", "9:35", "12:55", 0, 8, "Second", "€25.40"), listOf("Regional 4401", "10:12", "15:48", 2, 120, "Second", "€16.90"), listOf("Alfa 125", "12:05", "15:08", 0, 3, "Comfort", "€36.10"))
private val WORDS = table(listOf("Package", "What changed", "Where to read it"),
    listOf("`internationalisation-tools`", "Dates and numbers follow the language of the page, and a missing translation shows the English words **instead of its key**.", "[Release notes](https://example.org/notes)"),
    listOf("Accessibility", "Every control says its name.", "The guide, chapter 4"), listOf("Build", "Donaudampfschifffahrtsgesellschaft is wrapped whole.", "`docs/build.md`"))
private val THIRTY = table(listOf("Stop", "Leaves", "Platform", "Note"), *Array(30) { i -> listOf("${i + 1}. ${STOPS[i % 10]}", "${6 + i / 2}:${if (i % 2 == 1) "35" else "05"}", 1 + i * 7 % 12, if (i % 4 == 0) "Bikes allowed" else "") })

/** Answers with a table of 2, 4 and 7 columns, long words, 30 rows, one still being written and a card's own; and the block that points to sessions. */
internal val tablePages: Map<String, List<ChatMessage>> = run {
    fun said(question: String, vararg pieces: String) = listOf(ChatMessage("s_alpha#1", MessageRole.user, question, SampleData.now - 90000),
        ChatMessage("s_alpha#2", MessageRole.bot, pieces.joinToString("\n\n"), SampleData.now - 60000))
    fun block(json: String) = "```moss-bot\n$json\n```"
    val trains = "Which trains go to Porto on Friday?"
    val seven = said(trains, "All of these run on Friday.", SEVEN, "The one at 8:05 is there before lunch.")
    val words = said("What changed in the three packages?", "The short version:", WORDS)
    val thirty = said("List every stop with its times", "Here is the whole list.", THIRTY, "That's all of them.")
    val four = said("How do the three new models compare?", "Here are their results side by side.", FOUR, "Sol reasons best, Ember is the better deal for code.")
    val sessions = said("What are the agents doing?", "Three are open for you.", block("""{"type":"session","id":"c3","title":"CI log","more":[{"id":"c2","title":"Settings page"},{"id":"c4","title":"Tag colour"}]}"""), "The last one needs an answer from you.")
    val code = said("How do I call it from the site?", "Put this in `prices.ts`:", "```ts\n// The prices of one city, newest first.\nimport { client } from \"./client\";\n\nexport async function prices(city: string, days = 7) {\n  const rows = await client.get<Price[]>(`/v1/cities/\${encodeURIComponent(city)}/prices?days=\${days}`);\n  if (rows.length === 0) throw new Error(\"No prices for \" + city);\n  return rows.sort((a, b) => b.at - a.at);\n}\n```", "It throws when a city has none, so catch that on the page.")
    mapOf(
        "two" to said("What does each plan cost?", "Two of them fit what you need.", "Per month:", table(listOf("Plan", "Price"), listOf("Starter", "€9"), listOf("Family", "€14.50"), listOf("Studio", "€120")), "I'd take Family."),
        "four" to four, "largest" to four, "seven" to seven, "sevenend" to seven, "words" to words, "wordsend" to words, "thirty" to thirty, "thirtymiddle" to thirty,
        "writing" to said(trains, "All of these run on Friday.", SEVEN.substringBefore("| 15:48")),
        "card" to said("Show the prices in a card", "Here they are.", "```openui-lang\nroot = Card([title, prices])\ntitle = CardHeader(\"Rooms\", \"Two nights\")\nprices = Table([\"Room\", \"Nights\", \"Total\"], [[\"Garden\", 2, 320], [\"Sea view\", 2, 380], [\"Attic\", 2, 95.5]])\n```"),
        "session" to said("Where is the agent with the settings?", "Here it is:", block("""{"type":"session","id":"c2","title":"Settings page"}""")),
        "sessions" to sessions, "sessionslargest" to sessions,
        "codelinks" to said("What does the extra usage cost?", "## Extra paid usage\n\n- Default: 50 credits a minute\n- Fastest: 500 credits a minute", "Both are on [their price page](https://example.org/prices), which I read today.",
            table(listOf("Plan", "A week", "Read more"), listOf("Pro", "5 h", "[Pro plan](https://example.org/pro)"), listOf("Business", "10 h", "[Business plan](https://example.org/business)"))),
        "codeshort" to said("What's the JSON you used for that?", "It's this one:", "```json\n{\n  \"question\": \"Which theme?\",\n  \"many\": false,\n  \"options\": [\n    \"Plain\",\n    \"Soft pastel\",\n    \"Classic\"\n  ]\n}\n```", "Same picker as before."),
        "codelong" to code, "codelargest" to code,
        "codesteps" to said("How do I start the site here?", "Three steps:", "1. Get the packages:\n\n   ```sh\n   bun install\n   ```\n\n2. Start it:\n\n   ```sh\n   PORT=4000 bun run dev --open\n   ```\n\n3. Open the page it names."),
        "sessiongone" to said("Open last week's session", "It was this one:", block("""{"type":"session","id":"c99","title":"Release notes for October"}""")),
    )
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class BotTableTest {
    @get:Rule val compose = createAndroidComposeRule<androidx.activity.ComponentActivity>()

    private val cases = JSONObject(generateSequence(File(System.getProperty("user.dir")!!).absoluteFile) { it.parentFile }
        .map { File(it, "plugins/moss/plugins/conversation/bubble-cases.json") }.first { it.isFile }.readText())
    private fun JSONArray.objects() = List(length()) { getJSONObject(it) }
    private fun JSONArray.words() = List(length()) { getString(it) }
    private fun words(cell: List<MdInline>) = cell.joinToString("") { it.text }
    /** The answer as it stands: the words of its bubbles, and its tables. */
    private fun drawn(text: String): Pair<List<String>, List<MdBlock.Table>> {
        val pieces = replyPieces(MarkdownParser.segments(text)) ?: listOf(ReplyPiece.Words(MarkdownParser.parse(MarkdownTables.whole(text), tables = true)))
        return pieces.filterIsInstance<ReplyPiece.Words>().map { MarkdownParser.plainText(it.blocks) } to pieces.filterIsInstance<ReplyPiece.Table>().map { it.table }
    }

    @Test fun aTableReadsAsOnTheDesktop() {
        val tables = cases.getJSONArray("tables").objects()
        assertTrue(tables.size > 5)
        for (case in tables) {
            val name = case.getString("name")
            val table = drawn(case.getString("text")).second.single()
            assertEquals(name, case.getJSONArray("head").words(), table.head.map(::words))
            assertEquals(name, case.getJSONArray("rows").let { all -> List(all.length()) { all.getJSONArray(it).words() } }, table.rows.map { it.map(::words) })
            assertEquals(name, case.getJSONArray("align").words(), MarkdownTables.ends(table.rows.map { it.map(::words) }, table.ends).map { it.name.lowercase() })
        }
    }

    @Test fun aTableBeingWrittenShowsNoBars() {
        for (case in cases.getJSONArray("writing").objects()) {
            val text = case.getString("text")
            val (said, tables) = drawn(text)
            assertEquals(text, case.getString("words"), said.joinToString("\n"))
            assertEquals(text, if (case.isNull("head")) emptyList() else listOf(case.getJSONArray("head").words()), tables.map { it.head.map(::words) })
        }
        val lead = "Three trains go there.\n\nAll of them are direct:\n\n"
        val whole = lead + "| Train | Leaves | Price |\n|:------|---:|---|\n| **Early** | 8:05 | €24 |\n| Late | 12:05 | €19 |"
        for (n in lead.length..whole.length) {
            val (said, tables) = drawn(whole.take(n))
            assertEquals("what stands above it stays", listOf("Three trains go there.", "All of them are direct:"), said)
            assertFalse(whole.take(n), tables.any { t -> (t.head + t.rows.flatten()).any { words(it).contains('|') || words(it).contains("--") } })
        }
        for (text in listOf("Say `a | b`.", "| one line |\n\nand more", "```\n| a | b |", "a\n---", "x | y", "")) assertEquals(text, MarkdownTables.whole(text))
    }

    /** An answer that is still one bubble of words, its table only begun. */
    @Test fun aTablesFirstBarIsNeverDrawn() {
        compose.setContent { MossTheme { MarkdownText("The fares:\n|", tables = true) } }
        compose.onNodeWithText("The fares:").assertExists()
        assertEquals(0, compose.onAllNodes(androidx.compose.ui.test.hasText("|", substring = true), useUnmergedTree = true).fetchSemanticsNodes().size)
    }

    @Test fun aCodingSessionDrawsAnAccessibleGridAndKeepsTheOriginalForCopy() {
        val text = "The fares:\n\n| Train | Price |\n|---|---|\n| Early | 20 |"
        compose.setContent { MossTheme { MarkdownText(text, across = true, speaker = "Agent") } }
        compose.onNodeWithTag("code-table", useUnmergedTree = true).assertExists()
        compose.onNode(hasContentDescription("Table: Train, Price")).assertExists()
        compose.onNode(hasContentDescription("Train: Early. Price: 20")).assertExists()
        assertTrue(compose.onAllNodesWithTag("table", useUnmergedTree = true).fetchSemanticsNodes().isEmpty())
        assertEquals(0, compose.onAllNodes(androidx.compose.ui.test.hasText("|", substring = true), useUnmergedTree = true).fetchSemanticsNodes().size)
        assertTrue(MarkdownTables.page(text)!!.contains("<td>Early</td><td>20</td>"))
        // Plain Markdown outside a reply still opts in explicitly.
        assertEquals(listOf("The fares:", "| Train | Price |\n|---|---|\n| Early | 20 |"), MarkdownParser.parse(text).map { MarkdownParser.plainText(listOf(it)) })
    }

    @Test fun aPartialRowDoesNotResizeTheEarlierOnes() {
        val stable = "| Page | Before | Now |\n|---|---|---|\n| Orders | 2.4 s | 0.6 s |"
        val next = "| Checkout | 1.1 s | 1.0 s |"
        for (n in 1 until next.length) assertEquals(stable, MarkdownTables.writing(stable + "\n" + next.take(n)))
        assertEquals(stable + "\n" + next, MarkdownTables.writing(stable + "\n" + next))
        val code = "~~~" + "\n" + stable + "\n| raw"
        assertEquals(code, MarkdownTables.writing(code))
        assertEquals("Above", MarkdownTables.writing("Above\n|"))
        val heads = MarkdownParser.parse(MarkdownTables.writing("| A | B |\n|---|:"), tables = true)
        assertTrue(heads.single() is MdBlock.Table)
    }

    @Test fun codeKeepsItsOwnHeaderAndMovesTheWideTableOnly() {
        val message = tablePages.getValue("seven").last().copy(role = MessageRole.agent)
        var replies = 0
        compose.setContent { MossTheme { Column(Modifier.width(320.dp)) { MessageActions(message, { replies++ }) {
            MarkdownText(message.text, across = true)
        } } } }
        val table = compose.onNodeWithTag("code-table", useUnmergedTree = true)
        fun x() = compose.onAllNodesWithTag("table-row", useUnmergedTree = true)[0].fetchSemanticsNode().positionInRoot.x
        val before = x()
        table.performTouchInput { swipeLeft() }
        compose.waitForIdle()
        assertTrue(x() < before - 40)
        assertEquals(0, replies)
        val heads = KeptHeads().apply { limit = 100f; top = 40f; height = 180; this.heads = 44 }
        assertEquals(60f, heads.down, 0.1f)
        heads.top = -200f
        assertEquals(136f, heads.down, 0.1f)
    }

    @Test fun columnsAreAsWideAsWhatIsInThemAndGiveWayByTheirWords() {
        fun widths(natural: List<Float>, word: List<Float>, numbers: List<Boolean>, room: Float) = MarkdownTables.widths(natural, word, numbers, room, 8f)
        assertEquals("where there is room", listOf(60f, 40f), widths(listOf(60f, 40f), listOf(60f, 40f), listOf(false, true), 300f))
        val shared = widths(listOf(80f, 600f, 40f), listOf(80f, 90f, 40f), listOf(false, false, true), 320f)
        assertEquals("the room is used", 320f, shared.sum(), .5f)
        assertEquals("a number never wraps", 40f, shared[2])
        assertTrue("whole words", shared[0] >= 80f && shared[1] >= 90f)
        val close = widths(listOf(85f, 45f, 60f, 100f), listOf(70f, 45f, 60f, 55f), listOf(false, true, true, false), 260f)
        assertEquals("close to fitting, it fits", 260f, close.sum(), .5f)
        assertEquals("and what a row is about stays on its line", 85f, close[0])
        val wide = widths(listOf(200f, 300f, 300f, 60f), listOf(90f, 120f, 180f, 60f), listOf(false, false, false, true), 320f)
        assertTrue("wider than the room", wide.sum() > 320f)
        assertTrue("the first column leaves the others most of it", wide[0] <= 320f * .42f + .5f)
        assertTrue(wide[1] >= 120f && wide[2] >= 180f && wide[3] == 60f)
        val beside = MarkdownTables.widths(listOf(300f, 900f, 170f, 60f), listOf(150f, 200f, 90f, 60f), listOf(false, false, false, true), 260f, 8f, 320f, 26f)
        assertTrue("a whole column of words is seen beside the first", beside[0] + 26f + maxOf(beside[1], beside[2]) <= 320.5f)
    }

    /** Its edge never falls between two columns where a little room more or less lets it cut one. */
    @Test fun aWideTableShowsThatThereIsMore() {
        val gaps = listOf(10f, 9f, 11f, 8f, 12f, 7f, 13f, 14f, 15f)
        assertEquals("it cuts one as it is", 10f, MarkdownTables.gap(listOf(100f, 100f, 100f, 100f), 330f, 16f, gaps, 34f))
        val widths = listOf(103f, 43f, 45f, 56f, 57f, 56f, 50f)
        val gap = MarkdownTables.gap(widths, 352f, 16f, gaps, 34f)
        assertNotEquals(10f, gap)
        var x = 16f; var cut = false
        for (w in widths) { if (x <= 352f - 34f && x + w > 352f) cut = true; x += w + 2 * gap }
        assertTrue("$gap", cut)
    }

    private fun show(text: String, scale: Float = 1f, dark: Boolean = false) = compose.setContent {
        CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, scale)) {
            MossTheme(dark) { Column(Modifier.width(368.dp)) { drawn(text).second.forEach { TableBubble(it) } } }
        }
    }
    private fun width() = with(compose.density) { compose.onNodeWithTag("table", useUnmergedTree = true).fetchSemanticsNode().size.width.toDp() }

    @Test fun aSmallTableIsAsWideAsItIsAndAWideOneMovesInsideItsBubble() {
        show(tablePages.getValue("two").last().text)
        assertTrue("${width()}", width() < 240.dp)
    }

    @Test fun aWideTableNeverWidensTheConversationAndItsFirstColumnStays() {
        show(tablePages.getValue("seven").last().text)
        assertTrue("${width()}", width() <= 368.dp)
        val row = { compose.onAllNodesWithTag("table-row", useUnmergedTree = true)[0].fetchSemanticsNode() }
        assertTrue("more than the bubble holds", row().size.width > with(compose.density) { 368.dp.toPx() })
        val before = row().positionInRoot.x
        repeat(3) { compose.onNodeWithTag("table", useUnmergedTree = true).performTouchInput { swipeLeft() }; compose.waitForIdle() }
        assertTrue("it moved", row().positionInRoot.x < before - 100)
    }

    /** A swipe over a wide table moves the table; it never begins a reply to the message. */
    @Test fun movingATableIsNoReply() {
        val message = tablePages.getValue("seven").last()
        var replies = 0
        compose.setContent { MossTheme { Column(Modifier.width(368.dp)) { MessageActions(message, { replies++ }) { drawn(message.text).second.forEach { TableBubble(it) } } } } }
        compose.onNodeWithTag("table", useUnmergedTree = true).performTouchInput { swipeLeft() }
        compose.waitForIdle()
        assertEquals(0, replies)
    }

    @Test fun aRowIsReadWithItsHeadsAndItsLinksOpen() {
        show("| Name | Note | Size |\n|---|---|---|\n| One | [the notes](https://example.org/n) |  |\n| Two | `run` | 4 GB |")
        val rows = compose.onAllNodesWithTag("table-row", useUnmergedTree = true).fetchSemanticsNodes()
        assertEquals(listOf("Name: One. Note: the notes", "Name: Two. Note: run. Size: 4 GB"), rows.map { it.config[SemanticsProperties.ContentDescription].single() })
        assertEquals(listOf("Open example.org"), rows[0].config[SemanticsActions.CustomActions].map { it.label })
        compose.onNode(hasContentDescription("Table: Name, Note, Size"), useUnmergedTree = true).assertExists()
    }

    @Test fun theLargestTextSetsARowAsAListOfItsOwn() {
        show(FOUR, scale = 2f)
        val rows = compose.onAllNodesWithTag("table-row", useUnmergedTree = true).fetchSemanticsNodes()
        assertEquals(3, rows.size)
        assertEquals("Model: Ember 2. Coding: 82.4%. Reasoning: 91%. Price: $3", rows[0].config[SemanticsProperties.ContentDescription].single())
        assertTrue("one under the other, in the bubble", rows.all { it.size.width <= with(compose.density) { 368.dp.toPx() } } && rows[1].positionInRoot.y >= rows[0].positionInRoot.y + rows[0].size.height)
    }

    @Test fun aCopiedAnswerIsStillATable() {
        val page = MarkdownTables.page("The **fares**:\n\n| Train | Price |\n|---|---|\n| <Early> | [20](https://example.org) |\n\n- one\n- two")
        assertEquals("<p>The <strong>fares</strong>:</p><table><thead><tr><th>Train</th><th>Price</th></tr></thead><tbody><tr><td>&lt;Early&gt;</td><td><a href=\"https://example.org\">20</a></td></tr></tbody></table><ul><li><p>one</p></li><li><p>two</p></li></ul>", page)
        assertNull("words are enough without one", MarkdownTables.page("Just **words**."))
    }

    private fun ratio(a: Color, b: Color) = (maxOf(a.luminance(), b.luminance()) + 0.05f) / (minOf(a.luminance(), b.luminance()) + 0.05f)

    @Test fun theQuietWordsAreReadAndARimIsSeenOnTheBubblesGround() {
        val seen = mutableListOf<Triple<Color, Color, Color>>()
        compose.setContent { for (dark in listOf(false, true)) MossTheme(dark) { seen.add(Triple(MossTheme.colors.text, MossTheme.colors.botBubble, MossTheme.colors.background)) } }
        compose.waitForIdle()
        for ((ink, bubble, page) in seen) {
            assertTrue(ratio(ink.copy(alpha = TABLE_HEAD).compositeOver(bubble), bubble) >= 4.5f && ratio(ink.copy(alpha = SESSION_LINE).compositeOver(bubble), bubble) >= 4.5f)
            val rim = ink.copy(alpha = RIM_STRENGTH).compositeOver(bubble)
            assertTrue("a step from the block and from the page", abs(rim.red - bubble.red) > .08f && abs(rim.red - page.red) > .08f)
        }
    }

    private fun sessions(client: FakeEngineClient, page: String, open: suspend (String) -> Boolean = { true }) {
        val part = basicPart(tablePages.getValue(page).last().text.substringAfter("```moss-bot\n").substringBefore("\n```"))!!
        val known = SessionsListModel(client)
        compose.setContent {
            CompositionLocalProvider(LocalLinkedSessions provides known, LocalOpenSession provides open) {
                MossTheme { KeepSessions(tablePages.getValue(page), known); Box(Modifier.width(368.dp)) { SessionBlocks(part.rows) } }
            }
        }
        compose.waitUntil(5_000) { known.loaded }
        compose.waitForIdle()
    }

    @Test fun eachSessionIsABlockWithItsNameAndWhatItDoesAndNeverItsId() {
        val opened = mutableListOf<String>()
        sessions(FakeEngineClient(FakeEngineClient.Scenario.quiet), "sessions") { opened.add(it) }
        val blocks = compose.onAllNodesWithTag("session-block").fetchSemanticsNodes()
        assertEquals(3, blocks.size)
        assertEquals("all of one width and one height", 1, blocks.map { it.size }.toSet().size)
        val words = blocks.map { it.config.getOrNull(SemanticsProperties.Text).orEmpty().map { t -> t.text } }
        val rows = SampleData.sessions.associateBy { it.id }
        assertEquals(listOf("c3", "c2", "c4").map { rows.getValue(it).title }, words.map { it.first() })
        for ((id, said) in listOf("c3", "c2", "c4").zip(words)) assertEquals(listOfNotNull(rows.getValue(id).computer, rows.getValue(id).word).joinToString(" · "), said.drop(1).joinToString(""))
        compose.onNodeWithText(rows.getValue("c2").title!!).performClick()
        compose.waitForIdle()
        assertEquals(listOf("c2"), opened)
    }

    @Test fun oneThatIsGoneAndOneThatCantBeReachedSaySo() {
        sessions(FakeEngineClient(FakeEngineClient.Scenario.quiet), "sessiongone")
        compose.onNodeWithText("Release notes for October").assertExists()
        compose.onNodeWithText("Can’t be found.").assertExists()
    }

    @Test fun withoutTheLinkASessionSaysItCantBeReached() {
        sessions(FakeEngineClient(FakeEngineClient.Scenario.unreachable), "session")
        compose.onNodeWithText("Can’t be reached.").assertExists()
    }

    @Test fun onlyABotsConversationKeepsTheSessionsItPointsTo() {
        val client = FakeEngineClient(FakeEngineClient.Scenario.quiet)
        assertNotNull(ConversationModel(ConversationModel.Source.OfBot(SampleData.bots.first()), client).linkedSessions)
        assertNull(ConversationModel(ConversationModel.Source.OfSession(SampleData.sessions.first()), client).linkedSessions)
    }
}
