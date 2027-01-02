package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.EngineEvent
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.ui.CardPalette
import com.waifucave.moss.phone.ui.ConversationScreen
import com.waifucave.moss.phone.ui.LocalNow
import com.waifucave.moss.phone.ui.LocalStill
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.messageBox
import com.waifucave.moss.phone.vm.CardsModel
import com.waifucave.moss.phone.vm.ConversationModel
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** A bot's permission card stands in the message box's place: one at a time, the oldest first, and the draft is there again afterwards. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class PermissionBoxTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val fake = FakeEngineClient(Scenario.quiet)
    private val first = SampleData.kindCards.getValue("command").copy(issuedAt = SampleData.now - 60_000)
    private val second = SampleData.kindCards.getValue("file").copy(issuedAt = SampleData.now - 30_000)
    private lateinit var model: ConversationModel
    private lateinit var cards: CardsModel
    /** The model's own clock, which holds a card back for a moment as it comes. */
    private var clock = 0L

    private fun open(vararg waiting: com.waifucave.moss.phone.model.Card, dark: Boolean = false, letters: Float = 1f) {
        waiting.forEach(fake::raise)
        model = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots.first { it.id == "alpha" }), fake)
        cards = CardsModel(fake, PhoneApp.moss, { SampleData.now }, com.waifucave.moss.phone.vm.SteadyClock { clock })
        runBlocking { cards.load() }
        compose.setContent { MossTheme(dark) { CompositionLocalProvider(LocalNow provides SampleData.now, LocalStill provides true, LocalDensity provides Density(LocalDensity.current.density, letters)) { ConversationScreen(model, cards, onBack = {}) } } }
        compose.waitUntil(10_000) { model.messages.isNotEmpty() }
        settle()
    }
    private fun settle() { compose.waitForIdle(); clock += 1_000; compose.mainClock.advanceTimeBy(1_000); compose.waitForIdle() }

    @Test fun theOldestStandsInTheBoxAndTheNextComesOnceItIsAnswered() {
        open(second, first)
        compose.onNodeWithTag("box-card-" + first.id).assertIsDisplayed()
        compose.onNodeWithText("Alpha wants to delete the old build folder.").assertIsDisplayed()
        compose.onNodeWithText("Change a file?").assertDoesNotExist()
        compose.onNodeWithTag("composer-row").assertDoesNotExist()
        compose.onNodeWithTag("transcript-card-" + first.id).assertDoesNotExist()
        compose.onNodeWithContentDescription("Allow").assertIsEnabled().performClick()
        settle()
        assertTrue(cards.cards.none { it.id == first.id })
        compose.onNodeWithText("Change a file?").assertIsDisplayed()
    }

    @Test fun theDraftIsThereAgainOnceNothingWaits() {
        open(first)
        compose.onNodeWithTag("kept-draft").assertDoesNotExist()
        compose.runOnIdle { model.draft = "And the tests" }
        compose.onNodeWithText("Your draft is kept until you answer").assertIsDisplayed()
        compose.onNodeWithText("And the tests").assertDoesNotExist()
        compose.onNodeWithContentDescription("Deny").assertIsEnabled().performClick()
        settle()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("composer-row").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("And the tests").assertIsDisplayed()
        compose.onNodeWithTag("kept-draft").assertDoesNotExist()
    }

    @Test fun oneThatWasAnsweredElsewhereLeavesByItselfButNotUnderAFinger() {
        open(first)
        val card = compose.onNodeWithTag("box-card-" + first.id)
        card.performTouchInput { down(center) }
        compose.waitForIdle()
        compose.runOnIdle { runBlocking { cards.apply(EngineEvent.CardResolved(first.id)) } }
        compose.waitForIdle()
        card.assertIsDisplayed()
        card.performTouchInput { up() }
        settle()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("composer-row").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("box-card-" + first.id).assertDoesNotExist()
    }

    /** A card longer than its part of the page: its answers stand under its words from the start, the price beside them; a no is taken at once, a yes once the
     *  words were read to their end. */
    @Config(sdk = [35], qualifiers = "w360dp-h640dp-xxhdpi")
    @Test fun theAnswersOfALongCardStandInSightWhileItsWordsScroll() {
        open(SampleData.pictureCard)
        for (answer in listOf("Allow once", "Always allow, and remember", "Deny")) compose.onNodeWithContentDescription(answer).assertIsDisplayed()
        compose.onNodeWithTag("card-price").assertIsDisplayed()
        compose.onNodeWithContentDescription("Deny").assertIsEnabled()
        compose.onNodeWithContentDescription("Allow once").assertIsNotEnabled()
        repeat(12) { compose.onNodeWithTag("card-values").performTouchInput { swipeUp() }; compose.waitForIdle() }
        settle()
        for (answer in listOf("Allow once", "Always allow, and remember", "Deny")) compose.onNodeWithContentDescription(answer).assertIsDisplayed().assertIsEnabled()
    }

    /** A question of macOS with the largest letters, on a small phone: its answers stand under its words, and each is reached by scrolling. */
    @Config(sdk = [35], qualifiers = "w360dp-h640dp-xxhdpi")
    @Test fun everyAnswerToAQuestionOfMacOSIsReachedWithTheLargestLetters() {
        open(SampleData.questionCard, letters = 2f)
        for (answer in listOf("Cancel", "Always allow", "Not now", "Open")) compose.onNodeWithContentDescription(answer).performScrollTo().assertIsDisplayed().assertIsEnabled()
        compose.onNodeWithContentDescription("Open").performClick()
        settle()
        assertEquals(listOf(SampleData.questionCard.id to "b1"), fake.answered)
    }

    /** On a question of macOS only its own buttons are filled; "Always allow" is as quiet as "Not now", and both stand a little apart under them. */
    private fun ownAnswersAreQuiet(dark: Boolean) {
        open(SampleData.questionCard, dark = dark)
        val fill = CardPalette.answer("coral", dark)!!.toArgb()
        fun ground(answer: String): Int {
            val img = compose.onNodeWithContentDescription(answer).captureToImage()
            return IntArray(img.width * img.height).also { img.readPixels(it) }.toList().groupingBy { it }.eachCount().maxBy { it.value }.key
        }
        assertEquals(listOf(fill, fill), listOf("Cancel", "Open").map(::ground))
        assertEquals(ground("Not now"), ground("Always allow"))
        assertTrue(ground("Always allow") != fill)
        fun box(answer: String) = compose.onNodeWithContentDescription(answer).getBoundsInRoot()
        assertTrue(box("Always allow").top - box("Open").bottom > box("Open").top - box("Cancel").bottom + 4.dp)
    }
    @Test fun mossAnswersToAQuestionOfMacOSAreQuietOnLight() = ownAnswersAreQuiet(false)
    @Test fun mossAnswersToAQuestionOfMacOSAreQuietOnDark() = ownAnswersAreQuiet(true)

    private fun allowIs(name: String, dark: Boolean) {
        open(first, dark = dark)
        val want = CardPalette.answer(name, dark)!!.toArgb()
        for (yes in listOf("Allow", "Always allow, and remember")) {
            val img = compose.onNodeWithContentDescription(yes).captureToImage()
            val map = IntArray(img.width * img.height).also { img.readPixels(it) }
            assertTrue("$yes in $name", map.count { it == want } > map.size / 2)
        }
    }
    /** Alpha's face is coral: every yes stands filled in its bright value, on light and on dark. */
    @Test fun everyYesWearsTheBotsBrightColourOnLight() = allowIs("coral", false)
    @Test fun everyYesWearsTheBotsBrightColourOnDark() = allowIs("coral", true)
}

