package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.waifucave.moss.phone.client.*
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** A card under a finger stays where it is, one nobody touches isn't pushed away, and what is said where this phone can't answer. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class CardHoldTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private fun open(scenario: FakeEngineClient.Scenario): FakeEngineClient {
        val launch = FakeLaunch.of(AppLaunch.Screen.session, scenario, openID = "c1").still()
        val client = launch.client()
        compose.setContent { CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) { MossCodeApp(client, launch.launch, false) } }
        compose.waitForIdle()
        return client
    }
    private val card get() = compose.onNodeWithTag("transcript-card-card_9f8e7d6c")
    private fun top() = card.fetchSemanticsNode().boundsInRoot.top
    private fun there(n: Int) = compose.onAllNodesWithText("Section $n is done", substring = true).fetchSemanticsNodes().isNotEmpty()

    @Test fun anAnswerThatComesInDoesNotPushACardAway() {
        val c = open(FakeEngineClient.Scenario.heldCard)
        val stood = top()
        compose.runOnIdle { c.hear("c1", SampleHeldCard.answer(1)) }
        compose.waitUntil(10_000) { there(1) }
        assertEquals(stood, top(), 1f)
    }

    @Test fun underAFingerItStaysAndWhatCameStandsThereAfterwards() {
        val c = open(FakeEngineClient.Scenario.heldCard)
        val stood = top()
        card.performTouchInput { down(topCenter + androidx.compose.ui.geometry.Offset(0f, 30f)) }
        compose.runOnIdle { c.hear("c1", SampleHeldCard.answer(1)); c.hear("c1", SampleHeldCard.answer(2)) }
        compose.waitForIdle()
        assertFalse(there(1))
        assertEquals(stood, top(), 0.5f)
        card.performTouchInput { up() }
        compose.waitUntil(10_000) { there(2) }
        assertEquals(stood, top(), 1f)
    }

    @Test fun theAnswersOfACardWhoseEnvironmentIsThereCanBePressed() {
        open(FakeEngineClient.Scenario.heldCard)
        compose.mainClock.advanceTimeBy(5_000)
        compose.onNodeWithContentDescription("Allow").assertIsEnabled()
        compose.onNodeWithContentDescription("Deny").assertIsEnabled()
    }

    @Test fun aCardSaysThatItsEnvironmentIsAway() {
        val c = open(FakeEngineClient.Scenario.cardAway)
        compose.onNodeWithTag("card-away", useUnmergedTree = true).assertExists()
        compose.onNodeWithText("Laptop can’t be reached now. You can answer once it is back.", useUnmergedTree = true).assertExists()
        // Longer than a card new to the screen holds its answers back: they rest because nobody is there to take them.
        compose.mainClock.advanceTimeBy(5_000)
        compose.onNodeWithContentDescription("Allow").assertIsNotEnabled()
        compose.onNodeWithContentDescription("Deny").assertIsNotEnabled()
        compose.runOnIdle { c.raise(SampleHeldCard.card(away = true).copy(away = null)) }
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("card-away", useUnmergedTree = true).fetchSemanticsNodes().isEmpty() }
        compose.waitUntil(10_000) { compose.onAllNodes(hasContentDescription("Deny") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
    }

    @Test fun whereThisPhoneCannotAnswerItSaysWhere() {
        open(FakeEngineClient.Scenario.answerThere)
        compose.onNodeWithText("Answer this on Laptop.", useUnmergedTree = true).assertExists()
        val waits = SampleHeldCard.sessions(there = true).first { it.id == "c1" }
        assertEquals("Laptop", answerThere(waits, "Studio", emptyList()))
        assertNull("the card is here", answerThere(waits, "Studio", listOf(SampleHeldCard.card(away = false))))
        assertNull("a question is answered here", answerThere(waits.copy(needsYou = NeedsYou(0, 1)), "Studio", emptyList()))
        assertNull(answerThere(SampleHeldCard.sessions(there = false).first { it.id == "c1" }, "Studio", emptyList()))
    }
}
