package com.waifucave.moss.phone

import com.waifucave.moss.phone.model.*
import org.junit.Assert.*
import org.junit.Test

class TurnFeedbackTest {
    @Test fun onlyLiveTransitionsAndDistinctNumberedEndsTick() {
        val tracker = TurnFeedback()
        fun row(mood: BotMood, stamp: Long, live: Boolean = true) = tracker.activity(BotActivity("a", mood, stamp), live)
        assertFalse(row(BotMood.done, 1, false))
        assertFalse(row(BotMood.working, 2))
        assertTrue(row(BotMood.done, 3))
        assertFalse(row(BotMood.done, 3))
        assertFalse(row(BotMood.thinking, 2))
        assertEquals(listOf(BotActivity("a", BotMood.done, 3)), tracker.snapshot())
        assertFalse(tracker.turn("a", "s_a", 12))
        assertTrue(tracker.turn("b", "s_b", 8))
        assertFalse(tracker.turn("b", "s_b", 8))
        assertFalse(tracker.turn("b", "s_b", 7))
        tracker.reset()
        assertTrue(tracker.snapshot().isEmpty())
        assertTrue(tracker.turn("b", "s_b", 8))
    }
}
