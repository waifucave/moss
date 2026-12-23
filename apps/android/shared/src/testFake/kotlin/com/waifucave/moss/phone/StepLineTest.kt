package com.waifucave.moss.phone

import com.waifucave.moss.phone.ui.StepLine
import com.waifucave.moss.phone.ui.StepTiming
import org.junit.Assert.*
import org.junit.Test

/** Plays steps that come at their times (ms) and looks when the line asks to be looked at: every line shown, with its time. */
internal fun playSteps(steps: List<Pair<Double, String>>, until: Double, calm: Boolean = false): List<Pair<Double, String>> {
    val out = mutableListOf<Pair<Double, String>>()
    var line = StepLine.begin(steps.first().second, 0.0)
    var now = 0.0
    while (now <= until) {
        val r = line.look(now, steps.last { it.first <= now }.second, calm)
        line = r.line
        if (out.lastOrNull()?.second != r.shown) out.add(now to r.shown)
        val arrives = steps.firstOrNull { it.first > now }?.first ?: Double.POSITIVE_INFINITY
        now = minOf(now + (r.next ?: Double.POSITIVE_INFINITY), arrives)
    }
    return out
}

/** A chat with Cook, as the engine says its steps. */
internal val cookSteps = listOf(0.0 to "Thinking", 1700.0 to "Listing OpenCode's models", 5000.0 to "Starting OpenCode")

/** The written line of a bot's steps on a clock of its own; the desktop's `step-line.test.ts` holds the same rows. */
class StepLineTest {
    private fun whole(shown: List<Pair<Double, String>>, steps: List<Pair<Double, String>>) = shown.map { it.second }.filter { s -> steps.any { it.second == s } }

    @Test fun eachStepIsWrittenStandsIsDeletedAndTheNextIsWritten() {
        val r = playSteps(cookSteps, 9000.0)
        assertEquals(cookSteps.map { it.second }, whole(r, cookSteps))
        assertTrue(r.all { (_, shown) -> cookSteps.any { it.second.startsWith(shown) } })
        assertEquals("the line is empty at its start and between two steps", 3, r.count { it.second.isEmpty() })
    }

    @Test fun thirtyChangesASecondAtMostAndNothingIsDueWhileALineStands() {
        val r = playSteps(listOf(0.0 to "Thinking", 3000.0 to "Checking the environments"), 6000.0)
        r.zipWithNext { a, b -> assertTrue(b.first - a.first >= StepTiming.FRAME - .001) }
        assertNull(StepLine.standing("Thinking", 0.0).look(60_000.0, "Thinking").next)
    }

    @Test fun aFinishedLineStandsAtLeastItsHold() {
        val r = playSteps(listOf(0.0 to "Thinking", 50.0 to "Searching the web"), 3000.0)
        val at = r.indexOfFirst { it.second == "Thinking" }
        assertTrue(r[at + 1].first - r[at].first >= StepTiming.HOLD)
    }

    @Test fun ofFiveStepsWithinASecondTheLastIsShown() {
        val steps = listOf(0.0 to "Thinking", 200.0 to "Reading a page", 400.0 to "Looking for files", 600.0 to "Running commands", 700.0 to "Starting OpenCode")
        assertEquals(listOf("Thinking", "Starting OpenCode"), whole(playSteps(steps, 4000.0), steps))
    }

    @Test fun aStepThatComesWhileAnotherIsDeletedIsTheNextOneWritten() {
        val steps = listOf(0.0 to "Checking the environments", 2000.0 to "Reading a page", 2100.0 to "Starting OpenCode")
        assertEquals(listOf("Checking the environments", "Starting OpenCode"), whole(playSteps(steps, 5000.0), steps))
    }

    @Test fun withReducedMotionTheWordsChangeWhole() {
        assertEquals(listOf("Thinking", "Starting OpenCode"), playSteps(listOf(0.0 to "Thinking", 2000.0 to "Starting OpenCode"), 4000.0, calm = true).map { it.second })
    }
}
