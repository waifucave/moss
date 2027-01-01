package com.waifucave.moss.phone.engine

import com.waifucave.moss.phone.model.ChatMessage
import com.waifucave.moss.phone.model.Delivery
import com.waifucave.moss.phone.model.DeliveryTracker
import com.waifucave.moss.phone.model.DeliveryWords
import com.waifucave.moss.phone.model.HeldBubble
import com.waifucave.moss.phone.model.MarkChange
import com.waifucave.moss.phone.model.MessageRole
import com.waifucave.moss.phone.model.ReplyLink
import com.waifucave.moss.phone.model.Warning
import com.waifucave.moss.phonecore.DeliveryState
import com.waifucave.moss.phonecore.Disposition
import com.waifucave.moss.phonecore.ItemKind
import com.waifucave.moss.phonecore.MessageNote
import com.waifucave.moss.phonecore.ReactionMark
import com.waifucave.moss.phonecore.ReplyNote
import com.waifucave.moss.phonecore.ReplySaid
import com.waifucave.moss.phonecore.SessionItem
import com.waifucave.moss.phonecore.WarningKind
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The core's typed delivery events as the screens' marks and notes, through `Typed` (what the real client calls). */
class DeliveryMappingTest {
    @Test fun onlyAHistoryFailureOffersShortening() {
        for (shorten in listOf(true, false)) {
            val m = message(item(5, ItemKind.TurnError("Chat", shorten, "Network", if (shorten) "context_overflow" else "network")))!!
            assertTrue(m.turnError)
            assertEquals(if (shorten) "context_overflow" else "network", m.failureCode)
            assertEquals("Network", m.failureDetails)
            assertEquals(MessageRole.note, m.role)
            assertEquals(shorten, m.shortenChat)
        }
    }
    private fun item(seq: Int, kind: ItemKind) = SessionItem("s1#$seq", "s1", seq.toULong(), 1L, false, kind)
    private fun user(seq: Int, d: Disposition?) = item(seq, ItemKind.User("hi", null, null, d, emptyList()))
    private fun delivery(seq: Int, named: Int, state: DeliveryState, why: String? = null) =
        item(seq, ItemKind.MessageDelivery(listOf(named.toULong()), state, why))
    private fun message(i: SessionItem) = Typed.message(i, false) { null }

    /** Feeds items in order as the client does (`Typed.observe`); returns the changes each made. */
    private fun feed(t: DeliveryTracker, vararg items: SessionItem): List<MarkChange> = items.flatMap { Typed.observe(it, t) }

    @Test fun onlyTheLatestFailedTurnWithNoFollowingInputIsRetryable() {
        val failed = item(4, ItemKind.TurnEnded("error"))
        val page = listOf(user(1, Disposition.Turn), failed)
        assertEquals(4L, Typed.lastFailure(page))
        assertNull(Typed.lastFailure(page + user(5, Disposition.Queued)))
        assertNull(Typed.lastFailure(page + item(6, ItemKind.TurnEnded("end_turn"))))
        assertNull(Typed.lastFailure(page + item(7, ItemKind.TurnEnded("aborted"))))
    }

    @Test fun aQueuedMessageIsMarkedAndAnyOtherIsNot() {
        assertEquals(Delivery.Queued, message(user(1, Disposition.Queued))!!.delivery)
        assertNull(message(user(2, Disposition.Turn))!!.delivery)
        assertNull(message(user(3, null))!!.delivery)
        assertEquals(true, Typed.queuedUser(user(1, Disposition.Queued)))
        assertEquals(false, Typed.queuedUser(user(2, Disposition.Folded)))
        assertNull(Typed.queuedUser(item(4, ItemKind.TurnEnded("end_turn"))))
    }

    @Test fun queuedThenTakenRemovesTheMark() {
        val t = DeliveryTracker()
        val changes = feed(t, user(1, Disposition.Queued), delivery(2, 1, DeliveryState.TAKEN))
        assertEquals(listOf(MarkChange(1, null)), changes)
    }

    @Test fun queuedThenATurnStartNamingItRemovesTheMark() {
        val t = DeliveryTracker()
        val changes = feed(t, user(1, Disposition.Queued), item(2, ItemKind.TurnStarted(listOf(1uL), false)))
        assertEquals(listOf(MarkChange(1, null)), changes)
    }

