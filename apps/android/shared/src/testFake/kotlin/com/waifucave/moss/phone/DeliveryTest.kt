package com.waifucave.moss.phone

import com.waifucave.moss.phone.model.ChatMessage
import com.waifucave.moss.phone.model.Delivery
import com.waifucave.moss.phone.model.DeliveryChange
import com.waifucave.moss.phone.model.DeliveryTracker
import com.waifucave.moss.phone.model.DeliveryWords
import com.waifucave.moss.phone.model.MarkChange
import java.io.File
import com.waifucave.moss.phone.model.ConversationKind
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test

/** The mark on the person's own message over a log's events (the desktop's `project.ts` rules), in the phone's words. */
class DeliveryTest {
    @Test fun seenRequiresAnExplicitAcknowledgementAndOnlyTheNewestBotMessageShowsIt() {
        val t = DeliveryTracker(recordTaken = true)
        assertNull(t.message(1, false))
        t.turnStarted(listOf(1), 2)
        val seen = requireNotNull(t.mark(1))
        assertEquals("Seen", seen.visible(ConversationKind.bot, true)?.label)
        assertNull(seen.visible(ConversationKind.bot, false))
        assertNull(seen.visible(ConversationKind.codingSession, true))
        t.delivery(listOf(1), DeliveryChange.notDelivered, "failed", 4)
        t.delivery(listOf(1), DeliveryChange.taken, null, 3)
        assertEquals(Delivery.NotDelivered("failed"), t.mark(1)?.visible(ConversationKind.bot, true))
        t.delivery(listOf(7), DeliveryChange.taken, null, 9)
        assertEquals(Delivery.Taken, t.message(7, true))
    }

    /** An environment that tells the two apart: a turn's start ends the waiting, and the message is seen once its request went out. */
    @Test fun aMessageIsSeenOnceItsRequestWentOut() {
        val t = DeliveryTracker(recordTaken = true)
        t.message(12, queued = true)
        t.message(13, queued = false)
        assertEquals(listOf(MarkChange(12, null)), t.turnStarted(listOf(12, 13), at = 14, tellsSent = true))
        assertNull(t.mark(13))
        assertEquals(listOf(MarkChange(12, Delivery.Taken), MarkChange(13, Delivery.Taken)), t.delivery(listOf(12, 13), DeliveryChange.taken, null, at = 15))
        // Back in line and out again: its second request says so anew.
        t.delivery(listOf(13), DeliveryChange.waiting, null, at = 16)
        assertEquals(listOf(MarkChange(13, null)), t.turnStarted(listOf(13), at = 17, tellsSent = true))
        // Paged back to later, the turn's start changes nothing that came after it.
        assertEquals(emptyList<MarkChange>(), t.turnStarted(listOf(12, 13), at = 14, tellsSent = true))
        assertEquals(Delivery.Taken, t.mark(12))
    }

    @Test fun queuedThenTakenRemovesTheMark() {
        val t = DeliveryTracker()
        assertEquals(Delivery.Queued, t.message(12, queued = true))
        assertEquals(listOf(MarkChange(12, null)), t.delivery(listOf(12), DeliveryChange.taken, null, at = 13))
        assertNull(t.mark(12))
    }

    @Test fun queuedThenATurnStartNamingItRemovesTheMark() {
        val t = DeliveryTracker()
        t.message(12, queued = true)
        t.message(13, queued = false)
        assertEquals(listOf(MarkChange(12, null)), t.turnStarted(listOf(12, 13), at = 14))
        assertNull(t.mark(12))
    }

    @Test fun waitingThenNotDeliveredSaysWhy() {
        val t = DeliveryTracker()
        t.message(12, queued = false)
        assertEquals(listOf(MarkChange(12, Delivery.Queued)), t.delivery(listOf(12), DeliveryChange.waiting, null, at = 13))
        t.delivery(listOf(12), DeliveryChange.notDelivered, "its turn failed", at = 14)
        assertEquals("Not delivered: its turn failed", t.mark(12)!!.label)
        assertEquals("Not delivered", t.mark(12)!!.word)
    }

    @Test fun theStopWhyReadsNotRun() {
        val t = DeliveryTracker()
        t.message(12, queued = true)
        t.delivery(listOf(12), DeliveryChange.notDelivered, DeliveryWords.stoppedBeforeRunWhy, at = 13)
        assertEquals("Not run: you pressed Stop before it ran", t.mark(12)!!.label)
        assertEquals("Not run", t.mark(12)!!.word)
    }

