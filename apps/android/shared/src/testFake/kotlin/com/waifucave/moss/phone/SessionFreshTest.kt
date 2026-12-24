package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.waifucave.moss.phone.client.*
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.*
import com.waifucave.moss.phone.vm.*
import com.waifucave.moss.phone.vm.FreshMarks.Row
import com.waifucave.moss.phone.vm.FreshMarks.Shown
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** What is new to the person in a coding session, on the phone as on the desktop. */
class SessionFreshTest {
    private fun mine(n: Long) = Row("r$n", n, mine = true)
    private fun answer(n: Long) = Row("r$n", n, reply = true)

    @Test fun whatCameSinceStandsAfterTheLineAndIsCounted() {
        val marks = FreshMarks()
        val rows = listOf(mine(1), answer(4), Row("r6", 6), answer(8), answer(9))
        marks.settle(rows, 4, atEnd = false)
        assertEquals(Shown("r6", 2, "r6"), marks.shown(rows, false))
        // One came into view: it is read, the other still counts, and the line stays.
        marks.sees(8)
        assertEquals(Shown("r6", 1, "r9"), marks.shown(rows, false))
        // At the end all is read, and it is told once.
        marks.settle(rows, 4, atEnd = true)
        assertEquals(Shown("r6", 0, null), marks.shown(rows, false))
        assertEquals(9L, marks.tells(4))
        assertNull(marks.tells(4))
    }

    @Test fun aSessionNeverOpenedHasNothingMarkedAsNew() {
        val marks = FreshMarks()
        val rows = listOf(mine(1), answer(4))
        marks.settle(rows, null, atEnd = false)
        assertEquals(Shown(), marks.shown(rows, false))
        // What comes while they read further up is new all the same: that needs nothing of the environment.
        marks.settle(rows + answer(7), null, atEnd = false)
        assertEquals(Shown("r7", 1, "r7"), marks.shown(rows + answer(7), false))
    }

    @Test fun theirOwnWordsAndAnotherDeviceTakeTheLineAway() {
        val rows = listOf(mine(1), answer(4), answer(6))
        val marks = FreshMarks()
        marks.settle(rows, 4, atEnd = false)
        assertEquals("r6", marks.shown(rows, false).line)
        marks.settle(rows, 6, atEnd = false)
        assertEquals("seen to its end on another device", Shown(), marks.shown(rows, false))
        val more = rows + answer(8)
        marks.settle(more, 6, atEnd = false)
        assertEquals("r8", marks.shown(more, false).line)
        marks.settle(more + mine(9), 6, atEnd = false)
        assertEquals("they wrote", Shown(), marks.shown(more + mine(9), false))
    }

    @Test fun theLineWaitsForThePageItBelongsOnAndTakesAThoughtAlong() {
        val marks = FreshMarks()
        val late = listOf(Row("thought", null), answer(30))
        marks.settle(late, 4, atEnd = false)
        assertNull("the pages before it aren't read yet", marks.shown(late, true).line)
        assertEquals("the thought came with the answer after it", "thought", marks.shown(listOf(mine(1), answer(4)) + late, true).line)
    }

    @Test fun theEndSeenHereIsToldAndAnotherDevicesIsHeard() = runTest {
        val c = FakeEngineClient(FakeEngineClient.Scenario.newReplies)
        val m = ConversationModel(ConversationModel.Source.OfSession(c.sessions().first { it.id == "c1" }), c)
        m.load()
        val fresh = m.fresh!!
        fresh.look(m.messages, m.hasEarlier, here = true, atEnd = false)
        assertEquals(Shown("c1#14", 2, "c1#14"), fresh.shown)
        fresh.say()
        assertEquals("they haven't seen the end", emptyList<Any>(), c.markedSeen)
        fresh.look(m.messages, m.hasEarlier, here = true, atEnd = true)
        fresh.say()
        assertEquals(listOf("c1" to 19L), c.markedSeen)
        // More came while they read further up, and they saw it on their Mac.
        m.apply(EngineEvent.Message("c1", ChatMessage("c1#24", MessageRole.agent, "Done.", 1)))
        fresh.look(m.messages, m.hasEarlier, here = true, atEnd = false)
        assertEquals(Shown("c1#24", 1, "c1#24"), fresh.shown)
        c.seeElsewhere("c1", 24)
        m.apply(EngineEvent.SessionChanged(c.sessions().first { it.id == "c1" }))
        assertEquals(Shown(), fresh.shown)
        fresh.say()
        assertEquals("what another device saw isn't told again", 1, c.markedSeen.size)
    }

    @Test fun aBotAndAnArchivedSessionHaveNoMarks() {
        val c = FakeEngineClient()
        assertNull(ConversationModel(ConversationModel.Source.OfBot(SampleData.bots[0]), c).fresh)
        assertNull(ConversationModel(ConversationModel.Source.OfSession(SampleData.sessions[0].copy(archived = true)), c).fresh)
    }

    /** The line's colour reads on the conversation's ground whatever seam the person picked. */
    @Test fun thePersonsColourReadsOnItsGround() {
        for (seam in listOf(Color(0xFFFFF266), Color(0xFF1A1A59), Color(0xFFE76F81))) for (ground in listOf(Color.White, Color(0xFF121212))) {
            val a = readableOn(seam, ground).luminance(); val b = ground.luminance()
            assertTrue((maxOf(a, b) + .05f) / (minOf(a, b) + .05f) >= 4.5f)
        }
    }
}

/** The same in the app: counted on the way down, and marked in the conversation. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class SessionFreshScreenTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun theWayDownCountsWhatIsNewAndGoesToItsBeginning() {
        val launch = FakeLaunch.of(AppLaunch.Screen.session, FakeEngineClient.Scenario.newReplies, scrollTo = "c1#2", openID = "c1").still()
        val client = launch.client()
        compose.setContent { CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) { MossCodeApp(client, launch.launch, false) } }
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("jump-to-end").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("jump-to-end").assertContentDescriptionEquals("2 new replies").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("new-line").assertIsDisplayed()
        compose.waitUntil(10_000) { compose.onAllNodesWithContentDescription("2 new replies").fetchSemanticsNodes().isEmpty() }
    }
}
