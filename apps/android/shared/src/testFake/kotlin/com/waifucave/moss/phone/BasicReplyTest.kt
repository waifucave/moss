package com.waifucave.moss.phone

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.BubbleSize
import com.waifucave.moss.phone.ui.CardPalette
import com.waifucave.moss.phone.ui.Choice
import com.waifucave.moss.phone.ui.MarkdownParser
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.MossType
import com.waifucave.moss.phone.ui.ReplyPiece
import com.waifucave.moss.phone.ui.openui.LocalCardAccent
import com.waifucave.moss.phone.ui.openui.accentText
import com.waifucave.moss.phone.ui.replyPieces
import com.waifucave.moss.phone.ui.basicPart
import com.waifucave.moss.phone.vm.ConversationModel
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

/** Messages with words and components in them, a choice of two lines, and the person's answers to a bot's questions. */
internal val chatPages: Map<String, List<ChatMessage>> = run {
    fun said(question: String, vararg pieces: String) = listOf(
        ChatMessage("s_alpha#1", MessageRole.user, question, SampleData.now - 90000),
        ChatMessage("s_alpha#2", MessageRole.bot, pieces.joinToString("\n\n"), SampleData.now - 60000))
    val folder = "Which folder should I use?"
    val task = "What should the agent do once it is running?"
    mapOf(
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

    /** The pieces as they stand: a bubble's words, or a component's kind in brackets. */
    private fun pieces(text: String) = replyPieces(MarkdownParser.segments(text))?.map {
        when (it) {
            is ReplyPiece.Words -> MarkdownParser.plainText(it.blocks).replace("\n", " ")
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
                drawn.map { if (it is ReplyPiece.Words) letters(MarkdownParser.plainText(it.blocks)) else "choices" })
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

    /** A choice is the size of the person's own bubble with the same words: one line, and two. */
    @Test fun aChoiceIsTheSizeOfThePersonsBubble() {
        val lines = listOf("Before lunch", "Vegetable curry with rice, and enough left for lunch")
        compose.setContent {
            MossTheme {
                Column(Modifier.width(300.dp)) {
                    lines.forEachIndexed { n, words ->
                        Text(words, Modifier.testTag("bubble-$n").padding(horizontal = BubbleSize.horizontal, vertical = BubbleSize.vertical), style = MossType.body)
                        Choice(words, true) {}
                    }
                }
            }
        }
        lines.forEachIndexed { n, words ->
            val bubble = compose.onNodeWithTag("bubble-$n").fetchSemanticsNode().size
            val choice = compose.onNode(androidx.compose.ui.test.hasText(words) and androidx.compose.ui.test.hasClickAction()).fetchSemanticsNode()
            assertEquals(words, bubble, choice.size)
            assertTrue("$words: at least 44 dp to press", choice.touchBoundsInRoot.height >= with(compose.density) { 44.dp.toPx() })
        }
    }

    /** The words of a choice hold 4.5 to 1 on the conversation's ground and its rim 3 to 1, in every colour a bot can wear. */
    @Test fun aChoicesWordsAndRimAreReadOnTheConversation() {
        val seen = mutableListOf<Triple<String, Float, Float>>()
        fun ratio(a: Color, b: Color) = (maxOf(a.luminance(), b.luminance()) + 0.05f) / (minOf(a.luminance(), b.luminance()) + 0.05f)
        compose.setContent {
            for (dark in listOf(false, true)) MossTheme(dark) {
                for (name in CardPalette.NAMES + CardPalette.NEUTRAL + listOf("#FFEEAA", "#FACADE", "#777777", "#22765B", "#801190")) CompositionLocalProvider(LocalCardAccent provides name) {
                    val ground = MossTheme.colors.background
                    seen.add(Triple("$name, dark $dark", ratio(accentText(), ground), ratio(accentText(minimum = 3f), ground)))
                }
            }
        }
        compose.waitForIdle()
        assertTrue(seen.isNotEmpty())
        for ((name, words, rim) in seen) {
            assertTrue("$name words $words", words >= 4.5f)
            assertTrue("$name rim $rim", rim >= 3f)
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
}