    @Test fun aDroppedMessageWithNoWhyIsJustNotDelivered() {
        val t = DeliveryTracker()
        t.message(1, queued = false)
        t.delivery(listOf(1), DeliveryChange.notDelivered, null, at = 2)
        assertEquals("Not delivered", t.mark(1)!!.label)
    }

    @Test fun takenClearsAnyEarlierMarkWhenItsSeqIsNewer() {
        val t = DeliveryTracker()
        t.message(1, queued = false)
        t.delivery(listOf(1), DeliveryChange.notDelivered, "x", at = 2)
        assertEquals(listOf(MarkChange(1, null)), t.delivery(listOf(1), DeliveryChange.taken, null, at = 3))
        assertNull(t.mark(1))
    }

    @Test fun aChangeReadBeforeItsMessageAppliesWhenTheMessageComes() {
        // Pages are read newest first: the turn start is known before the queued message.
        val t = DeliveryTracker()
        assertEquals(emptyList<MarkChange>(), t.turnStarted(listOf(7), at = 9))
        assertNull(t.message(7, queued = true))
    }

    @Test fun theLatestEventBySeqWinsWhicheverPageReadItLast() {
        // Not delivered at seq 20, then a `waiting` at seq 15 read later (an older page): the mark stays "Not delivered".
        val t = DeliveryTracker()
        t.message(8, queued = true)
        t.delivery(listOf(8), DeliveryChange.notDelivered, "newer", at = 20)
        assertEquals(emptyList<MarkChange>(), t.delivery(listOf(8), DeliveryChange.waiting, null, at = 15))
        assertEquals("Not delivered: newer", t.mark(8)!!.label)
        // The same when the message itself is read last.
        val u = DeliveryTracker()
        u.delivery(listOf(8), DeliveryChange.notDelivered, "newer", at = 20)
        u.delivery(listOf(8), DeliveryChange.waiting, null, at = 15)
        assertEquals("Not delivered: newer", u.message(8, queued = true)!!.label)
    }

    @Test fun aTurnStartClearsAnyEarlierMarkButNeverPutsOneBack() {
        val t = DeliveryTracker()
        t.message(5, queued = false)
        assertEquals(emptyList<MarkChange>(), t.turnStarted(listOf(5), at = 6))
        assertNull(t.mark(5))
        t.delivery(listOf(5), DeliveryChange.notDelivered, "x", at = 7)
        assertEquals(listOf(MarkChange(5, null)), t.turnStarted(listOf(5), at = 9))
        // An older turn start read later changes nothing.
        t.delivery(listOf(5), DeliveryChange.waiting, null, at = 8)
        assertNull(t.mark(5))
    }

    @Test fun aMessageReadAgainFromAnOlderPageKeepsWhatANewerEventSettled() {
        // Queued at seq 5, then not delivered at seq 7 live; the message is read again from a page without seq 7.
        val t = DeliveryTracker()
        assertEquals(Delivery.Queued, t.message(5, queued = true))
        assertEquals(listOf(MarkChange(5, Delivery.NotDelivered("its turn failed"))), t.delivery(listOf(5), DeliveryChange.notDelivered, "its turn failed", at = 7))
        assertEquals("Not delivered: its turn failed", t.message(5, queued = true)!!.label)
        assertEquals("Not delivered: its turn failed", t.mark(5)!!.label)
        // Cleared by a newer event, it stays cleared when the message is read again.
        t.turnStarted(listOf(5), at = 9)
        assertNull(t.message(5, queued = true))
    }

    @Test fun theStopWhyIsComparedTrimmed() {
        val t = DeliveryTracker()
        t.message(2, queued = true)
        t.delivery(listOf(2), DeliveryChange.notDelivered, "  ${DeliveryWords.stoppedBeforeRunWhy}\n", at = 3)
        assertEquals("Not run: you pressed Stop before it ran", t.mark(2)!!.label)
        assertEquals(false, Delivery.NotDelivered(" ${DeliveryWords.stoppedBeforeRunWhy} ").danger)
    }

    @Test fun onlyAFaultIsInDangerTone() {
        assertEquals(true, Delivery.NotDelivered("its turn failed").danger)
        assertEquals(false, Delivery.NotDelivered(DeliveryWords.stoppedBeforeRunWhy).danger)
        assertEquals(false, Delivery.Queued.danger)
    }

    @Test fun theLabelsAreOnePlace() {
        assertEquals("Queued", Delivery.Queued.label)
        assertNull(Delivery.Queued.word)
        assertEquals("Codex wasn't started: nope", DeliveryWords.agentNotStarted("Codex", "nope"))
        assertTrue("the bot says it itself: its chat leaves the line out", ChatMessage.agentNotStarted("n", "codex", "nope", 1).forBot)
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
