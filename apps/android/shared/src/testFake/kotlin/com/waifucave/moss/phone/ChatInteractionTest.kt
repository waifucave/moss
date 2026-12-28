package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.width
import androidx.compose.ui.unit.dp
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.unit.height
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.waifucave.moss.phone.client.*
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.*
import com.waifucave.moss.phone.vm.*
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

class QuoteModelTest {
    @Test fun failedSendRetainsTheQuoteAndRetryUsesTheSameTextAndId() = runTest {
        val c = FakeEngineClient()
        val model = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots.first()), c)
        model.replyTo(ChatMessage("old", MessageRole.bot, "First line\nSecond line", 1))
        model.draft = "I agree."
        c.failNext = FakeEngineClient.Failure("offline")
        assertFalse(model.send())
        val failed = requireNotNull(model.failedSend)
        assertEquals("> First line Second line\n\nI agree.", failed.first)
        assertEquals("First line Second line", model.quote)
        model.retry()
        assertEquals(failed.first, c.sent.single().second)
        assertEquals(failed.second, c.sent.single().third)
        assertNull(model.quote)
        assertEquals("I agree.", MessageQuote.excerpt(failed.first))
        assertEquals(null to "> a\n> b", MessageQuote.split("> a\n> b"))
    }

    @Test fun onlyConfirmedLooksReachTheBotList() = runTest {
        val client = FakeEngineClient(FakeEngineClient.Scenario.quiet)
        val bots = BotsListModel(client, MemoryPinStore())
        bots.load()
        fun alpha() = bots.rows.first { it.id == "alpha" }.bot
        val before = alpha()
        val model = SettingsModel(client, "1", PhoneApp.moss, before, bots::savedLook)
        model.load()
        val entry = requireNotNull(model.entry("bot:alpha.material"))
        client.refuseNextSetting = "Try again"
        model.choose(entry, SettingValue.Text("glow"))
        assertEquals(before, alpha())
        model.choose(entry, SettingValue.Text("glow"))
        assertEquals(before.face?.copy(material = "glow"), alpha().face)
        assertEquals(alpha().face, client.bots().first { it.id == "alpha" }.face)
    }

    private fun shown(lines: List<OwnWorkListing.Line>) = lines.map { when (it) { is OwnWorkListing.Line.One -> it.look.outcome; is OwnWorkListing.Line.Quiet -> it.words } }

    @Test fun whatABotDidByItselfIsAListWithTheQuietLooksFolded() = runTest {
        val model = SettingsModel(FakeEngineClient(FakeEngineClient.Scenario.quiet), "1", PhoneApp.moss)
        val lines = requireNotNull(model.looks(SampleData.bots.first { it.id == "alpha" })).lines
        assertEquals(listOf("failed", "did", "Looked once more, nothing to do", "did", "Looked 9 more times, nothing to do"), shown(lines))
        val one = lines.map { (it as? OwnWorkListing.Line.One)?.look }
        assertEquals("Didn’t finish" to null, one[0]?.line to one[0]?.under)
        assertEquals("Three routes to Lisbon for March" to "Wrote: I looked at March: three ways to Lisbon.", one[1]?.line to one[1]?.under)
        assertEquals("Done, without a message to you", one[3]?.under)
        assertEquals(OwnWorkListing(emptyList()), model.looks(SampleData.bots.first { it.id != "alpha" }))
    }

    /** The Mac and the iPhone have the same rows. */
    @Test fun whatIsFoldedWhatStandsByItselfAndItsDays() {
        fun at(outcome: String, found: String? = null, said: String? = null) = OwnWorkLook(1, outcome, found, said)
        fun shown(vararg looks: OwnWorkLook) = shown(OwnWorkListing(looks.toList()).lines)
        assertEquals(emptyList<String>(), shown())
        assertEquals(listOf("Looked 3 times, nothing to do"), shown(at("nothing"), at("stopped"), at("failed")))
        assertEquals(listOf("Looked once, nothing to do"), shown(at("nothing")))
        assertEquals(listOf("running", "Looked once more, nothing to do", "did"), shown(at("running"), at("failed"), at("did")))
        assertEquals(listOf("stopped", "Looked 2 times, nothing to do"), shown(at("stopped"), at("nothing"), at("later")))
        assertEquals(listOf("did", "failed", "Looked once more, nothing to do"), shown(at("did"), at("failed", "x", "y"), at("failed", "x")))
        val now = 1_798_131_600_000L // 24 December 2026, 17:00 UTC
        val h = 3_600_000L
        val utc = java.time.ZoneId.of("UTC")
        val us = java.util.Locale.US
        assertEquals(listOf("Today 4:30 PM", "Wed", "Dec 18"), listOf(h / 2, 24 * h, 6 * 24 * h).map { OwnWorkLook(now - it, "did").day(now, utc, us) })
        assertEquals(listOf("Next look around 6 PM", "Next look tomorrow around 9 AM", "Next look Sat around 9 AM"),
            listOf(h * 11 / 10, 16 * h, 40 * h).map { OwnWorkListing.nextWords(now + it, now, utc, us) })
    }

    @Test fun appSearchExcludesBotRowsAndLookIsFirst() = runTest {
        val model = SettingsModel(FakeEngineClient(FakeEngineClient.Scenario.quiet), "1", PhoneApp.moss)
        model.load()
        assertTrue(model.appSections.flatMap { it.entries }.none { it.belongs is SettingBelongs.Bot })
        assertEquals(listOf("look", "conversation"), model.botTabs("alpha").map { it.id })
        assertEquals(listOf("bot:alpha.name", "bot:alpha.shape", "bot:alpha.color", "bot:alpha.material", "bot:alpha.eyes", "bot:alpha.temper"), model.botTabs("alpha").first().entries.map { it.id })
        val material = requireNotNull(model.entry("bot:alpha.material"))
        assertEquals(listOf("Flat", "Glow", "Clay", "Glass", "Fold"), model.choices(material).map { it.title })
        model.choose(material, SettingValue.Text("glow"))
        assertEquals(SettingValue.Text("glow"), model.entry(material.id)?.value)
        assertTrue(model.botTabs("juniper").all { it.entries.isEmpty() })
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class ChatInteractionTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private fun chat(top: Boolean = true): FakeEngineClient {
        val l = FakeLaunch.of(AppLaunch.Screen.conversation, scenario = FakeEngineClient.Scenario.quiet, scrollTop = top).still()
        val c = l.client()
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) {
                MossApp(c, l.launch, false)
            }
        }
        compose.waitForIdle()
        return c
    }

    @Test fun onlyTheLatestAcknowledgedMessageIsReadAsSeen() {
        val c = chat(top = false)
        compose.runOnIdle { c.hear("s_alpha", ChatMessage("seen-a", MessageRole.user, "First", SampleData.now + 1, delivery = Delivery.Taken)) }
        compose.onNodeWithContentDescription("You: First. Seen").assertIsDisplayed()
        compose.runOnIdle { c.hear("s_alpha", ChatMessage("seen-b", MessageRole.user, "Second", SampleData.now + 2)) }
        compose.onNodeWithContentDescription("You: First. Seen").assertDoesNotExist()
        compose.onNodeWithContentDescription("You: Second").assertIsDisplayed()
    }

    @Test fun incomingActivityKeepsTheReadersPlaceUntilTheyJump() {
        val c = chat()
        val first = compose.onNodeWithContentDescription("You: Can you ship the docs fix tonight?")
        first.assertIsDisplayed()
        compose.onNodeWithContentDescription("Go to the end").assertIsDisplayed()
        compose.runOnIdle { c.startTurn("s_alpha") }
        compose.onNodeWithContentDescription("Thinking, go to the end").assertIsDisplayed()
        first.assertIsDisplayed()
        compose.runOnIdle { c.finishTurn("s_alpha", "Here is the final answer.") }
        first.assertIsDisplayed()
        compose.onNodeWithContentDescription("Answer ready, go to the end").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Here is the final answer.", substring = true).assertIsDisplayed()
        compose.onNodeWithTag("jump-to-end").assertDoesNotExist()
    }

    @Test fun aRealScrollUpStopsFollowingAndMyMessageGoesToTheEnd() {
        val c = chat(top = false)
        // Begin in the visible messages, below the floating header and above the composer.
        compose.onNodeWithTag("conversation-list").performTouchInput {
            swipeDown(startY = bottom * .30f, endY = bottom * .80f, durationMillis = 450)
        }
        compose.waitForIdle()
        compose.onNodeWithTag("jump-to-end").assertIsDisplayed()
        compose.runOnIdle { c.finishTurn("s_alpha", "A later reply") }
        compose.onNodeWithText("Answer").assertIsDisplayed()
        compose.runOnIdle { c.hear("s_alpha", ChatMessage("my-new-message", MessageRole.user, "Continue now", SampleData.now + 1000)) }
        compose.waitForIdle()
        compose.onNodeWithText("Continue now").assertIsDisplayed()
        compose.onNodeWithTag("jump-to-end").assertDoesNotExist()
    }

    @Test fun openingTheComposerKeepsTheReadersPlaceAndATapClosesIt() {
        chat()
        compose.onNodeWithTag("jump-to-end").assertIsDisplayed()
        val start = compose.onNodeWithContentDescription("You: Can you ship the docs fix tonight?").fetchSemanticsNode().boundsInRoot.top
        compose.onNode(hasSetTextAction()).performTouchInput { click(center) }
        compose.waitForIdle()
        compose.onNode(hasSetTextAction()).assertIsFocused()
        compose.onNodeWithTag("jump-to-end").assertIsDisplayed()
        compose.onNodeWithContentDescription("You: Can you ship the docs fix tonight?").assertIsDisplayed()
        assertEquals(start, compose.onNodeWithContentDescription("You: Can you ship the docs fix tonight?").fetchSemanticsNode().boundsInRoot.top, 1f)
        compose.onNodeWithTag("conversation-list").performTouchInput { click(center) }
        compose.onNode(hasSetTextAction()).assertIsNotFocused()
    }

    @Test fun dotsFollowTheBotTurnAtTheEnd() {
        val c = chat(top = false)
        compose.runOnIdle { c.startTurn("s_alpha") }
        compose.onNodeWithTag("thinking-bubble").assertIsDisplayed()
        compose.onNodeWithText("Working").assertDoesNotExist()
        compose.onNodeWithTag("jump-to-end").assertDoesNotExist()
        compose.runOnIdle { c.finishTurn("s_alpha", "All done now") }
        compose.onNodeWithTag("thinking-bubble").assertDoesNotExist()
        compose.onNodeWithTag("jump-to-end").assertDoesNotExist()
    }

    /** The bubble is one line high whatever the step says, and never wider than a bubble; a long step is cut. */
    @Test fun theThinkingBubbleIsOneLineWhateverTheStepSays() {
        val c = chat(top = false)
        compose.runOnIdle { c.startTurn("s_alpha") }
        fun size() = compose.onNodeWithTag("thinking-bubble").fetchSemanticsNode().size
        val start = size()
        assertTrue(start.width > 0)
        val page = compose.onNodeWithTag("conversation-list").fetchSemanticsNode().size.width
        for (step in listOf("Listing OpenCode's models", "Comparing every train and every flight between two towns", "Thinking")) {
            compose.runOnIdle { c.step("s_alpha", step) }
            later(ThinkingLine.READS + 4_000)
            assertEquals(step, start.height, size().height)
            assertTrue(step, size().width <= page * .75f)
        }
    }

    /** The clock what comes is timed by goes with the test's own. */
    private fun later(ms: Long) { compose.mainClock.advanceTimeBy(ms + 100); compose.waitForIdle() }
    private val clock = Uptime.now
    @Before fun ownClock() { Uptime.now = { compose.mainClock.currentTime } }
    @After fun clockBack() { Uptime.now = clock }

    /** The answer, and a card, stand instead of the thinking bubble at once; work after the answer has its bubble again, a moment later. */
    @Test fun theAnswerTakesTheLinesPlaceAtOnce() {
        val c = chat(top = false)
        compose.runOnIdle { c.startTurn("s_alpha"); c.step("s_alpha", "Starting OpenCode") }
        compose.onNodeWithTag("thinking-bubble").assertIsDisplayed()
        compose.runOnIdle { c.reply("s_alpha", "It is running.") }
        compose.onNodeWithTag("thinking-bubble").assertDoesNotExist()
        compose.onNodeWithText("It is running.").assertIsDisplayed()
        compose.runOnIdle { c.step("s_alpha", null) }
        compose.onNodeWithTag("thinking-bubble").assertDoesNotExist()
        compose.runOnIdle { c.step("s_alpha", "Checking the environments") }
        later(ThinkingLine.SOON)
        compose.onNodeWithTag("thinking-bubble").assertIsDisplayed()
    }

    @Test fun leftSwipeQuotesAndCancelClearsTheStrip() {
        chat()
        compose.onNodeWithContentDescription("You: Can you ship the docs fix tonight?").performTouchInput { swipeLeft() }
        compose.onNodeWithTag("reply-preview").assertIsDisplayed()
        compose.onNodeWithContentDescription("Cancel reply").performClick()
        compose.onNodeWithTag("reply-preview").assertDoesNotExist()
    }

    /** The bubble stays where it is as the swipe is recognised and goes with the finger from there; how far counts from the touch. */
    @Test fun aSwipedMessageGoesWithTheFingerWithoutAJump() {
        chat()
        val message = compose.onNodeWithContentDescription("You: Can you ship the docs fix tonight?")
        fun left() = message.fetchSemanticsNode().boundsInRoot.left
        val stood = left()
        var recognised = 0f
        var far = 0f
        message.performTouchInput {
            recognised = viewConfiguration.touchSlop + 1f
            far = 60.dp.toPx()
            down(center)
            moveBy(Offset(-recognised, 0f))
        }
        compose.waitForIdle()
        assertEquals("nothing jumps as the swipe is recognised", stood, left(), 1f)
        message.performTouchInput { moveBy(Offset(-20f, 0f)) }
        compose.waitForIdle()
        assertEquals("it goes with the finger", stood - 20f, left(), 1f)
        message.performTouchInput { moveBy(Offset(-(far - recognised - 20f) - 1f, 0f)); up() }
        compose.waitForIdle()
        compose.onNodeWithTag("reply-preview").assertIsDisplayed()
        assertEquals("and stands where it was afterwards", stood, left(), 1f)
    }

    @Test fun holdingAMessageShowsReplyAndCopyOnly() {
        chat()
        compose.onNodeWithContentDescription("You: Can you ship the docs fix tonight?").performTouchInput { longClick(Offset(width - 40f, height / 2f)) }
        // It comes over the page in a window of its own.
        compose.waitForIdle(); compose.mainClock.advanceTimeBy(1_000); compose.waitForIdle()
        compose.onNodeWithText("Copy").assertIsDisplayed()
        compose.onNodeWithText("Reply").assertIsDisplayed()
        compose.onNodeWithTag("message-menu").onChildren().assertCountEquals(2)
        compose.onNodeWithText("Select text").assertDoesNotExist()
    }

    @Test fun swipingRightFromTheMiddleOpensTheRail() {
        chat()
        compose.onNodeWithTag("conversation-list").performTouchInput {
            swipe(start = center, end = centerRight, durationMillis = 250)
        }
        compose.waitForIdle()
        compose.onNodeWithTag("bot-rail").assertIsDisplayed()
    }

    @Test fun draggingDownCollapsesTheComposerWithoutLosingTheDraft() {
        val l = FakeLaunch.of(AppLaunch.Screen.session, scenario = FakeEngineClient.Scenario.composerControls,
            openID = "c2", composer = FakeComposer(draft = "Continue here", focus = true)).still()
        val c = l.client()
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) {
                MossCodeApp(c, l.launch, false)
            }
        }
        compose.onNodeWithTag("composer-input").performTouchInput { click(center) }
        compose.onNodeWithTag("composer-input").assertIsFocused()
        compose.onNodeWithTag("session-controls").assertIsDisplayed()
        compose.onNodeWithTag("composer-row").performTouchInput { swipeDown() }
        compose.waitForIdle()
        compose.onNodeWithTag("composer-input").assertIsNotFocused()
        compose.onNodeWithTag("session-controls").assertDoesNotExist()
        compose.onNodeWithText("Continue here").assertIsDisplayed()
    }

    @Test fun bottomTabsAreCentredNamedAndSelectable() {
        chat()
        val row = compose.onNodeWithTag("phone-tabs").getBoundsInRoot()
        val screen = compose.onRoot().getBoundsInRoot()
        assertEquals((screen.left + screen.right).value, (row.left + row.right).value, 1f)
        for (tab in botTabs) {
            val item = compose.onNodeWithTag("tab-" + tab.name)
            item.assertContentDescriptionEquals(tab.title)
            val bounds = item.getBoundsInRoot()
            assertTrue(bounds.width.value in 80f..90f && bounds.height.value in 44f..48f)
        }
        compose.onNodeWithTag("tab-Chat").assertIsSelected()
        compose.onNodeWithTag("tab-Routines").performClick()
        compose.onNodeWithTag("tab-Routines").assertIsSelected()
    }

    @Test fun botTabsKeepTheChatPositionAndUseTheCurrentBot() {
        chat()
        val first = compose.onNodeWithContentDescription("You: Can you ship the docs fix tonight?")
        val y = first.fetchSemanticsNode().boundsInRoot.top
        compose.onNodeWithTag("tab-Library").performClick()
        compose.onNodeWithTag("tab-Library").assertIsSelected()
        compose.onNodeWithTag("tab-Chat").assertIsNotSelected()
        compose.onNodeWithContentDescription("Routines").performClick().assertIsSelected()
        compose.onNodeWithTag("routines").performScrollToNode(hasAnyDescendant(hasText("Morning brief")))
        compose.onNodeWithContentDescription("Chat").performClick().assertIsSelected()
        compose.waitForIdle()
        assertEquals(y, first.fetchSemanticsNode().boundsInRoot.top, 1f)
    }

    @Test fun tappingTheHeaderOpensTheBotsLookAndName() {
        chat()
        compose.onNodeWithTag("bot-top-title").performClick()
        compose.onNodeWithText("Customize").assertIsDisplayed()
        compose.onNodeWithTag("look-preview").assertIsDisplayed()
        compose.onNodeWithText("Instructions").assertDoesNotExist()
    }

    @Test fun theRoutinesTabHasEveryBotsCardAndOneIsPausedInItsForm() {
        chat()
        compose.onNodeWithTag("tab-Routines").performClick()
        compose.onNodeWithTag("routines-of-luna").assertExists()
        compose.onNodeWithTag("routines-Paused").performClick()
        compose.onNodeWithText("Weekly review").assertIsDisplayed()
        compose.onNodeWithText("Morning brief").assertDoesNotExist()
        compose.onNodeWithTag("routines-Active").performClick()
        compose.onNodeWithTag("routines").performScrollToNode(hasAnyDescendant(hasTestTag("routine-edit-morning")))
        compose.onNodeWithTag("routine-edit-morning").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("routine-pause").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("routine-pause").performScrollTo().performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("routines-Paused").performClick()
        compose.onNodeWithText("Morning brief").assertIsDisplayed()
    }

    @Test fun aRoutinesNameIsWrittenOnAndItsDaysAreOfOneSize() {
        chat()
        compose.onNodeWithTag("tab-Routines").performClick()
        compose.onNodeWithTag("routines").performScrollToNode(hasAnyDescendant(hasTestTag("routine-edit-morning")))
        compose.onNodeWithTag("routine-edit-morning").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("routine-name").fetchSemanticsNodes().isNotEmpty() }
        val sizes = listOf("Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday").map { compose.onNodeWithContentDescription(it).fetchSemanticsNode().size }
        assertTrue("$sizes", sizes.maxOf { it.height } == sizes.minOf { it.height } && sizes.maxOf { it.width } - sizes.minOf { it.width } <= 1)
        val name = "Morning brief of what is due today, what can wait and who wrote"
        compose.onNodeWithTag("routine-name").performTextReplacement(name)
        compose.onNodeWithTag("routine-name").assertTextContains(name)
        compose.onNodeWithText("Save").assertIsEnabled()
    }

    @Test fun aLongAskedQuestionIsReadToItsEndByAPress() {
        val long = (1..12).joinToString("\n") { "Line $it of the question" }
        compose.setContent { MossTheme(false) { AskedQuestionRow(AskedQuestion("ask_long", text = long, state = QuestionState.Answered), "Luna") } }
        val row = compose.onNodeWithTag("asked-question")
        val short = row.fetchSemanticsNode().size.height
        row.performClick()
        compose.waitForIdle()
        assertTrue("the rest of it shows", row.fetchSemanticsNode().size.height > short * 1.4)
        row.performClick()
        compose.waitForIdle()
        assertEquals(short, row.fetchSemanticsNode().size.height)
    }

    @Test fun materialSwatchesFollowAllSixOfferedChoices() {
        val choices = (1..6).map { SettingChoice(SettingValue.Text("finish-$it"), "Finish $it") }
        var chosen: SettingChoice? = null
        compose.setContent {
            MossTheme(false) {
                CompositionLocalProvider(LocalStill provides true) {
                    MaterialSwatches(SampleData.bots.first(), choices, choices.first().value, true) { chosen = it }
                }
            }
        }
        compose.onNodeWithTag("material-finish-1").assertIsSelected()
        choices.forEach { choice ->
            compose.onNodeWithTag("material-" + choice.value.editableText).assertIsDisplayed().performClick()
            compose.runOnIdle { assertEquals(choice, chosen) }
        }
    }

    @Test fun holdingTheHeaderOpensTheBotsSettingsWithoutItsLook() {
        chat()
        compose.onNodeWithTag("bot-top-face", useUnmergedTree = true).performTouchInput { longClick() }
        compose.onNodeWithText("Conversation").assertIsSelected()
        for (tab in listOf("Instructions", "Memory")) compose.onNodeWithText(tab).assertExists()
        compose.onNodeWithText("Look").assertDoesNotExist()
        compose.onNodeWithTag("look-preview").assertDoesNotExist()
        compose.onNodeWithText("This phone").assertDoesNotExist()
    }

    @Test fun waitingForTheComputerNeedsNoConfirmationButton() {
        val l = FakeLaunch.of(AppLaunch.Screen.pairWords).still()
        val c = l.client()
        compose.setContent { MossApp(c, l.launch, false) }
        compose.waitForIdle()
        compose.onNodeWithText("Waiting for Studio").assertIsDisplayed()
        compose.onNodeWithText("They match").assertDoesNotExist()
        assertEquals(1, c.confirmationCount)
    }
}