    /** An environment that says when a request went out: a turn's start ends the waiting, and no more. */
    @Test fun aMessageIsSeenOnceItsRequestWentOut() {
        val t = DeliveryTracker(recordTaken = true)
        assertEquals(listOf(MarkChange(1, null)), feed(t, user(1, Disposition.Queued), item(2, ItemKind.TurnStarted(listOf(1uL), true))))
        assertEquals(listOf(MarkChange(1, Delivery.Taken)), feed(t, delivery(3, 1, DeliveryState.TAKEN)))
        assertEquals(listOf(MarkChange(4, Delivery.Taken)), feed(t, user(4, Disposition.Turn), item(5, ItemKind.TurnStarted(listOf(4uL), false))))
    }

    @Test fun waitingThenNotDeliveredSaysWhy() {
        val t = DeliveryTracker()
        feed(t, user(1, Disposition.Turn), delivery(2, 1, DeliveryState.WAITING), delivery(3, 1, DeliveryState.NOT_DELIVERED, "its turn failed"))
        assertEquals("Not delivered: its turn failed", t.mark(1)!!.label)
    }

    @Test fun theStopWhyIsNotRun() {
        val t = DeliveryTracker()
        feed(t, user(1, Disposition.Queued), delivery(2, 1, DeliveryState.NOT_DELIVERED, DeliveryWords.stoppedBeforeRunWhy))
        assertEquals("Not run: you pressed Stop before it ran", t.mark(1)!!.label)
    }

    @Test fun aBotsOwnMessageItTookBackLeaves() {
        val t = DeliveryTracker()
        Typed.observe(item(1, ItemKind.Assistant("From platform 3.", emptyList(), null)), t, bot = true)
        assertEquals(listOf(MarkChange(1, Delivery.TakenBack)), Typed.observe(delivery(2, 1, DeliveryState.TAKEN_BACK), t, bot = true))
    }

    /** What a message of a bot's conversation is besides its words, as the conversation has it; an older MOSS says none of it. */
    @Test fun aMessageSaysWhatItAnswersItsReactionsAndThatItWasCorrected() {
        val to = ReplyNote("m3-aaaaa", "m1-aaaaa", ReplySaid(true, "at what time?", emptyList(), false), com.waifucave.moss.phonecore.HeldBubble("1", "At nine?"))
        val note = MessageNote("m5-aaaaa", to, listOf(ReactionMark("1", "\uD83D\uDC4D")), "\u2705", 9L, false)
        val said = Typed.message(item(5, ItemKind.Assistant("At nine.", emptyList(), null)).copy(note = note), true) { null }!!
        assertEquals(listOf("m5-aaaaa", "s1#3", "s1#1", "\u2705"), listOf(said.message, said.replyTo, said.thread, said.reaction))
        assertEquals(ReplyLink.Said(true, "at what time?"), said.replied)
        assertEquals(HeldBubble("1", "At nine?"), said.repliedOn)
        assertEquals(mapOf("1" to "\uD83D\uDC4D"), said.reactions)
        assertEquals(true, said.edited)
        assertEquals(ChatMessage("s1#5", MessageRole.bot, "At nine.", 1L), Typed.message(item(5, ItemKind.Assistant("At nine.", emptyList(), null)), true) { null })
        val gone = Typed.message(item(5, ItemKind.MessageGone(false)).copy(note = MessageNote("m5-aaaaa", null, emptyList(), null, null, false)), true) { null }!!
        assertEquals(listOf(true, "m5-aaaaa", ""), listOf(gone.takenBack, gone.message, gone.text))
    }

    @Test fun aMessageTakenBackIsMarkedSo() {
        val t = DeliveryTracker()
        assertEquals(listOf(MarkChange(1, Delivery.TakenBack)), feed(t, user(1, Disposition.Queued), delivery(2, 1, DeliveryState.TAKEN_BACK, "you took it back")))
    }