/** The words of the approved design are read on what they stand on: 4.5 to 1 and more, on light and on dark. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ChatContrastTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private fun ratio(a: Color, b: Color) = (maxOf(a.luminance(), b.luminance()) + 0.05f) / (minOf(a.luminance(), b.luminance()) + 0.05f)

    @Test fun theQuietWordsTheAnswersAndThePicksAreRead() {
        val seen = mutableListOf<com.waifucave.moss.phone.ui.MossColors>()
        compose.setContent { for (dark in listOf(false, true)) MossTheme(dark) { seen.add(MossTheme.colors) } }
        compose.waitForIdle()
        assertEquals(2, seen.size)
        for (c in seen) {
            // Every ink words are written in, on every ground they stand on.
            for ((ink, colour) in listOf("text" to c.text, "secondary" to c.secondary, "quiet" to c.quiet, "red" to c.destructive, "needs you" to c.waitingText))
                for ((on, ground) in listOf("page" to c.background, "bubble" to c.botBubble, "soft" to c.softButton, "card" to c.card, "file" to c.cardGround, "code" to c.code, "grouped" to c.grouped))
                    assertTrue("$ink on $on ${if (c.dark) "dark" else "light"} ${ratio(colour, ground)}", ratio(colour, ground) >= 4.5f)
            assertTrue(ratio(c.secondary, c.barPill) >= 4.5f)
            assertTrue(ratio(Color.White, com.waifucave.moss.phone.ui.WaitingFill) >= 4.5f)
            // A line that came or went in a file's changes.
            for (tint in listOf(c.success, c.destructive)) assertTrue(ratio(c.text, tint.copy(alpha = 0.13f).compositeOver(c.background)) >= 4.5f)
            for ((name, ground) in listOf("page" to c.background, "bubble" to c.botBubble, "box" to c.messageBox, "file" to c.cardGround)) assertTrue("$name ${c.dark} ${ratio(c.quiet, ground)}", ratio(c.quiet, ground) >= 4.5f)
            // Deny, and the Details pill.
            val deny = c.text.copy(alpha = if (c.dark) 0.12f else 0.07f).compositeOver(c.messageBox)
            assertTrue("deny ${c.dark} ${ratio(c.quiet, deny)}", ratio(c.quiet, deny) >= 4.5f)
            val option = c.text.copy(alpha = if (c.dark) 0.15f else 0.08f).compositeOver(c.botBubble)
            assertTrue("an option left ${c.dark} ${ratio(c.quiet, option)}", ratio(c.quiet, option) >= 4.5f)
            for (name in CardPalette.NAMES + CardPalette.NEUTRAL) {
                val yes = CardPalette.answer(name, c.dark)!!
                assertTrue("$name yes ${c.dark}", ratio(CardPalette.inkFor(yes), yes) >= 4.5f)
                assertTrue("$name yes is seen in the box ${c.dark} ${ratio(yes, c.messageBox)}", ratio(yes, c.messageBox) >= 1.5f)
                val pick = CardPalette.readable(CardPalette.bubble(name, c.dark), option, c.dark)
                assertTrue("$name pick ${c.dark}", ratio(pick, option) >= 4.5f)
            }
        }
    }
}
