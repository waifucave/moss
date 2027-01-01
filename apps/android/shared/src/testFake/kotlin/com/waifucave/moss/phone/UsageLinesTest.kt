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

    @Test fun voiceUnderABotAndSession() {
        for (split in listOf(UsageSplit.Bot, UsageSplit.Session)) {
            val lines = listOf(of("alpha", 1, 0, 0.12)).lines(split, services = mapOf("alpha" to listOf(of("service:Voice", 0, 0, 0.12), of("unpriced:Voice", 0, 0, null))))
            assertEquals(listOf("Voice"), lines.drop(1).map { it.title })
            assertEquals(listOf("Estimated cost $0.12 + ?"), lines.drop(1).map { it.words })
        }
    }

    @Test fun theLargestFirstByNameAndABotsOwnPartUnderIt() {
        val lines = listOf(of("-", 1000, 0, null), of("alpha", 1_200_000, 34_000, 3.1), of("luna", 950, 0, 0.0))
            .lines(UsageSplit.Bot, names = mapOf("alpha" to "Alpha"), own = mapOf("alpha" to of("own", 1500, 20, 0.004)))
        assertEquals(listOf(
            UsageLine("Alpha", "1.2M in · 34k out · Estimated cost $3.10", 100), UsageLine("On its own", "1.5k in · 20 out · Estimated cost <$0.01", 0, true),
            UsageLine("No bot", "1k in · 0 out · Not priced", 0), UsageLine("luna", "950 in · 0 out · Free of charge", 0),
        ), lines)
        fun titles(split: UsageSplit, vararg a: TokenAmount, names: Map<String, String> = emptyMap()) = a.toList().lines(split, names = names).map { it.title }
        assertEquals(listOf("Private chats", "MOSS Cloud"), titles(UsageSplit.Source, of("moss-cloud", 1, 0, 0.0), of("private-chats", 2, 0, 0.0)))
        assertEquals(listOf("Unknown"), titles(UsageSplit.Model, of("unknown", 1, 0, 0.0)))
        assertEquals(listOf("Garden", "No session"), titles(UsageSplit.Session, of("-", 1, 0, 0.0), of("c1", 2, 0, 0.0), names = mapOf("c1" to "Garden")))
        assertEquals(listOf("2026-11-25", "2026-11-24"), titles(UsageSplit.Day, of("2026-11-24", 9, 0, 1.0), of("2026-11-25", 1, 0, 0.0)))
    }

    @Test fun pastEightTheRestIsOneLine() {
        val lines = (1..10).map { of("m$it", it.toLong(), 0, it.toDouble()) }.lines(UsageSplit.Model)
        assertEquals(8, lines.size)
        assertEquals(UsageLine("3 others", "6 in · 0 out · Estimated cost $6.00", 11), lines.last())
    }

    @Test fun howFastAModelAnswers() {
        assertEquals("62 tokens a second · first word after 1.4 s · 120 answers", AnswerSpeed(62.3, 1430, 120).words)
        assertEquals("9.4 tokens a second · 1,000 answers", AnswerSpeed(9.42, null, 1000).words)
        assertEquals("first word after 12 s · 1 answer", AnswerSpeed(null, 12_300, 1).words)
        val opus = of("anthropic/claude-opus", 10, 1, 1.0).copy(speed = AnswerSpeed(62.3, 1430, 120))
        assertEquals("62 tokens a second · first word after 1.4 s · 120 answers", listOf(opus).lines(UsageSplit.Model).single().speed)
        assertEquals(null, listOf(opus).lines(UsageSplit.Source).single().speed)
        assertEquals(null, listOf(of("m", 1, 0, 0.0)).lines(UsageSplit.Model).single().speed)
    }

    @Test fun missingModelTotalsNeverMakeTheCostLookComplete() {
        val sources = listOf(of("source", 100, 40, 3.0))
        for (measure in UsageMeasure.entries) {
            assertEquals("Cost is incomplete. Usage by model couldn’t be loaded.", sources.headline(measure, null).third)
            assertEquals(null, sources.headline(measure, sources).third)
        }
        assertEquals("$3.00", sources.headline(UsageMeasure.Cost, null).first)
        assertEquals("Not priced", listOf(of("source", 100, 40, 0.0)).headline(UsageMeasure.Cost, null).first)
    }

    @Test fun allTogetherSaysWhatIsNotPriced() {
        val (some, partly) = listOf(of("a", 10, 1, 1234.4), of("b", 5, 0, null)).sum()
        assertEquals("$1,234" to true, some.costWords to partly)
        val (free, partlyFree) = listOf(of("a", 10, 1, 0.0), of("b", 5, 0, null)).sum()
        assertEquals("Not priced" to false, free.costWords to partlyFree)
        assertEquals("Free of charge", listOf(of("a", 10, 1, 0.0)).sum().first.costWords)
    }

    @Test fun sharesAndBarsCountCostOrTokensAndTokensWhereAllWasFree() {
        val paid = listOf(of("a", 100, 0, 3.0), of("b", 300, 0, 1.0))
        assertEquals(listOf("a" to 75, "b" to 25), paid.lines(UsageSplit.Model, paid.drawn(UsageMeasure.Cost)).map { it.title to it.share })
        assertEquals(listOf("b" to 75, "a" to 25), paid.lines(UsageSplit.Model, paid.drawn(UsageMeasure.Tokens)).map { it.title to it.share })
        val free = listOf(of("a", 100, 0, 0.0), of("b", 300, 0, 0.0))
        assertEquals(UsageMeasure.Tokens, free.drawn(UsageMeasure.Cost))
        assertEquals(listOf(75, 25), free.lines(UsageSplit.Model, free.drawn(UsageMeasure.Cost)).map { it.share })
        assertEquals(Triple("$4.00", "Estimated cost · 400 in · 0 out", null), paid.headline(UsageMeasure.Cost))
        assertEquals(Triple("400 tokens", "400 in · 0 out · Estimated cost $4.00", null), paid.headline(UsageMeasure.Tokens))
    }

    /** One source's own sum holds only what has a price: the models say that some of it has none. */
    @Test fun theSumSaysWhatIsNotPricedHoweverItIsGrouped() {
        val sources = listOf(of("moss", 1000, 100, 3.0)); val models = listOf(of("a", 600, 60, 3.0), of("b", 400, 40, null))
        assertEquals(null, sources.headline(UsageMeasure.Cost).third)
        assertEquals(Triple("$3.00", "Estimated cost · 1k in · 100 out", "Some of it is not priced: the cost is at least this"), sources.headline(UsageMeasure.Cost, models))
        assertEquals("Some of it is not priced: the cost is at least this", sources.headline(UsageMeasure.Tokens, models).third)
        // A day of free use and use without a price is not told as free.
        val day = listOf(of("2026-11-05", 1000, 100, null)); val mixed = listOf(of("a", 600, 60, 0.0), of("b", 400, 40, null))
        assertEquals("Not priced", day.headline(UsageMeasure.Cost, mixed).first)
        assertEquals(UsageMeasure.Cost, day.drawn(UsageMeasure.Cost, mixed))
    }

    @Test fun everyDayHasItsPlaceAlsoOneWithoutUse() {
        val day = 86_400_000L
        val to = java.time.Instant.parse("2026-11-05T12:00:00Z").toEpochMilli()
        val used = listOf(of("2026-11-05", 1000, 500, 1.2), of("2026-11-03", 10, 0, null), of("2026-11-02", 10, 0, 0.0))
        fun days(from: Long, by: UsageMeasure) = used.days(from, to, by, java.time.ZoneOffset.UTC)
        assertEquals("Not priced", listOf(of("2026-11-05", 0, 0, null)).days(to, to, UsageMeasure.Cost, java.time.ZoneOffset.UTC).single().amount)
        assertEquals(listOf("Nov 2: Free of charge", "Nov 3: Not priced", "Nov 4: $0", "Nov 5: $1.20"), days(to - 3 * day, UsageMeasure.Cost).map { it.words })
        assertEquals(listOf(10.0, 10.0, 0.0, 1500.0), days(to - 3 * day, UsageMeasure.Tokens).map { it.value })
        assertEquals("Nov 5: 1.5k tokens", days(to, UsageMeasure.Tokens).single().words)
        // Money spent with no token counted and no sum known (a picture): not zero.
        assertEquals("Nov 5: Not priced", listOf(of("2026-11-05", 0, 0, null)).days(to, to, UsageMeasure.Cost, java.time.ZoneOffset.UTC).single().words)
        // All time: the latest sixty.
        assertEquals(60 to "2026-09-07", days(0, UsageMeasure.Cost).let { it.size to it.first().key })
        // The person's own days, over the change of the clocks too.
        assertEquals(listOf("2026-10-24", "2026-10-25", "2026-10-26"), used.days(java.time.Instant.parse("2026-10-23T22:30:00Z").toEpochMilli(),
            java.time.Instant.parse("2026-10-25T23:30:00Z").toEpochMilli(), UsageMeasure.Cost, java.time.ZoneId.of("Europe/Berlin")).map { it.key })
    }

    /** What MOSS reckoned is estimated, what the provider reported is a cost; of both the sum says so, and each part which. */
    @Test fun aCostIsCalledWhatItIs() {
        val reported = of("a", 100, 0, 0.4).copy(reported = 0.4); val reckoned = of("b", 100, 0, 0.3); val free = of("c", 100, 0, 0.0)
        assertEquals(listOf(CostBasis.Reported, CostBasis.Estimated, null, null), listOf(reported, reckoned, free, of("d", 1, 0, null)).map { it.basis })
        assertEquals("Cost · 100 in · 0 out", listOf(reported).headline(UsageMeasure.Cost).second)
        val both = listOf(reported, reckoned, free)
        assertEquals(Triple("$0.70", "Partly estimated · 300 in · 0 out", null), both.headline(UsageMeasure.Cost))
        assertEquals("300 in · 0 out · $0.70, partly estimated", both.headline(UsageMeasure.Tokens).second)
        assertEquals(listOf("100 in · 0 out · $0.40", "100 in · 0 out · Estimated cost $0.30", "100 in · 0 out · Free of charge"), both.lines(UsageSplit.Model).map { it.words })
        assertEquals(listOf("Estimated cost per day", "Cost per day", "Cost per day", "Cost per day"), listOf(CostBasis.Estimated, CostBasis.Partly, CostBasis.Reported, null).map(UsageMeasure.Cost::perDay))
        assertEquals("Tokens per day", UsageMeasure.Tokens.perDay(CostBasis.Estimated))
        val to = java.time.Instant.parse("2026-11-05T12:00:00Z").toEpochMilli()
        fun days(vararg used: TokenAmount) = used.toList().days(to - 86_400_000L, to, UsageMeasure.Cost, java.time.ZoneOffset.UTC).map { it.amount }
        assertEquals(listOf("$0.40", "Estimated cost $0.30"), days(reported.copy(title = "2026-11-04"), reckoned.copy(title = "2026-11-05")))
        assertEquals(listOf("$0", "$0.30"), days(reckoned.copy(title = "2026-11-05")))
    }

    /** What comes with a plan has no price missing: beside paid use the sum is whole, alone the tokens are drawn. */
    @Test fun whatComesWithAPlan() {
        val plan = of("a", 300, 0, null).copy(inPlan = true); val paid = of("b", 100, 0, 0.3); val free = of("c", 100, 0, 0.0); val unknown = of("d", 100, 0, null)
        assertEquals(Triple("In your plan", "300 in · 0 out", null), listOf(plan).headline(UsageMeasure.Cost))
        assertEquals("300 in · 0 out · In your plan", listOf(plan).headline(UsageMeasure.Tokens).second)
        assertEquals(UsageMeasure.Tokens, listOf(plan, free).drawn(UsageMeasure.Cost))
        assertEquals(Triple("$0.30", "Estimated cost · 400 in · 0 out", null), listOf(plan, paid).headline(UsageMeasure.Cost))
        assertEquals(listOf("100 in · 0 out · Estimated cost $0.30", "300 in · 0 out · In your plan"), listOf(plan, paid).lines(UsageSplit.Model).map { it.words })
        assertEquals("Not priced", listOf(plan, unknown).headline(UsageMeasure.Cost).first)
    }

    @Test fun compactInBothLanguages() {
        assertEquals(listOf("999", "1k", "1.2k", "34k", "999k", "3.4B"), listOf(999L, 1000, 1290, 34_900, 999_950, 3_400_000_000).map { UsageWords.compact(it, "en") })
        assertEquals(listOf("9999", "1.2万", "120万", "2.3億"), listOf(9999L, 12_000, 1_200_000, 230_000_000).map { UsageWords.compact(it, "ja") })
    }
}
