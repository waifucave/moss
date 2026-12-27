package com.waifucave.moss.phone

import com.waifucave.moss.phone.model.*
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** What was used, on the Usage page (the desktop's rules, the iPhone's `UsageLinesTests`). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class UsageLinesTest {
    private fun of(key: String, input: Long, output: Long, usd: Double?) = TokenAmount(key, input, output, usd)

    @Test fun periodsAndSplits() {
        assertEquals(listOf("24 hours", "7 days", "30 days", "All time"), UsagePeriod.all.map(UsagePeriod::title))
        assertEquals(listOf(99L, 93L, 70L, 0L), UsagePeriod.all.map { UsagePeriod.from(it, 100 * 86_400_000L) / 86_400_000 })
        assertEquals(listOf("Source", "Model", "Bot", "Environment", "Day", "Session"), UsageSplit.entries.map { it.title })
        assertEquals("computer", UsageSplit.Environment.key)
    }

    @Test fun theLargestFirstByNameAndABotsOwnPartUnderIt() {
        val lines = listOf(of("-", 1000, 0, null), of("alpha", 1_200_000, 34_000, 3.1), of("luna", 950, 0, 0.0))
            .lines(UsageSplit.Bot, mapOf("alpha" to "Alpha"), mapOf("alpha" to of("own", 1500, 20, 0.004)))
        assertEquals(listOf(
            UsageLine("Alpha", "1.2M in · 34k out · $3.10"), UsageLine("On its own", "1.5k in · 20 out · <$0.01", true),
            UsageLine("No bot", "1k in · 0 out · Not priced"), UsageLine("luna", "950 in · 0 out · Free of charge"),
        ), lines)
        fun titles(split: UsageSplit, vararg a: TokenAmount, names: Map<String, String> = emptyMap()) = a.toList().lines(split, names).map { it.title }
        assertEquals(listOf("Private chats", "MOSS Cloud"), titles(UsageSplit.Source, of("moss-cloud", 1, 0, 0.0), of("private-chats", 2, 0, 0.0)))
        assertEquals(listOf("Unknown"), titles(UsageSplit.Model, of("unknown", 1, 0, 0.0)))
        assertEquals(listOf("Garden", "No session"), titles(UsageSplit.Session, of("-", 1, 0, 0.0), of("c1", 2, 0, 0.0), names = mapOf("c1" to "Garden")))
        assertEquals(listOf("2026-11-25", "2026-11-24"), titles(UsageSplit.Day, of("2026-11-24", 9, 0, 1.0), of("2026-11-25", 1, 0, 0.0)))
    }

    @Test fun pastEightTheRestIsOneLine() {
        val lines = (1..10).map { of("m$it", it.toLong(), 0, it.toDouble()) }.lines(UsageSplit.Model)
        assertEquals(8, lines.size)
        assertEquals(UsageLine("3 others", "6 in · 0 out · $6.00"), lines.last())
    }

    @Test fun allTogetherSaysWhatIsNotPriced() {
        val (some, partly) = listOf(of("a", 10, 1, 1234.4), of("b", 5, 0, null)).sum()
        assertEquals("$1,234" to true, some.costWords to partly)
        val (free, partlyFree) = listOf(of("a", 10, 1, 0.0), of("b", 5, 0, null)).sum()
        assertEquals("Not priced" to false, free.costWords to partlyFree)
        assertEquals("Free of charge", listOf(of("a", 10, 1, 0.0)).sum().first.costWords)
    }

    @Test fun compactInBothLanguages() {
        assertEquals(listOf("999", "1k", "1.2k", "34k", "999k", "3.4B"), listOf(999L, 1000, 1290, 34_900, 999_950, 3_400_000_000).map { UsageWords.compact(it, "en") })
        assertEquals(listOf("9999", "1.2万", "120万", "2.3億"), listOf(9999L, 12_000, 1_200_000, 230_000_000).map { UsageWords.compact(it, "ja") })
    }
}
