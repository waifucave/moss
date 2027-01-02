package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.assertIsNotDisplayed
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.unit.dp
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.Box
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.CARD_FIELDS
import com.waifucave.moss.phone.ui.CARD_FIELD_LABELS
import com.waifucave.moss.phone.ui.CardView
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.ui.acts
import com.waifucave.moss.phone.ui.alwaysLine
import com.waifucave.moss.phone.ui.bodyNames
import com.waifucave.moss.phone.ui.childLines
import com.waifucave.moss.phone.ui.heading
import com.waifucave.moss.phone.ui.textPieces
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.vm.CardNote
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.waifucave.moss.phone.ui.cutFields
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Column
import androidx.compose.ui.Modifier
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * A card is drawn whole: every field the protocol names (read from `approvals.ts` itself, so a new field fails here until it
 * is named here), each under the desktop's label; anything this build has never heard of is drawn under its name; the button
 * pressed is the one drawn. (Every card the engine raises: `CardDrawingTest`.)
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h4000dp-xxhdpi")
class CardFieldsTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    /** `CARD_FIELD_NAMES` as the protocol writes it. */
    private fun protocolFields(): List<String> {
        val ts = File("../../../packages/protocol/src/approvals.ts").readText()
        val list = Regex("""CARD_FIELD_NAMES\s*=\s*\[([^\]]*)\]""").find(ts)?.groupValues?.get(1) ?: error("CARD_FIELD_NAMES not found in approvals.ts")
        return Regex(""""([a-z]+)"""").findAll(list).map { it.groupValues[1] }.toList()
    }

    @Test fun theFieldListIsTheProtocols() {
        val names = protocolFields()
        assertTrue("read the protocol's list", names.size >= 12)
        assertEquals(names, CARD_FIELDS)
        for (n in names) assertTrue("a label for $n", CARD_FIELD_LABELS.containsKey(n))
    }

    private fun card(fields: Map<String, SealedValue>) = Card(
        "card_123456", "change", issuedAt = 0, expiresAt = Long.MAX_VALUE, hash = "h", fields = fields,
        options = listOf(CardOption("deny", CardOption.Kind.deny, "No"), CardOption("approve", CardOption.Kind.approve, "Yes")),
    )

    @Test fun everyFieldIsDrawnUnderItsLabelAndTheDrawnButtonAnswers() {
        // Every field, as code (so none is taken as the heading or the footer): each must be drawn with its label.
        val fields = protocolFields().associateWith { SealedValue.Code("value-of-$it") as SealedValue }
        val c = card(fields)
        assertNull(c.broken)
        var pressed: CardOption? = null
        compose.setContent { MossTheme(false) { Column(Modifier.verticalScroll(rememberScrollState())) { CardView(c, busy = false, note = null, onAnswer = { pressed = it }, onSettle = {}) } } }
        details()
        for (name in protocolFields()) {
            assertTrue("$name's value drawn", compose.onAllNodes(hasText("value-of-$name")).fetchSemanticsNodes().isNotEmpty())
            assertTrue("$name's label drawn", compose.onAllNodes(hasText(CARD_FIELD_LABELS.getValue(name))).fetchSemanticsNodes().isNotEmpty())
        }
        // Past the card's first moment on screen (when it takes no press), and with its values scrolled to their end, the
        // drawn button answers with its own option.
        scrollValuesToEnd()
        compose.mainClock.advanceTimeBy(1_000)
        compose.waitForIdle()
        compose.onNodeWithContentDescription("Yes").performScrollTo().performClick()
        assertEquals(c.options[1], pressed)
    }

    @Test fun theNoInternetCardIsItsTitleOneSentenceAndTwoAnswers() {
        val c = SampleData.noInternetCard
        assertNull(c.broken)
        assertTrue(c.cutFields().isEmpty())
        compose.setContent { MossTheme(false) { CardView(c, busy = false, note = null, onAnswer = {}, onSettle = {}) } }
        for (words in listOf("No internet. Use the local model instead?", "LFM3-VL 2B answers until the connection is back.")) {
            assertTrue(words, compose.onAllNodes(hasText(words)).fetchSemanticsNodes().isNotEmpty())
        }
        for (label in CARD_FIELD_LABELS.values) assertTrue(label, compose.onAllNodes(hasText(label)).fetchSemanticsNodes().isEmpty())
    }

    @Test fun aCodingAgentsCardOpensItsSessionAndStays() {
        val c = card(mapOf("title" to SealedValue.Text("Run a command?"))).copy(kind = "agent-permission", session = "coding_one")
        val asked = mutableListOf<String>()
        var opens by mutableStateOf(true)
        val press: suspend (String) -> Boolean = { asked += it; false }
        compose.setContent { MossTheme(false) {
            androidx.compose.runtime.CompositionLocalProvider(com.waifucave.moss.phone.ui.LocalOpenCardSession provides (if (opens) press else null)) {
                CardView(c, busy = false, note = null, onAnswer = {}, onSettle = {})
            }
        } }
        compose.onNodeWithTag("card-session").performClick()
        compose.waitForIdle()
        assertEquals(listOf("coding_one"), asked)
        assertTrue("it says so when it doesn't open", compose.onAllNodes(hasText("Couldn’t open it.")).fetchSemanticsNodes().isNotEmpty())
        assertTrue("the card stays", compose.onAllNodes(hasText("Run a command?")).fetchSemanticsNodes().isNotEmpty())
        // In the session itself there is nothing to open.
        opens = false
        compose.waitForIdle()
        assertTrue(compose.onAllNodes(hasTestTag("card-session")).fetchSemanticsNodes().isEmpty())
        assertNull(c.copy(kind = "tool").agentSession)
    }

    @Test fun theProvidersSiteIsShown() {
        val c = card(mapOf("title" to SealedValue.Text("Let this bot use a provider its plugin chose?"), "host" to SealedValue.Code("fireworks")))
        compose.setContent { MossTheme(false) { CardView(c, busy = false, note = null, onAnswer = {}, onSettle = {}) } }
        assertTrue("behind Details until it is asked for", compose.onAllNodes(hasText("Site")).fetchSemanticsNodes().isEmpty())
        details()
        assertTrue(compose.onAllNodes(hasText("Site")).fetchSemanticsNodes().isNotEmpty())
        assertTrue(compose.onAllNodes(hasText("fireworks")).fetchSemanticsNodes().isNotEmpty())
        // It never expires (Long.MAX_VALUE): no expiry line.
        assertTrue(compose.onAllNodes(hasText("Expires", substring = true)).fetchSemanticsNodes().isEmpty())
    }

    @Test fun anOpenCardSaysHowLongItHasLeftAndAClosedOneSaysNothing() {
        val soon = card(mapOf("title" to SealedValue.Text("T"))).copy(expiresAt = System.currentTimeMillis() + 10 * 60_000L)
        fun expiryShown(note: CardNote?): Boolean {
            compose.setContent { MossTheme(false) { CardView(soon, busy = false, note = note, onAnswer = {}, onSettle = {}) } }
            details()
            return compose.onAllNodes(hasText("Expires in", substring = true)).fetchSemanticsNodes().isNotEmpty()
        }
        assertTrue("an open card shows its time left", expiryShown(null))
    }

    @Test fun anExpiredCardShowsNoExpiryLine() {
        val soon = card(mapOf("title" to SealedValue.Text("T"))).copy(expiresAt = System.currentTimeMillis() + 10 * 60_000L)
        compose.setContent { MossTheme(false) { CardView(soon, busy = false, note = CardNote.expired, onAnswer = {}, onSettle = {}) } }
        assertTrue(compose.onAllNodes(hasText("This card expired before it was answered.")).fetchSemanticsNodes().isNotEmpty())
        assertTrue(compose.onAllNodes(hasText("Expires in", substring = true)).fetchSemanticsNodes().isEmpty())
    }

    @Test fun anAnsweredElsewhereCardShowsNoExpiryLine() {
        val soon = card(mapOf("title" to SealedValue.Text("T"))).copy(expiresAt = System.currentTimeMillis() + 10 * 60_000L)
        compose.setContent { MossTheme(false) { CardView(soon, busy = false, note = CardNote.answeredElsewhere, onAnswer = {}, onSettle = {}) } }
        assertTrue(compose.onAllNodes(hasText("Expires in", substring = true)).fetchSemanticsNodes().isEmpty())
    }

    @Test fun aFieldThisBuildHasNeverHeardOfIsDrawnAndTheCardIsAnsweredHere() {
        val c = card(mapOf("title" to SealedValue.Text("T"), "newField" to SealedValue.Text("x")))
        assertNull(c.broken)
        var pressed: CardOption? = null
        compose.setContent { MossTheme(false) { CardView(c, busy = false, note = null, onAnswer = { pressed = it }, onSettle = {}) } }
        details()
        assertTrue(compose.onAllNodes(hasText("New field")).fetchSemanticsNodes().isNotEmpty())
        compose.mainClock.advanceTimeBy(1_000)
        compose.waitForIdle()
        compose.onNodeWithContentDescription("Yes").assertIsEnabled().performClick()
        assertEquals(c.options[1], pressed)
    }

    /** Broken data: what is wrong is said, nothing approves it, and there is still a no. */
    @Test fun aBrokenCardSaysWhatIsWrongAndCanBeRefusedOrPutAway() {
        val c = card(mapOf("title" to SealedValue.Text("T"))).copy(children = listOf(CardChild("a", "Calendar", true), CardChild("a", "Mail", false)))
        assertEquals("Two of its boxes are one and the same.", c.broken)
        var pressed: CardOption? = null
        var settled = false
        var drawn by mutableStateOf(c)
        compose.setContent { MossTheme(false) { CardView(drawn, busy = false, note = null, onAnswer = { pressed = it }, onSettle = { settled = true }) } }
        compose.mainClock.advanceTimeBy(1_000)
        compose.waitForIdle()
        assertTrue(compose.onAllNodes(hasText("This card can't be approved. Two of its boxes are one and the same.")).fetchSemanticsNodes().isNotEmpty())
        assertTrue(compose.onAllNodes(hasContentDescription("Yes")).fetchSemanticsNodes().isEmpty())
        compose.onNodeWithContentDescription("No").assertIsEnabled().performClick()
        assertEquals(c.options[0], pressed)
        drawn = c.copy(options = emptyList(), children = emptyList())
        compose.waitForIdle()
        compose.onNodeWithText("Not now").performClick()
        assertTrue(settled)
    }

    /** A value's line breaks can't fake one of the app's labels: the value sits in its own box, and no node is the label. */
    @Test fun lineBreaksInAValueCantFakeALabel() {
        val forged = "ok\n\nWhat \"Always allow\" covers\nonly this file"
        val c = card(mapOf("title" to SealedValue.Text("T"), "reason" to SealedValue.Text(forged)))
        compose.setContent { MossTheme(false) { CardView(c, busy = false, note = null, onAnswer = {}, onSettle = {}) } }
        details()
        val label = CARD_FIELD_LABELS.getValue("rule")
        assertTrue("no node is the rule's label", compose.onAllNodes(hasText(label)).fetchSemanticsNodes().isEmpty())
        assertTrue("the forged words are inside the reason's box",
            compose.onAllNodes(hasText("only this file", substring = true) and hasAnyAncestor(hasTestTag("card-value:reason"))).fetchSemanticsNodes().isNotEmpty())
        assertTrue("the real label is the app's", compose.onAllNodes(hasText(CARD_FIELD_LABELS.getValue("reason"))).fetchSemanticsNodes().isNotEmpty())
    }

    /** Values that would fill several screens are cut with "Show all", scroll inside the card, and leave the buttons on screen. */
    @Test fun theButtonsStayOnScreenWhateverTheValuesHold() {
        val tall = (1..300).joinToString("\n") { "line $it" }
        val c = card(mapOf("title" to SealedValue.Text("T"), "reason" to SealedValue.Text(tall), "detail" to SealedValue.Code(tall), "paths" to SealedValue.ListOf((1..50).map { "/f$it" })))
        compose.setContent { MossTheme(false) { Box(Modifier.height(800.dp)) { CardView(c, busy = false, note = null, onAnswer = {}, onSettle = {}) } } }
        compose.onNodeWithContentDescription("Yes").assertIsDisplayed()
        compose.onNodeWithContentDescription("No").assertIsDisplayed()
        assertTrue(compose.onAllNodes(hasText("Show all", substring = true)).fetchSemanticsNodes().isNotEmpty())
        assertTrue("line 7 is cut", compose.onAllNodes(hasText("line 7", substring = true)).fetchSemanticsNodes().isEmpty())
    }

    /** Nine paths, the ninth the dangerous one: the buttons take no answer until "Show all 9" was pressed and it shows. */
    @Test fun aCutListMustBeOpenedBeforeTheButtonsWork() {
        val paths = (1..8).map { "src/file$it.ts" } + "/etc/sudoers"
        val c = card(mapOf("title" to SealedValue.Text("Delete these?"), "paths" to SealedValue.ListOf(paths)))
        assertEquals(setOf("paths"), c.cutFields())
        var pressed: CardOption? = null
        compose.setContent { MossTheme(false) { CardView(c, busy = false, note = null, onAnswer = { pressed = it }, onSettle = {}) } }
        compose.mainClock.advanceTimeBy(1_000)
        compose.waitForIdle()
        assertTrue("the ninth is hidden", compose.onAllNodes(hasText("/etc/sudoers")).fetchSemanticsNodes().isEmpty())
        compose.onNodeWithContentDescription("Yes").assertIsNotEnabled()
        compose.onNodeWithContentDescription("No").assertIsEnabled() // saying no never waits to be read
        compose.onNodeWithText("and 1 more. Show all 9").performClick()
        compose.waitForIdle()
        assertTrue("the ninth shows", compose.onAllNodes(hasText("/etc/sudoers")).fetchSemanticsNodes().isNotEmpty())
        compose.onNodeWithContentDescription("Yes").assertIsEnabled().performClick()
        assertEquals(c.options[1], pressed)
    }

    /** Any amount of text is drawn, and checkboxes that read the same are told apart by their ids; only two boxes under one id are broken. */
    @Test fun repeatedCheckboxesAreToldApartAndNothingIsTooLong() {
        val plain = card(mapOf("title" to SealedValue.Text("T")))
        assertNull(card(mapOf("title" to SealedValue.Text("T"), "detail" to SealedValue.Code("x".repeat(70_000)))).broken)
        fun lines(a: String, b: String) = plain.copy(children = listOf(CardChild("a", a, true), CardChild("b", b, false))).also { assertNull(it.broken) }.childLines()
        assertEquals(mapOf("a" to "Calendar", "b" to "Mail"), lines("Calendar", "Mail"))
        assertEquals(mapOf("a" to "Calendar (a)", "b" to "Calendar (b)"), lines("Calendar", "Calendar"))
        // Read on one line, with spaces folded: a line break or a second space tells nothing apart.
        for ((a, b) in listOf("Mail\nSend" to "Mail Send", " Calendar" to "Calendar ", "Send  email" to "Send\temail"))
            assertTrue("$a / $b", lines(a, b).let { it.getValue("a").endsWith("(a)") && it.getValue("b").endsWith("(b)") })
        assertEquals(mapOf("a" to "Send email", "b" to "Send mail"), lines("Send email", "Send mail"))
        assertEquals("a box with no name goes by its id", "a", lines("  ", "Mail")["a"])
        assertNotNull(plain.copy(children = listOf(CardChild("a", "Calendar", true), CardChild("a", "Mail", false))).broken)
    }

    /** All of a long text, in pieces a text layout can hold. */
    @Test fun theLongestTextIsLaidOutWhole() {
        val lines = (1..1_600).joinToString("\n") { "line $it " + "x".repeat(30) }
        assertTrue(lines.length > 60_000)
        assertEquals(lines, textPieces(lines).joinToString("\n"))
        val unbroken = "y".repeat(5_000)
        assertEquals(unbroken, textPieces(unbroken).joinToString(""))
    }

    /** A start on a model with no plain name: which model of which provider, and the key, are read at first look; the whole id one press away. */
    @Test fun startingAnAgentOnAModelById() {
        val c = SampleData.startAgentModelCard
        assertEquals("Alpha wants to start a coding agent with nova-ember-2 of Acme, with a key of yours, on Beta", c.heading())
        assertFalse("command" in c.bodyNames())
        compose.setContent { MossTheme(false) { CardView(c, busy = false, note = null, onAnswer = {}, onSettle = {}, accent = "coral") } }
        assertTrue(compose.onAllNodes(hasText(c.heading())).fetchSemanticsNodes().isNotEmpty())
        details()
        assertTrue(compose.onAllNodes(hasText("acme/nova-ember-2")).fetchSemanticsNodes().isEmpty())
        compose.onNodeWithText("Show everything").performClick()
        compose.waitForIdle()
        assertTrue(compose.onAllNodes(hasText("acme/nova-ember-2")).fetchSemanticsNodes().isNotEmpty())
    }

    /** "Alpha wants to start OpenCode on Beta": the sentence, what it is asked to do, and what Always keeps under its button. */
    @Test fun startingAnAgentInWords() {
        val c = SampleData.startAgentCard
        assertEquals("Alpha wants to start OpenCode on Beta", c.heading())
        assertEquals(listOf("detail"), c.bodyNames())
        assertEquals("Always: Alpha may start OpenCode on Beta", c.alwaysLine())
        val old = SampleData.startAgentOldCard
        assertNull(old.broken)
        assertEquals("Always: Alpha may start opencode on Beta", old.alwaysLine())
        assertFalse("rule" in old.bodyNames())
        assertTrue("what it asks is on the card, though it came as code", "what" in old.bodyNames())
        compose.setContent { MossTheme(false) { CardView(c, busy = false, note = null, onAnswer = {}, onSettle = {}, accent = "coral") } }
        details()
        assertTrue(compose.onAllNodes(hasText("Always: Alpha may start OpenCode on Beta")).fetchSemanticsNodes().isNotEmpty())
        assertTrue("no table", compose.onAllNodes(hasText("What Always keeps")).fetchSemanticsNodes().isEmpty())
        compose.onNodeWithText("Show everything").performClick()
        compose.waitForIdle()
        assertTrue("and the whole of it one press away", compose.onAllNodes(hasText("What Always keeps")).fetchSemanticsNodes().isNotEmpty())
    }

    /** A checkbox label is one line of its own: a line break shows as ⏎, so it can't draw what looks like a second box. */
    @Test fun aCheckboxLabelIsOneLine() {
        assertEquals("Calendar ⏎ ☐ Send email as you", CardChild.oneLine("Calendar\n☐ Send email as you"))
        val c = card(mapOf("title" to SealedValue.Text("Turn on Office?"))).copy(children = listOf(
            CardChild("cal", "Calendar\n☐ Send email as you", true), CardChild("mail", "Mail", false)))
        var ticks = c.checkedByDefault
        compose.setContent { MossTheme(false) { CardView(c, busy = false, note = null, onAnswer = {}, onSettle = {}, ticked = { it in ticks }, onTick = { id -> ticks = if (id in ticks) ticks - id else ticks + id }) } }
        compose.waitForIdle()
        assertTrue(compose.onAllNodes(hasText("Calendar ⏎ ☐ Send email as you")).fetchSemanticsNodes().isNotEmpty())
        assertTrue("no line of its own", compose.onAllNodes(hasText("☐ Send email as you")).fetchSemanticsNodes().isEmpty())
        compose.onNodeWithTag("child-mail").performClick()
        assertEquals(setOf("cal", "mail"), ticks)
    }

    /** What the card knows beside its question is one press away. */
    private fun details() { compose.onNodeWithTag("details").performClick(); compose.waitForIdle() }

    /** Two lines: a short question, and who wants what in one sentence; what runs stands open under them without a heading, the rest behind Details. */
    @Test fun aCardIsTwoLinesWithWhatRunsInView() {
        val c = SampleData.kindCards.getValue("command")
        assertEquals("Run a command?", c.heading())
        assertEquals(listOf("command"), c.acts())
        compose.setContent { MossTheme(false) { CardView(c, busy = false, note = null, onAnswer = {}, onSettle = {}, accent = "coral") } }
        for (words in listOf("Run a command?", "Alpha wants to delete the old build folder.", "rm -rf build")) compose.onNodeWithText(words).assertIsDisplayed()
        for (words in listOf("Command", "Why", "Tool")) compose.onNodeWithText(words).assertDoesNotExist()
        details()
        compose.onNodeWithText("Why").assertIsDisplayed()
        details()
        compose.onNodeWithText("Why").assertDoesNotExist()
        // What says yes first, the refusal last.
        val places = listOf("Allow", "Always allow, and remember", "Deny").map { compose.onNodeWithContentDescription(it).fetchSemanticsNode().boundsInRoot.top }
        assertEquals(places.sorted(), places)
    }

    private fun scrollValuesToEnd() {
        repeat(12) { compose.onNodeWithTag("card-values").performTouchInput { swipeUp() }; compose.waitForIdle() }
    }

    /**
     * On a phone's screen the words overflow (a 6-line command, a 6-line detail, 8 paths, the site and the rule, last): the buttons wait,
     * with a "more below" cue, until it is scrolled to its end, and then the rule is on screen.
     */
    @Config(sdk = [35], qualifiers = "w412dp-h900dp-xxhdpi")
    @Test fun theButtonsWaitUntilTheValuesWereScrolledToTheEnd() {
        val six = (1..6).joinToString("\n") { "step $it" }
        val c = card(linkedMapOf(
            "title" to SealedValue.Text("Run this?"),
            "command" to SealedValue.Code(six),
            "detail" to SealedValue.Code(six),
            "paths" to SealedValue.ListOf((1..8).map { "src/file$it.ts" }),
            "host" to SealedValue.Code("example.com"),
            "rule" to SealedValue.Rows(listOf(SealedValue.Row("Kind", "command"), SealedValue.Row("Where", "every folder"))),
        )).copy(say = CardSay("Run this?", acts = listOf("command", "detail", "paths", "host", "rule")))
        assertTrue("nothing is cut", c.cutFields().isEmpty())
        compose.setContent { MossTheme(false) { Box(Modifier.height(900.dp)) { CardView(c, busy = false, note = null, onAnswer = {}, onSettle = {}) } } }
        compose.mainClock.advanceTimeBy(1_000)
        compose.waitForIdle()
        compose.onNodeWithContentDescription("Yes").assertIsNotEnabled()
        assertTrue("a cue says there is more", compose.onAllNodes(hasContentDescription("More below", substring = true)).fetchSemanticsNodes().isNotEmpty())
        compose.onNodeWithTag("card-value:rule").assertIsNotDisplayed()
        compose.onNodeWithContentDescription("No").assertIsEnabled() // saying no never waits to be read
        scrollValuesToEnd()
        compose.onNodeWithTag("card-value:rule").assertIsDisplayed()
        compose.onNodeWithContentDescription("Yes").assertIsEnabled()
    }

    /** When everything fits, nothing waits for a scroll. */
    @Test fun aCardThatFitsNeedsNoScroll() {
        val c = card(mapOf("title" to SealedValue.Text("T"), "host" to SealedValue.Code("example.com")))
        compose.setContent { MossTheme(false) { CardView(c, busy = false, note = null, onAnswer = {}, onSettle = {}) } }
        compose.mainClock.advanceTimeBy(1_000)
        compose.waitForIdle()
        compose.onNodeWithContentDescription("Yes").assertIsEnabled()
        assertTrue(compose.onAllNodes(hasContentDescription("More below", substring = true)).fetchSemanticsNodes().isEmpty())
    }
}
