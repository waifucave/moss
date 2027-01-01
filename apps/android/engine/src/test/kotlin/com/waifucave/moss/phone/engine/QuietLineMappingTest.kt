package com.waifucave.moss.phone.engine

import com.waifucave.moss.phone.model.FinishedTask
import com.waifucave.moss.phone.model.QuietLine
import com.waifucave.moss.phone.model.TurnRetry
import com.waifucave.moss.phone.model.quietLine
import com.waifucave.moss.phonecore.ItemKind
import com.waifucave.moss.phonecore.SessionItem
import com.waifucave.moss.phonecore.TaskEnd
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The core's records of a coding session's quiet lines as the conversation's model, through `Typed`; a bot's conversation has none. */
class QuietLineMappingTest {
    private fun item(kind: ItemKind, reportOf: String? = null) = SessionItem("c1#7", "c1", 7uL, 9L, false, kind, reportOf = reportOf)
    private fun line(kind: ItemKind, bot: Boolean = false) = Typed.message(item(kind), bot) { null }

    @Test fun anUnfinishedProjectSaveKeepsItsFileNameInTheConversation() {
        val words = "/work/Studio/.moss/settings.local.json could not be finished."
        val message = line(ItemKind.Note(null, words, null, null))!!
        assertFalse(message.forBot)
        assertEquals(words, message.text)
    }

    @Test fun eachRecordIsItsLine() {
        val all = listOf(
            ItemKind.TurnStarted(emptyList(), false) to QuietLine.Began,
            ItemKind.ConnectionProblem to QuietLine.Connection,
            ItemKind.Compacted(317_842uL) to QuietLine.Compacted(317_842),
            ItemKind.Compacted(null) to QuietLine.Compacted(null),
            ItemKind.TaskEnded("a", "Count the crates", TaskEnd.COMPLETED) to QuietLine.Ended(FinishedTask("Count the crates", FinishedTask.End.completed), "a"),
            ItemKind.TaskEnded("a", "Count the crates", TaskEnd.FAILED) to QuietLine.Ended(FinishedTask("Count the crates", FinishedTask.End.failed), "a"),
            ItemKind.TaskEnded(null, "Count the crates", TaskEnd.STOPPED) to QuietLine.Ended(FinishedTask("Count the crates", FinishedTask.End.stopped), null),
        )
        for ((kind, quiet) in all) {
            assertEquals(quietLine(quiet, "c1#7", 9), line(kind))
            assertNull("a bot's conversation has none", line(kind, bot = true))
        }
        assertEquals("a", Typed.message(item(ItemKind.Note("Background command", "Two labels were missing.", null, null), "a"), false) { null }!!.reportOf)
    }

    @Test fun aRetryIsNoLineAndEndsWithAnythingOfAnAnswer() {
        val retry = ItemKind.Retrying(3u, 10u, 8000uL)
        assertNull(line(retry))
        assertEquals(TurnRetry(3, 10, 8000), Typed.retry(item(retry)))
        assertNull(Typed.retry(item(ItemKind.ConnectionProblem)))
        for (kind in listOf(ItemKind.Other("assistant_delta"), ItemKind.Assistant("Done.", emptyList(), null), ItemKind.TurnEnded("end_turn"), ItemKind.Compacted(null))) assertTrue("$kind", Typed.answers(item(kind)))
        for (kind in listOf(retry, ItemKind.ConnectionProblem, ItemKind.TaskEnded("a", "Count the crates", TaskEnd.FAILED), ItemKind.Note(null, "A reminder.", null, null), ItemKind.Other("model_changed"))) assertFalse("$kind", Typed.answers(item(kind)))
    }
}
