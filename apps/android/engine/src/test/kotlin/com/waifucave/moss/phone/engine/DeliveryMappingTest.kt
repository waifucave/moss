package com.waifucave.moss.phone.engine

import com.waifucave.moss.phone.model.Delivery
import com.waifucave.moss.phone.model.DeliveryTracker
import com.waifucave.moss.phone.model.DeliveryWords
import com.waifucave.moss.phone.model.MarkChange
import com.waifucave.moss.phone.model.MessageRole
import com.waifucave.moss.phonecore.DeliveryState
import com.waifucave.moss.phonecore.Disposition
import com.waifucave.moss.phonecore.ItemKind
import com.waifucave.moss.phonecore.SessionItem
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The core's typed delivery events as the screens' marks and notes: the rows of the brief, over a sequence of items. */
class DeliveryMappingTest {
    private fun item(seq: Int, kind: ItemKind) = SessionItem("s1#$seq", "s1", seq.toULong(), 1L, false, kind)
    private fun user(seq: Int, d: Disposition?) = item(seq, ItemKind.User("hi", null, null, d))
    private fun message(i: SessionItem) = Typed.message(i, false) { null }

    /** Feeds items in order as the client does; returns the changes each made. */
    private fun feed(t: DeliveryTracker, vararg items: SessionItem): List<MarkChange> = items.flatMap { i ->
        Typed.queuedUser(i)?.let { t.message(i.seq.toLong(), it); emptyList() } ?: Typed.deliveryChanges(i, t)
    }

    @Test fun aQueuedMessageIsMarkedAndAnyOtherIsNot() {
        assertEquals(Delivery.Queued, message(user(1, Disposition.Queued))!!.delivery)
        assertNull(message(user(2, Disposition.Turn))!!.delivery)
        assertNull(message(user(3, null))!!.delivery)
    }

    @Test fun queuedThenTakenRemovesTheMark() {
        val t = DeliveryTracker()
        val changes = feed(t, user(1, Disposition.Queued), item(2, ItemKind.MessageDelivery(listOf(1uL), DeliveryState.TAKEN, null)))
        assertEquals(listOf(MarkChange(1, null)), changes)
    }

    @Test fun queuedThenATurnStartNamingItRemovesTheMark() {
        val t = DeliveryTracker()
        val changes = feed(t, user(1, Disposition.Queued), item(2, ItemKind.TurnStarted(listOf(1uL))))
        assertEquals(listOf(MarkChange(1, null)), changes)
    }

    @Test fun waitingThenNotDeliveredSaysWhy() {
        val t = DeliveryTracker()
        feed(t, user(1, Disposition.Turn),
            item(2, ItemKind.MessageDelivery(listOf(1uL), DeliveryState.WAITING, null)),
            item(3, ItemKind.MessageDelivery(listOf(1uL), DeliveryState.NOT_DELIVERED, "its turn failed")))
        assertEquals("Not delivered: its turn failed", t.mark(1)!!.label)
    }

    @Test fun theStopWhyIsNotRun() {
        val t = DeliveryTracker()
        feed(t, user(1, Disposition.Queued), item(2, ItemKind.MessageDelivery(listOf(1uL), DeliveryState.NOT_DELIVERED, DeliveryWords.stoppedBeforeRunWhy)))
        assertEquals("Not run: you pressed Stop before it ran", t.mark(1)!!.label)
    }

    @Test fun anAbortedTurnIsInterruptedAndAnotherEndIsNothing() {
        val m = message(item(4, ItemKind.TurnEnded("aborted")))!!
        assertEquals(MessageRole.note, m.role)
        assertEquals("Interrupted", m.text)
        assertNull(message(item(5, ItemKind.TurnEnded("end_turn"))))
    }

    @Test fun aRefusedAgentStartIsANote() {
        val m = message(item(6, ItemKind.AgentStartRefused("codex", "The tool was refused: the person declined it.")))!!
        assertEquals(MessageRole.note, m.role)
        assertEquals("Codex wasn't started: The tool was refused: the person declined it.", m.text)
    }
}
