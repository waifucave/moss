package com.waifucave.moss.phone

import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.CHOICE_FILL
import com.waifucave.moss.phone.ui.CHOICE_TAKEN
import com.waifucave.moss.phone.ui.CHOICE_WAITS
import com.waifucave.moss.phone.ui.Choices
import com.waifucave.moss.phone.ui.MarkdownParser
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.ReplyPiece
import com.waifucave.moss.phone.ui.inReply
import com.waifucave.moss.phone.ui.replyPieces
import com.waifucave.moss.phone.ui.said
import com.waifucave.moss.phone.ui.basicPart
import com.waifucave.moss.phone.vm.ConversationModel
import kotlin.math.abs
import kotlinx.coroutines.test.runTest
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File

internal val basicSamples = mapOf(
    "choices" to ("When could we meet tomorrow?" to """{"type":"choices","items":["Before lunch","After 3 pm","Friday instead"]}"""),
    "links" to ("Where can I read about the train and metro?" to """{"type":"links","items":[{"title":"National rail","caption":"Routes and tickets","url":"https://www.cp.pt/"},{"title":"Lisbon Metro","caption":"Lines and service updates","url":"https://www.metrolisboa.pt/"}]}"""),
    "session" to ("Open the session for the settings changes." to """{"type":"session","id":"c2","title":"Move the settings page"}"""),
    "photos" to ("Show me the two app icons." to """{"type":"photos","items":[{"file":1,"title":"MOSS","caption":"The gold ball on a light tile"},{"file":2,"title":"MOSS Code","caption":"The faceted gem on a dark tile"}]}"""),
    "map" to ("Show me a few stops for a walk in Lisbon." to """{"type":"map","items":[{"title":"Rossio","caption":"Start at the fountain","lat":38.7139,"lon":-9.1394},{"title":"Santa Catarina","caption":"Stop at the viewpoint","lat":38.7093,"lon":-9.1474},{"title":"Praça do Comércio","caption":"Finish by the river","lat":38.7075,"lon":-9.1365}]}"""),
)

private fun fenced(json: String) = "```moss-bot\n$json\n```"

/** An answer of three paragraphs, one with a list and one with a table. */
private val DINNER = arrayOf("Egg fried rice. It takes ten minutes and one pan, and cold rice from yesterday works even better than fresh.",
    "Beat two eggs, scramble them quickly in a hot pan and take them out. Fry the rice with a little oil until it starts to jump, then add the eggs back with soy sauce and a spring onion.",
    "Want me to turn it into a shopping list?")
private val SHOPPING = arrayOf("Not much, and you may have most of it at home.", "For two people:\n\n- 300 g cooked rice\n- 3 eggs\n- 2 spring onions\n- Soy sauce", "Shall I add the onions to your list?")
private val TRAINS = arrayOf("There are three good ones.", "All of them are direct:\n\n| Leaves | Arrives | Price |\n|---|---|---|\n| 8:05 | 11:10 | €24 |\n| 9:35 | 12:40 | €31 |\n| 12:05 | 15:10 | €19 |", "I'd take the one at 9:35: you arrive before lunch.")

/** A report of four short paragraphs, one with line breaks and one with a list; another message right after it; a reply to the report, a reaction on its
 *  second bubble. The iPhone's and the desktop's own pictures show the same. */
