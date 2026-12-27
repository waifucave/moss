package com.waifucave.moss.phone.engine

import com.waifucave.moss.phone.model.MessageRole
import com.waifucave.moss.phone.model.ThinkingBlock
import com.waifucave.moss.phonecore.ItemKind
import com.waifucave.moss.phonecore.SessionItem
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * The core's reasoning block (`ItemKind.Thinking`) as the conversation's row, through `Typed` (what the real client calls): one id
 * per block (not the event's seq, which a live event borrows), the engine's title, the text and the time once closed, a hidden
 * block said so; none in a bot's conversation; what the core can't type is no row.
 */
class ThinkingMappingTest {
    private fun item(seq: Int, kind: ItemKind) = SessionItem("c1#$seq", "c1", seq.toULong(), 1_000L, false, kind)
    private fun thinking(live: Boolean, title: String?, text: String = "", hidden: Boolean = false, truncated: Boolean = false, durationMs: Long? = null) =
        ItemKind.Thinking("acp-th-1", live, title, text, hidden, truncated, durationMs)

    @Test fun hiddenRoutineNotificationsHaveNoRowAndReportsKeepTheirTitle() {
        for (bot in listOf(true, false)) {
            assertNull(Typed.message(item(20, ItemKind.Other("routine_notification")), bot) { null })
            val report = Typed.message(item(21, ItemKind.Routine("Morning brief", "**Ready**", false)), bot) { null }!!
            assertEquals("Morning brief", report.title)
            assertEquals("**Ready**", report.text)
            assertEquals(true, report.markdownOnly)
        }
    }

    /** What a page is read back to: words and files, not a turn's work, a note or what only the bot is told. */
    @Test fun aPageIsReadBackToWhatWasSaid() {
        val user = ItemKind.User("Go on", null, null, null, emptyList())
        assertEquals(true, Typed.isSaid(item(1, user), true))
        assertEquals(true, Typed.isSaid(item(2, ItemKind.Assistant("Done.", emptyList(), null)), true))
        assertEquals(false, Typed.isSaid(item(3, ItemKind.Assistant(" ", emptyList(), null)), true))
        assertEquals("a routine's report is the person's to read", true, Typed.isSaid(item(3, ItemKind.Routine("Morning brief", "Ready", false)), true))
        for (kind in listOf(ItemKind.Other("tool_call"), ItemKind.Other("tool_result"), thinking(false, "Looked"), ItemKind.TurnEnded("aborted"), ItemKind.MessageGone(true),
            ItemKind.FromBot("luna", "For you"))) for (bot in listOf(true, false)) if (bot || kind !is ItemKind.FromBot) assertEquals("$kind", false, Typed.isSaid(item(4, kind), bot))
    }

    @Test fun aLiveBlockAndItsCloseAreOneRow() {
        val live = Typed.message(item(7, thinking(true, "Reading the files")), false) { null }!!
        val closed = Typed.message(item(9, thinking(false, "Reading the files", "Let me read them.", truncated = true, durationMs = 6_200)), false) { null }!!
        assertEquals(MessageRole.thinking, live.role)
        assertEquals("c1#thinking:acp-th-1", live.id)
        assertEquals(live.id, closed.id)
        assertEquals("Reading the files", live.thinking!!.label(true))
        assertEquals(ThinkingBlock("acp-th-1", false, "Reading the files", "Let me read them.", truncated = true, durationMs = 6_200), closed.thinking)
        assertEquals("Reading the files · 6s", closed.thinking!!.label(false))
    }

    @Test fun aHiddenBlockOpensToItsOneLine() {
        val hidden = Typed.message(item(3, thinking(false, null, hidden = true, durationMs = 3_000)), false) { null }!!
        assertEquals("Thought it through · 3s", hidden.thinking!!.label(false))
        assertEquals("The provider kept this reasoning hidden.", hidden.thinking!!.body)
    }

    @Test fun aBotsConversationHasNoRowAndWhatTheCoreCannotTypeIsNone() {
        assertNull(Typed.message(item(5, thinking(true, "Reading")), true) { null })
        assertNull(Typed.message(item(6, ItemKind.Other("thinking_block")), false) { null })
    }
}
