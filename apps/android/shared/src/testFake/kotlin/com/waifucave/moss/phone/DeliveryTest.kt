package com.waifucave.moss.phone

import com.waifucave.moss.phone.model.Delivery
import com.waifucave.moss.phone.model.DeliveryChange
import com.waifucave.moss.phone.model.DeliveryTracker
import com.waifucave.moss.phone.model.DeliveryWords
import com.waifucave.moss.phone.model.MarkChange
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assume.assumeTrue
import org.junit.Test

/** The mark on the person's own message over a log's events (the desktop's `project.ts` rules), in the phone's words. */
class DeliveryTest {
    @Test fun queuedThenTakenRemovesTheMark() {
        val t = DeliveryTracker()
        assertEquals(Delivery.Queued, t.message(12, queued = true))
        assertEquals(listOf(MarkChange(12, null)), t.delivery(listOf(12), DeliveryChange.taken, null))
        assertNull(t.mark(12))
    }

    @Test fun queuedThenATurnStartNamingItRemovesTheMark() {
        val t = DeliveryTracker()
        t.message(12, queued = true)
        t.message(13, queued = false)
        assertEquals(listOf(MarkChange(12, null)), t.turnStarted(listOf(12, 13)))
        assertNull(t.mark(12))
    }

    @Test fun waitingThenNotDeliveredSaysWhy() {
        val t = DeliveryTracker()
        t.message(12, queued = false)
        assertEquals(listOf(MarkChange(12, Delivery.Queued)), t.delivery(listOf(12), DeliveryChange.waiting, null))
        t.delivery(listOf(12), DeliveryChange.notDelivered, "its turn failed")
        assertEquals("Not delivered: its turn failed", t.mark(12)!!.label)
        assertEquals("Not delivered", t.mark(12)!!.word)
    }

    @Test fun theStopWhyReadsNotRun() {
        val t = DeliveryTracker()
        t.message(12, queued = true)
        t.delivery(listOf(12), DeliveryChange.notDelivered, DeliveryWords.stoppedBeforeRunWhy)
        assertEquals("Not run: you pressed Stop before it ran", t.mark(12)!!.label)
        assertEquals("Not run", t.mark(12)!!.word)
    }

    @Test fun aDroppedMessageWithNoWhyIsJustNotDelivered() {
        val t = DeliveryTracker()
        t.message(1, queued = false)
        t.delivery(listOf(1), DeliveryChange.notDelivered, null)
        assertEquals("Not delivered", t.mark(1)!!.label)
    }

    @Test fun takenLeavesADroppedMarkAlone() {
        val t = DeliveryTracker()
        t.message(1, queued = false)
        t.delivery(listOf(1), DeliveryChange.notDelivered, "x")
        assertEquals(emptyList<MarkChange>(), t.delivery(listOf(1), DeliveryChange.taken, null))
        assertEquals("Not delivered: x", t.mark(1)!!.label)
    }

    @Test fun aChangeReadBeforeItsMessageAppliesWhenTheMessageComes() {
        // Pages are read newest first: the turn start is known before the queued message.
        val t = DeliveryTracker()
        assertEquals(emptyList<MarkChange>(), t.turnStarted(listOf(7), history = true))
        assertNull(t.message(7, queued = true))
        // An older page's change never overrides the newer one already kept.
        t.delivery(listOf(8), DeliveryChange.notDelivered, "newer", history = true)
        t.delivery(listOf(8), DeliveryChange.waiting, null, history = true)
        assertEquals("Not delivered: newer", t.message(8, queued = true)!!.label)
    }

    @Test fun theLabelsAreOnePlace() {
        assertEquals("Queued", Delivery.Queued.label)
        assertNull(Delivery.Queued.word)
        assertEquals("Codex wasn't started: nope", DeliveryWords.agentNotStarted("Codex", "nope"))
    }

    /** The phone's Stop-why equals the protocol's `STOPPED_BEFORE_RUN_WHY` (lead L10's M18 adds it; until it is there, the row skips). */
    @Test fun theStopWhyIsTheProtocols() {
        val ts = File("../../../packages/protocol/src/sessions.ts").readText()
        val literal = Regex("""STOPPED_BEFORE_RUN_WHY\s*=\s*"((?:[^"\\]|\\.)*)"""").find(ts)?.groupValues?.get(1)
        if (literal == null) println("SKIPPED: STOPPED_BEFORE_RUN_WHY not in the protocol yet (lead L10 M18)")
        assumeTrue("STOPPED_BEFORE_RUN_WHY not in the protocol yet (lead L10 M18)", literal != null)
        assertEquals(literal, DeliveryWords.stoppedBeforeRunWhy)
    }
}
