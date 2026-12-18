package com.waifucave.moss.phone

import com.waifucave.moss.phone.model.KeepCount
import com.waifucave.moss.phone.model.KeepCurrent
import com.waifucave.moss.phone.model.KeepCurrent.Decision
import org.junit.Assert.*
import org.junit.Test

/** The keep-current service's decisions: starts when the app leaves with something on the bar, stops at 10 minutes, empty or back in front. */
class KeepCurrentTest {
    private var now = 1_000_000L
    private val plan = KeepCurrent { now }

    @Test fun theGraceIsTenMinutes() { assertEquals(600_000L, KeepCurrent.GRACE_MS) }

    @Test fun leavingWithSomethingOnTheBarStartsItAndLeavingAgainOnlyKeeps() {
        assertEquals(Decision.Start, plan.left(3))
        assertTrue(plan.running)
        assertEquals(Decision.Keep, plan.left(3))
    }

    @Test fun anEmptyBarStartsNothing() {
        assertEquals(Decision.Nothing, plan.left(0))
        assertFalse(plan.running)
    }

    @Test fun itKeepsGoingUntilTenMinutesAndStopsAtTenMinutes() {
        plan.left(2)
        now += 9 * 60_000 + 59_000
        assertEquals(Decision.Keep, plan.check(2))
        assertEquals(1_000L, plan.remainingMs())
        now += 1_000
        assertEquals(Decision.Stop, plan.check(2))
        assertFalse(plan.running)
        assertEquals(Decision.Nothing, plan.check(2))
    }

    @Test fun itStopsWhenTheBarEmptiesWhileTheAppIsAway() {
        plan.left(2)
        now += 60_000
        assertEquals(Decision.Keep, plan.check(1))
        assertEquals(Decision.Stop, plan.check(0))
        assertFalse(plan.running)
    }

    @Test fun itStopsWhenTheAppIsBackInFrontAndOnlyThen() {
        assertEquals(Decision.Nothing, plan.returned())
        plan.left(2)
        now += 120_000
        assertEquals(Decision.Stop, plan.returned())
        assertFalse(plan.running)
        // Leaving again starts a fresh ten minutes.
        assertEquals(Decision.Start, plan.left(2))
        assertEquals(KeepCurrent.GRACE_MS, plan.remainingMs())
    }

    @Test fun theNotificationSaysHowManySessionsItKeeps() {
        assertEquals("Keeping 1 session current", KeepCurrent.notificationTitle(1))
        assertEquals("Keeping 4 sessions current", KeepCurrent.notificationTitle(4))
    }

    @Test fun theKeepCountTellsTheServiceOnlyWhenItChanges() {
        val heard = ArrayList<Int>()
        KeepCount.set(0)
        KeepCount.listener = { heard.add(it) }
        KeepCount.set(3); KeepCount.set(3); KeepCount.set(2)
        KeepCount.listener = null
        KeepCount.set(0)
        assertEquals(listOf(3, 2), heard)
    }
}
