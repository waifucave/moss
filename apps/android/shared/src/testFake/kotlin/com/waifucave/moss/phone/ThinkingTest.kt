package com.waifucave.moss.phone

import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.ChatMessage
import com.waifucave.moss.phone.model.EngineEvent
import com.waifucave.moss.phone.model.MessageRole
import com.waifucave.moss.phone.model.ThinkingBlock
import com.waifucave.moss.phone.vm.ConversationModel
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * MOSS Code's reasoning rows (the desktop's `ThinkingRow`, in meaning), the iPhone's `ThinkingTests` case for case: the action
 * as the title, "Thinking" or "Thought" only when there is none, the time once done, the text behind a press, a hidden block
 * said in one line, and one row per block, updated where it is as the block streams and closes.
 */
class ThinkingTest {
    private fun row(block: ThinkingBlock, at: Long = 100) =
        ChatMessage(ThinkingBlock.messageId("c1", block.blockId), MessageRole.thinking, "", at, thinking = block)

    @Test fun theTitleIsTheActionWhileItRunsAndGainsTheTimeOnceDone() {
        assertEquals("Reading the files", ThinkingBlock("b1", live = true, title = "Reading the files").label(turnRunning = true))
        assertEquals("Reading the files · 6s", ThinkingBlock("b1", live = false, title = "Reading the files", text = "Let me read.", durationMs = 6_200).label(true))
        assertEquals("Reading the files", ThinkingBlock("b1", live = false, title = "Reading the files").label(false))
    }

    @Test fun withNoTitleItSaysThinkingThenThought() {
        assertEquals("Thinking", ThinkingBlock("b", live = true).label(true))
        assertEquals("Thought it through · 41s", ThinkingBlock("b", live = false, text = "x", durationMs = 41_000).label(false))
        assertEquals("Thought", ThinkingBlock("b", live = false, text = "x").label(false))
        // A block whose turn ended without closing reads as done, never as thinking forever.
        assertEquals("Thought", ThinkingBlock("b", live = true).label(false))
        assertFalse(ThinkingBlock("b", live = true).isRunning(false))
    }

    @Test fun durationsReadAsTheDesktopsDo() {
        assertEquals("1s", ThinkingBlock.duration(200))
        assertEquals("12s", ThinkingBlock.duration(12_400))
        assertEquals("3 min", ThinkingBlock.duration(3 * 60_000))
        assertEquals("1 h", ThinkingBlock.duration(3_600_000))
        assertEquals("1 h 5 min", ThinkingBlock.duration(3_900_000))
    }

    @Test fun openingShowsTheTextAndAHiddenBlockSaysSo() {
        val done = ThinkingBlock("b", live = false, title = "Planning", text = "  First read the schema.\n\nThen the tests.  ", truncated = true, durationMs = 4_000)
        assertTrue(done.canOpen(false))
        assertEquals("First read the schema.\n\nThen the tests.", done.body)
        val hidden = ThinkingBlock("h", live = false, hidden = true, durationMs = 3_000)
        assertTrue(hidden.canOpen(false))
        assertEquals("The provider kept this reasoning hidden.", hidden.body)
        // Still running: nothing to open yet. Done with nothing to show and not hidden: no press, never an empty body.
        assertFalse(ThinkingBlock("b", live = true, title = "Reading").canOpen(true))
        assertFalse(ThinkingBlock("b", live = false, title = "Reading").canOpen(false))
    }

    @Test fun theClosingBlockReplacesTheLiveRowAndKeepsItsTitle() {
        val live = ThinkingBlock("b", live = true, title = "Reading the files")
        assertEquals("a delta with no title leaves it unchanged", "Reading the files", live.merged(ThinkingBlock("b", live = true)).title)
        assertEquals("Checking the tests", live.merged(ThinkingBlock("b", live = true, title = "Checking the tests")).title)
        val closed = live.merged(ThinkingBlock("b", live = false, text = "All of it.", durationMs = 2_000))
        assertEquals(ThinkingBlock("b", live = false, title = "Reading the files", text = "All of it.", durationMs = 2_000), closed)
        assertEquals("nothing after the close changes it", closed, closed.merged(ThinkingBlock("b", live = true, title = "late")))
        // The last kind seen is the block's.
        assertTrue(ThinkingBlock("b", live = true).merged(ThinkingBlock("b", live = true, hidden = true)).hidden)
    }

    @Test fun oneRowPerBlockUpdatedWhereItIsAndNeverAReread() = runTest {
        val c = FakeEngineClient()
        val m = ConversationModel(ConversationModel.Source.OfSession(SampleData.sessions.first { it.id == "c1" }), c)
        m.load()
        val before = m.messages.size
        val reads = c.historyCalls.size
        m.apply(EngineEvent.Message("c1", row(ThinkingBlock("b", live = true), at = 100)))
        m.apply(EngineEvent.Message("c1", ChatMessage("c1#9", MessageRole.agent, "Done.", 150)))
        // Its later events arrive with other times (a live event is stamped when it is sent): still the same row, in place.
        m.apply(EngineEvent.Message("c1", row(ThinkingBlock("b", live = true, title = "Reading the files"), at = 120)))
        m.apply(EngineEvent.Message("c1", row(ThinkingBlock("b", live = false, text = "Read them all.", durationMs = 5_000), at = 130)))
        assertEquals(before + 2, m.messages.size)
        assertEquals(ThinkingBlock("b", live = false, title = "Reading the files", text = "Read them all.", durationMs = 5_000), m.messages[before].thinking)
        assertEquals("Done.", m.messages[before + 1].text)
        assertEquals("a row's update reads nothing again", reads, c.historyCalls.size)
    }

    @Test fun anOlderEngineSendsNoBlocksAndThereAreNoRows() = runTest {
        val c = FakeEngineClient()
        val m = ConversationModel(ConversationModel.Source.OfSession(SampleData.sessions.first { it.id == "c1" }), c)
        m.load()
        m.apply(EngineEvent.Message("c1", ChatMessage("c1#9", MessageRole.agent, "Done.", 150)))
        assertFalse(m.messages.any { it.role == MessageRole.thinking || it.thinking != null })
    }

    @Test fun thePicturesScenarioHoldsEachKindOfRow() {
        val rows = SampleData.thinkingConversation().mapNotNull { it.thinking }
        assertEquals(listOf(
            "Reading the pairing test and its fixtures · 6s", "Thought it through · 3s", "Thought it through · 41s",
            "Checking that all fifty runs pass before the timeout and the retry budget run out",
        ), rows.map { it.label(true) })
        assertEquals(1, rows.count { it.hidden })
        assertEquals(1, rows.count { it.isRunning(true) })
    }
}