private val REPORT: List<ChatMessage> = run {
    val report = "Your site runs at the new place now. Two things didn't come along.\n\nThey are still at the old host:\nthe guestbook\nthe mailing list\n\nTo bring them over I need:\n\n- your password there\n- a yes to 12 euros a month\n\nCan you sign in there today?"
    val yes = "Yes, tonight after eight."
    listOf(ChatMessage("report-1", MessageRole.user, "How is the move of the club's website going?", SampleData.now - 400_000),
        ChatMessage("report-2", MessageRole.bot, report, SampleData.now - 320_000, reactions = mapOf("1" to "\uD83D\uDC4D")),
        ChatMessage("report-3", MessageRole.bot, "The old site stays up until Friday, so nobody notices anything.", SampleData.now - 300_000),
        ChatMessage("report-4", MessageRole.user, yes, SampleData.now - 200_000).answers(ReplyLink("report-2", "report-2", ReplyLink.Said(false, report), HeldBubble("3", "Can you sign in there today?"))),
        ChatMessage("report-5", MessageRole.bot, "Good. I'll remind you at eight.", SampleData.now - 100_000).answers(ReplyLink("report-4", "report-2", ReplyLink.Said(true, yes))))
}

/** Messages with words and components in them, a choice of two lines, and the person's answers to a bot's questions. */
internal val chatPages: Map<String, List<ChatMessage>> = run {
    fun said(question: String, vararg pieces: String) = listOf(
        ChatMessage("s_alpha#1", MessageRole.user, question, SampleData.now - 90000),
        ChatMessage("s_alpha#2", MessageRole.bot, pieces.joinToString("\n\n"), SampleData.now - 60000))
    val folder = "Which folder should I use?"
    val task = "What should the agent do once it is running?"
    val options = said("Start OpenCode on ember for me", "Should I start it on OpenCode's default model, or do you know the exact model ID for ember?",
        fenced("""{"type":"choices","items":["Start with the default model","I'll give the exact model ID"]}"""))
    val five = said("What should we cook on Friday?", "What are you in the mood for?",
        fenced("""{"type":"choices","items":["Something quick","Vegetable curry with rice, and enough left over for lunch on Saturday","Soup","Pizza from the oven","Surprise me"]}"""))
    mapOf(
        // A bot's choice: two options; five, one of them long; the one the person took; one under the finger.
        "two" to options, "held" to options, "five" to five,
        "taken" to five + listOf(ChatMessage("s_alpha#3", MessageRole.user, "Pizza from the oven", SampleData.now - 40000),
            ChatMessage("s_alpha#4", MessageRole.bot, "Good. I'll put flour and mozzarella on the list.", SampleData.now - 20000)),
        "long" to said("What should we cook on Friday?", fenced("""{"type":"choices","items":["Something quick","Vegetable curry with rice, and enough left for lunch","Surprise me"]}""")),
        "mood" to said("Are you a good cook",
            "Ha, I'm named Cook, but I don't have hands or a stove, so I can't claim any kitchen skills of my own. I can help with the thinking side of it, though: recipes, meal plans, substitutions, scaling quantities, timing a big dinner, or working out what to make from what's in your fridge.",
            "What are you in the mood for?",
            fenced("""{"type":"choices","items":["Dinner idea","Use my leftovers","Meal plan","Baking help"]}""")),
        "forms" to said("Can you show all the moss-bot stuff you have",
            "Here are the five forms I can use. I've shown the three I can demo right now.",
            "**1. Choices.** Tap a button and it sends those exact words.",
            fenced("""{"type":"choices","items":["Morning","Afternoon","Evening"]}"""),
            "**2. Links.** Tap to open a real public web page.",
            fenced("""{"type":"links","items":[{"title":"Serious Eats","caption":"Recipes and kitchen science","url":"https://www.seriouseats.com/"},{"title":"BBC Good Food","caption":"Everyday recipes","url":"https://www.bbcgoodfood.com/"}]}"""),
            "**3. Map.** Pins for places I know.",
            fenced("""{"type":"map","items":[{"title":"Mercato Centrale","caption":"Florence","lat":43.7765,"lon":11.2532},{"title":"Borough Market","caption":"London","lat":51.5055,"lon":-0.091}]}"""),
            "Photos and a coding session are the other two: I need a picture or a session to show them."),
        "paragraphs" to said("What can I cook with eggs and rice?", *DINNER),
        // One conversation, drawn as it stands, with its second bubble held and with the thread its reply opens.
        "report" to REPORT, "reportheld" to REPORT, "reportthread" to REPORT,
        "list" to said("What do I need for it?", *SHOPPING),
        "table" to said("Which train should I take on Friday?", *TRAINS),
        "answers" to listOf(
            ChatMessage("s_alpha#1", MessageRole.user, "Start an agent for me", SampleData.now - 90000),
            ChatMessage("s_alpha#2", MessageRole.user, QuestionAnswer.words(listOf(QuestionAnswer(folder, "Delta"), QuestionAnswer(task, "Anything"))), SampleData.now - 80000,
                answersQuestion = "q1", answersQuestionText = folder, answers = listOf(QuestionAnswer(folder, "Delta"), QuestionAnswer(task, "Anything"))),
            ChatMessage("s_alpha#3", MessageRole.bot, "Which model should it run on?", SampleData.now - 70000),
            ChatMessage("s_alpha#4", MessageRole.user, "The usual one", SampleData.now - 60000, answersQuestion = "q2", answersQuestionText = "Which model?", answers = listOf(QuestionAnswer("Which model?", "The usual one"))),
            ChatMessage("s_alpha#5", MessageRole.user, "Skipped", SampleData.now - 50000, answersQuestion = "q3", answersQuestionText = "Should I tell you when it is done?", answers = listOf(QuestionAnswer("Should I tell you when it is done?", "Skipped")))),
    )
}

