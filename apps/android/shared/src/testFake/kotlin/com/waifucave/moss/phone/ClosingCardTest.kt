package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertHasClickAction
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.ClosingCardView
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.vm.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The card an agent left as its turn ended: what it shows, the press on an answer, and the cross. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class ClosingCardTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val client = FakeEngineClient(Scenario.closingCard)
    private val row = SampleData.withClosing(SampleData.sessions.first { it.id == "c1" }, false)
    private val model = ConversationModel(ConversationModel.Source.OfSession(row), client)

    private fun show(card: ClosingCard = row.closing!!) {
        compose.setContent { MossTheme(dark = false) { ClosingCardView(card, model) } }
        compose.waitForIdle()
    }

    @Test fun itShowsTheRecapTheQuestionAndItsAnswersEachHighEnoughToPress() {
        show()
        for (words in listOf(row.closing!!.recap, row.closing!!.ask!!)) compose.onNodeWithText(words).assertIsDisplayed()
        row.closing!!.actions.forEachIndexed { i, words ->
            compose.onNodeWithTag("closing-answer-$i").assertHasClickAction().assertHeightIsAtLeast(44.dp)
            compose.onNodeWithText(words).assertIsDisplayed()
        }
        // The cross is read after them all.
        val cross = compose.onNodeWithTag("closing-away").fetchSemanticsNode().config
        assertEquals(listOf("Dismiss"), cross.getOrNull(SemanticsProperties.ContentDescription))
        assertEquals(1f, cross.getOrNull(SemanticsProperties.TraversalIndex))
        assertNotNull(cross.getOrNull(SemanticsActions.OnClick))
    }

    @Test fun aPressSendsTheAnswerAsThePersonsMessageAndTheCardIsGone() {
        show()
        compose.onNodeWithTag("closing-answer-1").performClick()
        compose.waitUntil(5_000) { client.sent.isNotEmpty() }
        compose.waitForIdle()
        assertEquals(listOf("c1" to "By starting point"), client.sent.map { it.first to it.second })
        assertTrue(client.putAway.isEmpty())
        compose.onNodeWithTag("closing-card").assertDoesNotExist()
    }

    @Test fun aPressThatDidNotGoLeavesTheCardAndSaysSo() {
        val fails = ConversationModel(ConversationModel.Source.OfSession(row), FakeEngineClient(Scenario.sendFails))
        compose.setContent { MossTheme(dark = false) { ClosingCardView(row.closing!!, fails) } }
        compose.onNodeWithTag("closing-answer-0").performClick()
        compose.waitUntil(5_000) { fails.errorText != null }
        assertEquals(PRESS_FAILED, fails.errorText)
        compose.onNodeWithTag("closing-card").assertIsDisplayed()
    }

    @Test fun theCrossPutsItAwayAndSendsNothing() {
        show()
        compose.onNodeWithTag("closing-away").performClick()
        compose.waitUntil(5_000) { client.putAway.isNotEmpty() }
        compose.waitForIdle()
        assertEquals(listOf("c1" to "card_k"), client.putAway)
        assertTrue(client.sent.isEmpty())
        compose.onNodeWithTag("closing-card").assertDoesNotExist()
    }

    @Test fun aRecapAloneHasNoAnswersAndTheNextCardStandsAnew() {
        var card by mutableStateOf(ClosingCard("one", "It is tidy."))
        compose.setContent { MossTheme(dark = false) { ClosingCardView(card, model) } }
        compose.onNodeWithTag("closing-answer-0").assertDoesNotExist()
        compose.onNodeWithTag("closing-away").performClick()
        compose.waitUntil(5_000) { client.putAway.isNotEmpty() }
        compose.waitForIdle()
        compose.onNodeWithTag("closing-card").assertDoesNotExist()
        compose.runOnIdle { card = ClosingCard("two", "The next one.") }
        compose.onNodeWithText("The next one.").assertIsDisplayed()
    }

    @Test fun aSessionWithItsQuestionNeedsThePerson() {
        assertEquals(SessionBadge.needsYou, row.badge)
        assertNotEquals(SessionBadge.needsYou, row.copy(closing = ClosingCard("one", "It is tidy."), needsYou = NeedsYou(0, 0)).badge)
    }
}
