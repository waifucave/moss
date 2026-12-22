package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.material3.Text
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import com.waifucave.moss.phone.model.BotFaceSpec
import com.waifucave.moss.phone.ui.CardPalette
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.openui.ReplyBlocks
import com.waifucave.moss.phone.ui.openui.VisualBlock
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import kotlin.math.abs

/**
 * A card's colours drawn, and the formatted text inside a card. A colour is looked for in the picture itself: a card draws a
 * named colour when pixels of exactly that colour (light or dark value) are on it, and draws neutral when none of the twenty are.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class CardColoursTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private fun draw(code: String, dark: Boolean = false, accent: String? = null) {
        val blocks = ReplyBlocks()
        compose.setContent {
            MossTheme(dark) {
                Box(Modifier.background(MossTheme.colors.background)) {
                    VisualBlock(
                        code = code, key = "m#0", live = false, canSend = true, send = { true }, blocks = blocks,
                        accent = accent, fallback = { Text("SHOWN AS CODE") },
                    )
                }
            }
        }
        compose.waitForIdle()
    }

    private fun picture(): ImageBitmap = compose.onRoot().captureToImage()

    /** How many pixels of the picture are within 2 of `c` in every channel. */
    private fun pixels(img: ImageBitmap, c: Color): Int {
        val map = IntArray(img.width * img.height)
        img.readPixels(map)
        val want = c.toArgb()
        fun ch(v: Int, s: Int) = (v shr s) and 0xFF
        return map.count { p -> listOf(16, 8, 0).all { abs(ch(p, it) - ch(want, it)) <= 2 } }
    }

    private fun showsColour(img: ImageBitmap, name: String, dark: Boolean) = pixels(img, CardPalette.colour(name, dark)) > 40

    /** Any of the ten names, either theme. */
    private fun showsAnyName(img: ImageBitmap) = CardPalette.NAMES.any { n -> listOf(false, true).any { pixels(img, CardPalette.colour(n, it)) > 0 } }

    /** The text colour that fills a primary button when the card has no colour (the light theme's `inverse`). */
    private val LIGHT_INVERSE = Color(0xFF121212)

    private val primary = """root = Card([Buttons([Button("Go", null, "primary")])], "COLOUR")"""

    /** A card with this colour name draws pixels of that colour, in this theme. */
    private fun cardWears(name: String, dark: Boolean) {
        draw(primary.replace("COLOUR", name), dark)
        assertTrue("$name ${if (dark) "dark" else "light"}", showsColour(picture(), name, dark))
    }

    @Test fun aCardsColourNameDrawsThatColourInLight_coral() = cardWears("coral", false)
    @Test fun aCardsColourNameDrawsThatColourInLight_violet() = cardWears("violet", false)
    @Test fun aCardsColourNameDrawsThatColourInDark_coral() = cardWears("coral", true)
    @Test fun aCardsColourNameDrawsThatColourInDark_lagoon() = cardWears("lagoon", true)

    @Test fun aCardWithNoColourKeepsTheDefaultAndShowsNoName() {
        draw("""root = Card([Buttons([Button("Go", null, "primary")]), Stat("Total", 4)])""")
        val img = picture()
        assertFalse(showsAnyName(img))
        assertTrue("the primary button is the text's own colour", pixels(img, LIGHT_INVERSE) > 40)
    }

    @Test fun anUnknownNameDrawsTheDefault() {
        draw("""root = Card([Buttons([Button("Go", null, "primary", "teal")]), Stat("S", 1, "#ff0000")], "chartreuse")""", accent = null)
        assertTrue("not drawn as code", compose.onAllNodesWithText("SHOWN AS CODE").fetchSemanticsNodes().isEmpty())
        val img = picture()
        assertFalse(showsAnyName(img))
        assertTrue(pixels(img, LIGHT_INVERSE) > 40)
    }

    /** A card in this bot's reply wears the colour the faces kit gives the bot, in this theme. */
    private fun botWears(name: String, face: BotFaceSpec?, dark: Boolean) {
        val accent = CardPalette.botAccent(name, face)!!
        draw("""root = Card([Buttons([Button("Go", null, "primary")])])""", dark, accent)
        assertTrue("$name ($accent) ${if (dark) "dark" else "light"}", showsColour(picture(), accent, dark))
    }

    @Test fun aBotsCardWearsTheBotsFaceColour_alphaPinnedCoralLight() = botWears("Alpha", BotFaceSpec(color = "coral"), false)
    @Test fun aBotsCardWearsTheBotsFaceColour_alphaPinnedCoralDark() = botWears("Alpha", BotFaceSpec(color = "coral"), true)
    @Test fun aBotsCardWearsTheBotsFaceColour_lunaFromHerNameLight() = botWears("Luna", null, false)
    @Test fun aBotsCardWearsTheBotsFaceColour_wrenFromHerNameDark() = botWears("Wren", null, true)

    @Test fun aHexPinnedFaceKeepsItsOwnFill() {
        val accent = CardPalette.replyAccent("Bot", BotFaceSpec(color = "#12ab34", eyes = "dot"))
        draw("""root = Card([Buttons([Button("Go", null, "primary")]), Stat("Total", 4)])""", accent = accent)
        assertTrue(showsColour(picture(), "#12ab34", false))
        assertTrue(CardPalette.inkFor(CardPalette.colour("#22765B", false)) == Color.White)
        assertTrue(CardPalette.inkFor(CardPalette.colour("#eeeeee", true)) == Color.Black)
        assertFalse(showsAnyName(picture()))
    }

    @Test fun aCardsOwnColourReplacesTheBotsForThatCard() {
        draw("""root = Card([Buttons([Button("Go", null, "primary")])], "violet")""", accent = "coral")
        val img = picture()
        assertTrue(showsColour(img, "violet", false))
        assertFalse(showsColour(img, "coral", false))
    }

    @Test fun aStatsFigureAndAButtonsOwnColourAreDrawn() {
        draw("""root = Card([Stat("Total", 4, "ember"), Buttons([Button("Stop", null, "secondary", "lagoon")])])""", accent = "mint")
        val img = picture()
        assertTrue("the figure wears its own colour", showsColour(img, "ember", false))
        assertTrue("a secondary button is outlined in its own colour", pixels(img, CardPalette.colour("lagoon", false)) > 20)
        assertFalse("the card's accent is on neither", showsColour(img, "mint", false))
    }

    private val lines = """root = Card([LineChart(["a", "b"], [Series("One", [1, 2]), Series("Two", [2, 3]), Series("Three", [3, 1])])])"""

    @Test fun aBotsChartWearsItsColourFirstThenTheNextNamesInOrder() {
        draw(lines, accent = "coral")
        val img = picture()
        for (n in listOf("coral", "gold", "sky")) assertTrue(n, showsColour(img, n, false))
    }

    @Test fun anAgentRepliesChartWithNoPicksStaysNeutral() {
        draw(lines, accent = null)
        assertFalse(showsAnyName(picture()))
    }

    @Test fun anAgentRepliesChartWearsOnlyTheColoursItPicked() {
        draw("""root = Card([LineChart(["a", "b"], [Series("One", [1, 2], "gold"), Series("Two", [2, 3]), Series("Three", [3, 1], "lagoon")])])""", accent = null)
        val img = picture()
        assertTrue(showsColour(img, "gold", false)); assertTrue(showsColour(img, "lagoon", false))
        assertFalse(CardPalette.NAMES.filter { it != "gold" && it != "lagoon" }.any { showsColour(img, it, false) })
    }

    // Inline Markdown ------------------------------------------------------------------------------------------------

    private fun texts(): List<AnnotatedString> =
        compose.onAllNodes(SemanticsMatcher.keyIsDefined(SemanticsProperties.Text)).fetchSemanticsNodes().flatMap { it.config[SemanticsProperties.Text] }

    private fun text(contains: String): AnnotatedString = texts().first { it.text.contains(contains) }

    private fun AnnotatedString.styled(match: (SpanStyle) -> Boolean): List<String> = spanStyles.filter { match(it.item) }.map { text.substring(it.start, it.end) }
    private fun AnnotatedString.links(): List<String> = getLinkAnnotations(0, length).mapNotNull { (it.item as? LinkAnnotation.Url)?.url }

    private val formatted = """root = Card([TextContent("Fixed **three** crashes, *two* more, `code` and [a link](https://example.com/x)."), Callout("A **note**", "with *care*", "info"), List([ListItem("**One**", "the `first`")]), Table(["**H**", "N"], [["**cell**", 3]])])"""

    @Test fun boldItalicCodeAndLinksRenderInlineInEachOfTheFourPlaces() {
        draw(formatted)
        val para = text("Fixed three crashes")
        assertEquals(listOf("three"), para.styled { it.fontWeight == FontWeight.Bold })
        assertEquals(listOf("two"), para.styled { it.fontStyle == FontStyle.Italic })
        assertEquals(listOf("code"), para.styled { it.fontFamily == FontFamily.Monospace })
        assertEquals(listOf("https://example.com/x"), para.links())
        assertTrue("the real host is shown beside a link whose words are not it", para.text.contains("a link (example.com)"))
        assertEquals(listOf("note"), text("A note").styled { it.fontWeight == FontWeight.Bold })
        assertEquals(listOf("care"), text("with care").styled { it.fontStyle == FontStyle.Italic })
        assertEquals(listOf("One"), text("One").styled { it.fontWeight == FontWeight.Bold })
        assertEquals(listOf("first"), text("the first").styled { it.fontFamily == FontFamily.Monospace })
        assertEquals(listOf("cell"), text("cell").styled { it.fontWeight == FontWeight.Bold })
        // A header stays as written, and a number stays a number.
        assertTrue(texts().any { it.text == "**H**" })
        assertTrue(texts().any { it.text == "3" })
    }

    @Test fun aHeadingMarkerAndTheOtherBlockMarksStayPlainText() {
        draw("""root = Card([TextContent("# Title\n- a\n> quoted\n---\n![pic](https://example.com/p.png)")])""")
        val t = text("# Title")
        assertTrue(t.text.contains("- a")); assertTrue(t.text.contains("> quoted"))
        assertEquals(emptyList<String>(), t.styled { it.fontWeight == FontWeight.Bold || it.fontStyle == FontStyle.Italic || it.fontFamily == FontFamily.Monospace })
    }

    @Test fun aLinkInAPressableListRowShowsAsPlainText() {
        draw("""root = Card([List([ListItem("See [the docs](https://example.com/d)", "now", @ToAssistant("see"))])])""")
        val row = text("See the docs")
        assertEquals(emptyList<String>(), row.links())
        assertTrue(row.text.contains("(example.com)"))
    }

    @Test fun aLinkInAPlainListRowIsALink() {
        draw("""root = Card([List([ListItem("See [the docs](https://example.com/d)", "now")])])""")
        assertEquals(listOf("https://example.com/d"), text("See the docs").links())
    }

    @Test fun plainTextStaysAsItWas() {
        draw("""root = Card([TextContent("Plain words, 3 < 4 & done")])""")
        assertEquals("Plain words, 3 < 4 & done", text("Plain words").text)
    }
}