    @Test fun aTakenOrATurnStartClearsADroppedMarkWhenNewer() {
        val t = DeliveryTracker()
        feed(t, user(1, Disposition.Queued), delivery(2, 1, DeliveryState.NOT_DELIVERED, "x"))
        assertEquals(listOf(MarkChange(1, null)), feed(t, item(3, ItemKind.TurnStarted(listOf(1uL), false))))
    }

    @Test fun aMessageReadAgainFromAnOlderPageKeepsWhatANewerEventSettled() {
        // The order `page()` uses: observe every item of the page, then give each message the mark the tracker holds.
        val t = DeliveryTracker()
        val queued = user(5, Disposition.Queued)
        feed(t, queued, delivery(7, 5, DeliveryState.NOT_DELIVERED, "its turn failed"))
        val page = listOf(user(3, Disposition.Turn), queued)    // a page without seq 7
        page.forEach { Typed.observe(it, t) }
        val shown = page.mapNotNull { i -> message(i)?.let { Typed.withMark(i, it, t) } }
        assertNull(shown[0].delivery)
        assertEquals("Not delivered: its turn failed", shown[1].delivery!!.label)
    }

    @Test fun anAbortedTurnIsInterruptedAndAnotherEndIsNothing() {
        assertNull(Typed.message(item(3, ItemKind.TurnEnded("aborted")), true) { null })
        val m = message(item(4, ItemKind.TurnEnded("aborted")))!!
        assertEquals(MessageRole.note, m.role)
        assertEquals("Interrupted", m.text)
        assertNull(message(item(5, ItemKind.TurnEnded("end_turn"))))
    }

    @Test fun aRefusedAgentStartIsANote() {
        val m = message(item(6, ItemKind.AgentStartRefused("codex", "The tool was refused: the person declined it.")))!!
        assertEquals(MessageRole.note, m.role)
        assertEquals("Codex wasn't started: The tool was refused: the person declined it.", m.text)
        assertTrue("the bot is told, and says itself what the person should know", m.forBot)
    }

    @Test fun aPluginsWordsAreForTheBot() {
        // What a page's button says goes to the bot as its connector's words.
        val m = message(item(6, ItemKind.FromPlugin("the person pressed Walk")))!!
        assertEquals(MessageRole.note, m.role)
        assertEquals("the person pressed Walk", m.text)
        assertTrue("its chat doesn't show them", m.forBot)
        assertTrue("why a turn failed is for the person", !message(item(7, ItemKind.TurnError("No model answered.", false, null, null)))!!.forBot)
    }

    @Test fun whatABotCantSayItselfIsAWarningAndALineInACodingSession() {
        val kinds = listOf(WarningKind.WAITING_FOR_INTERNET to Warning.internet, WarningKind.LOCAL_MODEL to Warning.localModel,
            WarningKind.WAITING_FOR_ALLOWANCE to Warning.allowance, WarningKind.PLAN to Warning.plan, WarningKind.MODEL_ENDED to Warning.modelEnded)
        for ((kind, warning) in kinds) {
            val i = item(6, ItemKind.Warning(kind, "Said.", null))
            assertEquals(warning, Typed.message(i, true) { null }!!.warning)
            assertEquals(null to "Said.", message(i)!!.let { it.warning to it.text })
        }
        for ((label, bots) in listOf("Plugin stopped" to true, "Earlier on Studio" to true, "Forecast" to false))
            assertEquals(label, bots, Typed.message(item(7, ItemKind.Note(label, "Said.", null, null)), true) { null }!!.forBot)
    }

    @Test fun anAgentTheBotStartedIsItsSessionsBlock() {
        val m = Typed.message(item(6, ItemKind.AgentOpened("c_abc12345", "codex", "Studio", "Say \"hello\"")), true) { null }!!
        assertEquals("c_abc12345", m.opened)
        assertTrue(!m.forBot)
        assertEquals("```moss-bot\n{\"type\":\"session\",\"id\":\"c_abc12345\",\"title\":\"Say \\\"hello\\\"\"}\n```", m.text)
        // With no title it is called what the agent is.
        assertTrue("\"title\":\"Codex\"" in Typed.message(item(7, ItemKind.AgentOpened("c_abc12345", "codex", null, null)), true) { null }!!.text)
    }
}