internal fun basicMessages(key: String): List<ChatMessage> {
    chatPages[key]?.let { return it }
    photoRowPages[key]?.let { return it() }
    val (question, program) = basicSamples.getValue(key)
    val files = if (key == "photos") listOf("moss", "desktop").mapIndexed { i, app ->
        val file = generateSequence(File(System.getProperty("user.dir")!!).absoluteFile) { it.parentFile }
            .map { File(it, "apps/$app/build/icons/256x256.png") }.first { it.isFile }
        ChatReplyFile(i+1, app, true, "ok", preview = android.util.Base64.encodeToString(file.readBytes(), android.util.Base64.NO_WRAP))
    } else emptyList()
    return listOf(
        ChatMessage("s_alpha#1", MessageRole.user, question, SampleData.now - 90000),
        ChatMessage("s_alpha#2", MessageRole.bot, "```moss-bot\n$program\n```", SampleData.now - 60000, files = files)
    )
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class BasicReplyTest {
    @Test fun onlyTheSmallBotSetIsAccepted() {
        for ((key, input) in basicSamples) {
            assertEquals(key, basicPart(input.second)?.type)
            val block = MarkdownParser.segments(basicMessages(key).last().text).single() as MarkdownParser.Segment.Visual
            assertTrue(block.botPart)
        }
        assertNull(basicPart("""{"type":"chart","items":[1]}"""))
        assertNull(basicPart("""{"type":"photos","items":[{"file":0}]}"""))
    }

    /** One session, as ever; several with `more` after the first; a plain list; each once. */
    @Test fun aBlockPointsToOneSessionOrSeveral() {
        fun read(json: String) = basicPart(json)?.rows?.map { it.session + ":" + it.title }
        assertEquals(listOf("c1:Settings"), read("""{"type":"session","id":"c1","title":"Settings"}"""))
        assertEquals(listOf("c1:Settings", "c2:Site"), read("""{"type":"session","id":"c1","title":"Settings","more":[{"id":"c2","title":"Site"},{"id":"c1","title":"Again"}]}"""))
        assertEquals(listOf("c1:Settings", "c2:Site"), read("""{"type":"session","items":[{"id":"c1","title":"Settings"},{"id":"c2","title":"Site"}]}"""))
        for (bad in listOf("""{"type":"session"}""", """{"type":"session","id":"a b","title":"x"}""", """{"type":"session","id":"c1","title":"x","more":"c2"}""",
            """{"type":"session","id":"c1","title":"x","more":[{"id":"c2"}]}""", """{"type":"session","items":[]}""")) assertNull(bad, basicPart(bad))
    }

    /** The pieces as they stand: a bubble's words, or a component's kind in brackets. */
    private fun pieces(text: String) = replyPieces(MarkdownParser.segments(text))?.map {
        when (it) {
            is ReplyPiece.Words -> MarkdownParser.plainText(it.blocks).replace("\n", " ")
            is ReplyPiece.Table -> MarkdownParser.plainText(listOf(it.table)).replace("\n", " ")
            is ReplyPiece.Code -> it.code.text.replace("\n", " ")
            is ReplyPiece.Mixed -> "mixed"
            is ReplyPiece.Part -> "[${it.part.type}]"
        }
    }

    @Test fun aBotsWordsStandInBubblesAndItsComponentsBetweenThem() {
        val picks = fenced("""{"type":"choices","items":["Dinner idea","Meal plan"]}""")
        val links = fenced("""{"type":"links","items":[{"title":"Recipes","url":"https://example.org/"}]}""")
        assertEquals(listOf("I can help with recipes.", "What are you in the mood for?", "[choices]"), pieces("I can help with recipes.\n\nWhat are you in the mood for?\n\n$picks"))
        assertEquals(listOf("Here are the forms.", "1. Choices. Tap one.", "[choices]", "2. Links. Tap to open.", "[links]", "That's all.", "Ask for more."),
            pieces("Here are the forms.\n\n**1. Choices.** Tap one.\n\n$picks\n\n**2. Links.** Tap to open.\n\n$links\n\nThat's all.\n\nAsk for more."))
        assertEquals("no empty bubble", listOf("[choices]", "[links]"), pieces("$picks\n\n$links"))
        assertEquals("a list stays whole with its text", 2, pieces("Two ideas:\n\n- Soup\n- Rice\n\n$picks")!!.size)
        assertEquals("each paragraph a bubble", listOf("One.", "Two."), pieces("One.\n\nTwo."))
        assertNull("one bubble", pieces("One."))
        assertNull("a malformed block is words in the bubble", pieces("Pick one.\n\n" + fenced("""{"type":"choices","items":[]}""")))
    }

    /** A blank line begins a bubble; a single line break stays one inside it. */
    @Test fun aSingleLineBreakStaysInsideTheBubble() {
        assertEquals(listOf("Name: Luna\nPlace: Porto", "Shall I book it?"), replyPieces(MarkdownParser.segments("Name: **Luna**\nPlace: Porto\n\nShall I book it?"))?.map { it.said })
        assertNull("one bubble", replyPieces(MarkdownParser.segments("Name: Luna\nPlace: Porto")))
    }

    /** What a reply to one bubble names it by: its words, a table and a map with what they are first. */
    @Test fun aBubbleNamesItselfInAReply() {
        val map = fenced("""{"type":"map","items":[{"title":"Mercato Centrale","lat":43.7,"lon":11.2},{"title":"Borough Market","lat":51.5,"lon":-0.1}]}""")
        assertEquals(listOf("Which train?", "Table: Leaves, Price\n8:05, 24", "Map: Mercato Centrale, Borough Market"),
            replyPieces(MarkdownParser.segments("Which **train**?\n\n| Leaves | Price |\n|---|---|\n| 8:05 | 24 |\n\n$map"))?.map { it.inReply })
    }

    /** The table every surface keeps (bubble-cases.json): the same bubbles on the desktop, the iPhone and here. */
    @Test fun anAnswersBubblesAreTheSharedTables() {
        val file = generateSequence(File(System.getProperty("user.dir")!!).absoluteFile) { it.parentFile }
            .map { File(it, "plugins/moss/plugins/conversation/bubble-cases.json") }.first { it.isFile }
        val table = JSONObject(file.readText()).getJSONArray("cases")
        val cases = List(table.length()) { table.getJSONObject(it) }
        assertTrue(cases.size > 10)
        fun strings(case: JSONObject, key: String) = case.getJSONArray(key).let { all -> List(all.length()) { all.getString(it) } }
        // Letters and figures, without a numbered list's marks.
        fun letters(s: String) = s.replace(Regex("(?m)^\\d+\\. "), "").filter(Char::isLetterOrDigit)
        for (case in cases) {
            val text = strings(case, "parts").joinToString("\n\n")
            val drawn = replyPieces(MarkdownParser.segments(text)) ?: listOf(ReplyPiece.Words(MarkdownParser.parse(text)))
            assertEquals(case.getString("name"), strings(case, "bubbles").map(::letters),
                drawn.map { when (it) { is ReplyPiece.Words -> letters(MarkdownParser.plainText(it.blocks)); is ReplyPiece.Table -> letters(MarkdownParser.plainText(listOf(it.table))); is ReplyPiece.Code -> letters(it.code.text); else -> "choices" } })
        }
    }

    @Test fun aLinkCanOnlyOpenAnExistingCodingSession() = runTest {
        val client = FakeEngineClient(FakeEngineClient.Scenario.quiet)
        val model = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots.first()), client)
        assertEquals("c2", model.linkedConversation("c2")?.currentSession?.id)
        assertNull(model.linkedConversation("no-such-session"))
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class BasicReplyActionsTest {
    @get:org.junit.Rule val compose = createAndroidComposeRule<androidx.activity.ComponentActivity>()

    /** The options stand one under the other, all as wide as the widest, and a long one keeps the height its lines need. */
    @org.robolectric.annotation.GraphicsMode(org.robolectric.annotation.GraphicsMode.Mode.NATIVE)
    @Test fun theOptionsAreOneColumnOfOneWidth() {
        val words = listOf("Before lunch", "Soup", "Vegetable curry with rice, and enough left for lunch")
        val picked = mutableListOf<String>()
        compose.setContent { MossTheme { Column(Modifier.width(300.dp)) { Choices(words, "Soup", true) { picked.add(it) } } } }
        val rows = words.map { compose.onNode(androidx.compose.ui.test.hasText(it) and androidx.compose.ui.test.hasClickAction()) }
        val places = rows.map { it.fetchSemanticsNode().boundsInRoot }
        assertEquals(1, places.map { it.left to it.right }.toSet().size)
        assertTrue(places[0].bottom < places[1].top && places[1].bottom < places[2].top)
        assertTrue("two lines", places[2].height > places[1].height * 1.3f)
        assertTrue("at least 44 dp to press", places.all { it.height >= with(compose.density) { 44.dp.toPx() } - 1 })
        rows[1].assertIsSelected()
        rows[0].performClick()
        assertEquals(listOf("Before lunch"), picked)
    }

    /** A bubble ends where its words do: words over several lines and a list take the room of their longest line, on the iPhone and the desktop too. */
    @org.robolectric.annotation.GraphicsMode(org.robolectric.annotation.GraphicsMode.Mode.NATIVE)
    @Test fun wordsAndAListAreAsWideAsTheirLongestLine() {
        val sizes = mutableMapOf<String, Int>()
        @androidx.compose.runtime.Composable fun drawn(name: String, text: String) = com.waifucave.moss.phone.ui.MarkdownBlocks(MarkdownParser.parse(text), Modifier.onSizeChanged { sizes[name] = it.width }, bubble = true)
        compose.setContent { MossTheme { Column(Modifier.width(300.dp)) {
            drawn("line", "They are still at"); drawn("lines", "They are still at\nold")
            drawn("wraps", "word ".repeat(20) + "incomprehensibilities " + "word ".repeat(20))
            drawn("list", "I need:\n\n- a yes\n- your word")
        } } }
        compose.waitForIdle()
        val all = with(compose.density) { 300.dp.roundToPx() }
        assertTrue("$sizes", sizes.getValue("lines") in sizes.getValue("line") - 2..sizes.getValue("line") + 2)
        assertTrue("$sizes of $all", sizes.getValue("wraps") in all / 2 until all)
        assertTrue("$sizes of $all", sizes.getValue("list") < all * 2 / 3)
    }

    /** The words hold 4.5 to 1 on every ground they stand on: an option that waits, one that is pressed or was taken, and one that
     *  can't be pressed now. An option is told from the bubble's ground, and a taken one from the others. */
    @Test fun anOptionsWordsAreReadOnItsGround() {
        val seen = mutableListOf<Triple<String, Color, Color>>()
        compose.setContent { for (dark in listOf(false, true)) MossTheme(dark) { seen.add(Triple("dark $dark", MossTheme.colors.text, MossTheme.colors.botBubble)) } }
        compose.waitForIdle()
        fun ratio(a: Color, b: Color) = (maxOf(a.luminance(), b.luminance()) + 0.05f) / (minOf(a.luminance(), b.luminance()) + 0.05f)
        assertEquals(2, seen.size)
        for ((name, ink, bubble) in seen) {
            val option = ink.copy(alpha = CHOICE_FILL).compositeOver(bubble)
            val taken = ink.copy(alpha = CHOICE_TAKEN).compositeOver(bubble)
            assertTrue(name, ratio(ink, option) >= 4.5f && ratio(ink, taken) >= 4.5f)
            assertTrue(name, ratio(ink.copy(alpha = CHOICE_WAITS).compositeOver(option), option) >= 4.5f)
            assertTrue(name, abs(option.red - bubble.red) > .05f && abs(taken.red - option.red) > .05f)
        }
    }

    @Test fun websiteRowsNeverSendAChatMessage() {
        val sent = mutableListOf<String>()
        val opened = mutableListOf<String>()
        val uri = object : androidx.compose.ui.platform.UriHandler {
            override fun openUri(uri: String) { opened.add(uri) }
        }
        val blocks = com.waifucave.moss.phone.ui.openui.ReplyBlocks()
        val message = basicMessages("links").last()
        val input = requireNotNull(basicPart(basicSamples.getValue("links").second))
        val reply = com.waifucave.moss.phone.ui.openui.ReplyInterface(blocks, message.id, false, true) { sent.add(it); true }
        compose.setContent {
            androidx.compose.runtime.CompositionLocalProvider(androidx.compose.ui.platform.LocalUriHandler provides uri) {
                com.waifucave.moss.phone.ui.MossTheme {
                    com.waifucave.moss.phone.ui.BasicReply(input, message, reply, null)
                }
            }
        }
        compose.onNodeWithText("National rail").performClick()
        compose.waitForIdle()
        assertEquals(listOf("https://www.cp.pt/"), opened)
        assertTrue(sent.isEmpty())
    }

    /** A started session stands once at its start; said again within two minutes with no word of the person's between it isn't drawn twice, later it is. */
    @Test fun aSessionShownAgainLaterIsDrawnAgain() {
        fun start(id: String, at: Long) = ChatMessage.agentOpened(id, "a1", null, "Write the notes", at)
        fun said(id: String, at: Long, role: MessageRole = MessageRole.bot) = ChatMessage(id, role, "Here it is.", at)
        val near = com.waifucave.moss.phone.ui.repeatedSessions(listOf(said("m1", 1_000), start("s", 5_000), said("m2", 60_000), said("m3", 200_000)))
        assertEquals(setOf("m1" to "a1", "m2" to "a1"), near)
        assertEquals("a word of the person's parts them", emptySet<Pair<String, String>>(), com.waifucave.moss.phone.ui.repeatedSessions(listOf(start("s", 5_000), said("u", 6_000, MessageRole.user), said("m2", 60_000))))
        assertEquals("its own block a second time", setOf("s2" to "a1"), com.waifucave.moss.phone.ui.repeatedSessions(listOf(start("s", 5_000), start("s2", 500_000))))
    }
}
