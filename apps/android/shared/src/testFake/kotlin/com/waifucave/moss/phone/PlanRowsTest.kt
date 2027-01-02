package com.waifucave.moss.phone

import com.waifucave.moss.phone.client.FakeCodeTools
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.PlanAmount
import com.waifucave.moss.phone.model.PlanRow
import com.waifucave.moss.phone.model.PlanWait
import com.waifucave.moss.phone.model.PlansRead
import com.waifucave.moss.phone.model.UsagePeriod
import com.waifucave.moss.phone.model.planWindow
import com.waifucave.moss.phone.ui.PhoneWords
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.time.ZoneOffset

/** The Usage page's plans: what runs now, what was last known, what was never read (the desktop's rules, the iPhone's `PlanRowsTests`). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class PlanRowsTest {
    private val hour = 3_600_000L
    /** Noon, so that some hours ago is still today. */
    private val now = SampleData.now / 86_400_000 * 86_400_000 + 12 * hour
    private fun weekly(percent: Double, age: Long, window: String = "weekly") = PlanAmount("codex", "pro", window, percent, now + 72 * hour, now - age, "A note")

    @Test fun runningThenLastKnownThenNeverRead() {
        val rows = PlansRead(listOf(weekly(46.0, 2 * hour), PlanAmount("claude-code", "max", "five_hour", 100.0, now + 4 * hour, now - 60_000)),
            listOf(PlanAmount("codex", "pro", "five_hour", 80.0, now - hour, now - 2 * hour), PlanAmount("codex", "pro", "five_hour", 70.0, now - hour, null)), listOf("antigravity")).rows(now, ZoneOffset.UTC)
        assertEquals(listOf(
            PlanRow("Claude Code · Max · 5-hour", 1.0, "Limit reached", "Resets in 4 hours"),
            PlanRow("Codex · Pro · Weekly", 0.46, "46% used", "Resets in 3 days · Read 2 hours ago", "A note"),
            PlanRow("Codex · Pro · 5-hour", null, "80% at 10:00 AM", quiet = true),
            PlanRow("Antigravity", null, "Not read yet", quiet = true),
        ), rows)
    }

    @Test fun anOldReadingIsQuietAndOnlyItsAgeIsSaid() {
        val rows = PlansRead(listOf(weekly(90.0, 7 * hour), weekly(10.0, 60_000, "other:everyone, this month"), weekly(5.0, 60_000))).rows(now, ZoneOffset.UTC)
        assertEquals(listOf(5, 10, 90), rows.map { Math.round(it.part!! * 100).toInt() })
        assertEquals("Read 7 hours ago", rows.last().detail)
        assertEquals(true, rows.last().quiet)
        assertNull(rows.last().note)
        val yesterday = PlansRead(emptyList(), listOf(weekly(80.0, 16 * hour))).rows(now, ZoneOffset.UTC).single()
        assertEquals("80% · Yesterday 8:00 PM", yesterday.status)
    }

    @Test fun nothingReadOfAnyAppHasNoRowsAndAnOlderEnvironmentOnlyTheRunningOnes() {
        assertEquals(emptyList<PlanRow>(), PlansRead(emptyList(), unread = listOf("codex")).rows(now))
        assertEquals(1, PlansRead(listOf(weekly(46.0, 0))).rows(now).size)
        assertEquals(4, FakeCodeTools().plansRead.rows(SampleData.now).size)
    }

    @Test fun whatAnAppWaitsForStandsInItsPlace() {
        val asked = "macOS asks about Claude Code before its first start. Open it once on Studio, then its usage shows here."
        val waits = listOf(PlanWait("claude-code", "Studio", "not-opened"), PlanWait("opencode", "Studio", "slow", now + 40 * 60_000), PlanWait("codex", "Studio", "of tomorrow"))
        val rows = PlansRead(listOf(weekly(46.0, 60_000)), unread = listOf("claude-code", "antigravity"), waits = waits).rows(now, ZoneOffset.UTC)
        assertEquals(listOf("Codex · Pro · Weekly", "Claude Code", "OpenCode", "Antigravity"), rows.map { it.title })
        assertEquals(listOf("46% used", asked, "OpenCode didn’t answer in time. MOSS asks it again in 40 minutes.", "Not read yet"), rows.map { it.status })
        // Also where nothing was ever read.
        assertEquals(listOf(asked), PlansRead(emptyList(), unread = listOf("claude-code"), waits = waits.take(1)).rows(now).map { it.status })
    }

    @Test fun windowsAndPlansInWords() {
        assertEquals(listOf("5-hour", "Weekly · Opus", "Daily", "Monthly", "Everyone, this month", "session"),
            listOf("five_hour", "weekly_scoped:opus", "other@1440", "monthly", "other:everyone, this month", "session").map(::planWindow))
        // An app that names no plan stands alone.
        assertEquals("Antigravity · Weekly", PlanAmount("antigravity", "antigravity", "weekly", 1.0).title)
    }

    @Test fun inJapanese() {
        PhoneWords.bind(RuntimeEnvironment.getApplication(), "en")
        val before = PhoneWords.choice
        try {
            PhoneWords.choose("ja")
            assertEquals(listOf("24時間", "7日間", "30日間", "全期間"), UsagePeriod.all.map(UsagePeriod::title))
            assertEquals("10:00時点で80%", PlansRead(emptyList(), listOf(weekly(80.0, 2 * hour))).rows(now, ZoneOffset.UTC).single().status)
        } finally { PhoneWords.choose(before) }
    }
}
