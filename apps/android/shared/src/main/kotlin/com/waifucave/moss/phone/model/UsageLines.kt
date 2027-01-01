package com.waifucave.moss.phone.model

import com.waifucave.moss.phone.ui.PhoneWords
import com.waifucave.moss.phone.ui.phoneText
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.roundToInt

// What was used, on the Usage page in the desktop's words and by its rules (plugins/moss/plugins/usage/src/model/usage.ts), as the iPhone's
// `UsageLines.swift`: over a period, all together and by what it was for.

/** What the page adds up by. The desktop's four first; a day's and a session's are the phones' own. */
internal enum class UsageSplit(val key: String, private val word: String) {
    Source("source", "Source"), Model("model", "Model"), Bot("bot", "Bot"), Environment("computer", "Environment"), Day("day", "Day"), Session("session", "Session");
    val title: String get() = phoneText(word)
}

/** The periods, in days; 0 is all there is. */
internal object UsagePeriod {
    val all = listOf(1, 7, 30, 0)
    /** Each by its own words: "{0} days" is a date's day in Japanese. */
    fun title(days: Int) = when (days) { 0 -> phoneText("All time"); 1 -> phoneText("24 hours"); 7 -> phoneText("7 days"); else -> phoneText("30 days") }
    fun from(days: Int, until: Long) = if (days == 0) 0L else maxOf(0L, until - days * 86_400_000L)
}

/** What the bars and the shares count. */
internal enum class UsageMeasure(private val word: String, private val over: String) {
    Cost("Cost", "Cost per day"), Tokens("Tokens", "Tokens per day");
    val title: String get() = phoneText(word)
    /** Over the bars. [basis]: whose figure their costs are. */
    fun perDay(basis: CostBasis?): String = phoneText(if (this == Cost && basis == CostBasis.Estimated) "Estimated cost per day" else over)
}

/** A day of the person's own, for its bar: [key] `2026-11-25`, [date] "Nov 25", [amount] "$1.20" or "34k tokens". */
internal data class UsageDay(val key: String, val date: String, val value: Double, val amount: String) {
    val words: String get() = phoneText("{0}: {1}", date, amount)
}

/** One line of it. [share]: its part of all of it, in percent. [own]: what a bot did by itself, under the bot's own line. [speed]: how fast a model answers. */
internal data class UsageLine(val title: String, val words: String, val share: Int, val own: Boolean = false, val service: Boolean = false, val speed: String? = null)

/** "62 tokens a second · first word after 1.4 s · 120 answers"; without a speed, or a wait, what there is. */
internal val AnswerSpeed.words: String get() {
    // One digit after the point where the figure is small, none where it is worth nothing.
    fun amount(n: Double) = if (n < 9.95) "%.1f".format(Locale.US, n).removeSuffix(".0") else "%,d".format(Locale.US, Math.round(n))
    return listOfNotNull(
        tokensPerSecond?.let { amount(it) }?.let { if (it == "1") phoneText("1 token a second") else phoneText("{0} tokens a second", it) },
        firstWordMs?.let { phoneText("first word after {0} s", amount(maxOf(100L, it) / 1000.0)) },
        if (answers == 1L) phoneText("1 answer") else phoneText("{0} answers", amount(answers.toDouble())),
    ).joinToString(" · ")
}

private val TokenAmount.tokens get() = input + output
/** "1.2M in · 34k out". */
internal val TokenAmount.tokenWords get() = phoneText("{0} in · {1} out", UsageWords.compact(input), UsageWords.compact(output))
/** Whose figure a cost is: MOSS's own, reckoned from a price list, the provider's, or some of each. None where nothing was paid, or nobody knows. */
internal enum class CostBasis(private val word: String) {
    Estimated("Estimated cost"), Partly("Partly estimated"), Reported("Cost");
    val title: String get() = phoneText(word)
}
internal val TokenAmount.basis: CostBasis? get() {
    val all = usd?.takeIf { it > 0 } ?: return null
    val told = reported ?: 0.0
    return if (told >= all - 1e-9) CostBasis.Reported else if (told > 0) CostBasis.Partly else CostBasis.Estimated
}
/** The cost with its name, where it stands without one: "Estimated cost $3.10", "$3.10, partly estimated"; a reported one is the sum. */
internal val TokenAmount.namedCost get() = when (basis) {
    CostBasis.Estimated -> phoneText("Estimated cost {0}", costWords)
    CostBasis.Partly -> phoneText("{0}, partly estimated", costWords)
    else -> costWords
}
/** A sum, that it was free, that it comes with a plan, or that nobody knows its price. */
internal val TokenAmount.costWords get() = if (usd == 0.0 && tokens > 0) phoneText("Free of charge") else usd?.let { UsageWords.money(it) } ?: phoneText(if (inPlan) "In your plan" else "Not priced")
internal val TokenAmount.words get() = "$tokenWords · $namedCost"
private fun TokenAmount.value(by: UsageMeasure) = if (by == UsageMeasure.Cost) usd ?: 0.0 else tokens.toDouble()
private fun TokenAmount.amount(by: UsageMeasure) = if (by == UsageMeasure.Tokens) phoneText("{0} tokens", UsageWords.compact(tokens)) else costWords

/** All together, and whether some of it has no known price: then the cost is at least this. */
internal fun List<TokenAmount>.sum(): Pair<TokenAmount, Boolean> {
    val priced = mapNotNull { it.usd }
    val unpriced = any { it.usd == null && !it.inPlan }
    val planned = any { it.usd == null && it.inPlan }
    // Free use beside use without a price: 0 would say it was all free.
    val cost = if (priced.isEmpty()) null else priced.sum().takeUnless { it == 0.0 && (unpriced || planned) }
    return TokenAmount("", sumOf { it.input }, sumOf { it.output }, cost, reported = mapNotNull { it.reported }.takeIf { it.isNotEmpty() && cost != null }?.sum(), inPlan = cost == null && planned && !unpriced) to (cost != null && unpriced)
}

/** Where all of it was free, or came with a plan, the cost draws no bars and shares of 0: how much was used says something. [models]: the same use by model. */
internal fun List<TokenAmount>.drawn(by: UsageMeasure, models: List<TokenAmount> = this) = if (by == UsageMeasure.Cost && models.sum().first.let { it.usd == 0.0 || it.inPlan }) UsageMeasure.Tokens else by

/** All together in the words of what is asked for: large, beside it, and what the cost leaves out. Told from [models], the same use by model, whatever
 *  the lines are by: a model has a price or none, so only these say whether the sum is all of it. */
internal fun List<TokenAmount>.headline(by: UsageMeasure, models: List<TokenAmount>? = this): Triple<String, String, String?> {
    val missing = models.isNullOrEmpty() && isNotEmpty()
    val (sum, partly) = (if (missing) this else models.orEmpty()).sum()
    val all = if (missing && (sum.usd == 0.0 || sum.inPlan)) sum.copy(usd = null, inPlan = false) else sum
    val note = if (missing) phoneText("Cost is incomplete. Usage by model couldn’t be loaded.") else phoneText("Some of it is not priced: the cost is at least this").takeIf { partly }
    if (by == UsageMeasure.Tokens) return Triple(all.amount(by), if (all.usd == null && !all.inPlan) all.tokenWords else all.words, note)
    return Triple(all.costWords, all.basis?.let { it.title + " · " + all.tokenWords } ?: all.tokenWords, note)
}

/** Of totals by day: every day of the person's own ([zone], the one they were asked for) from [from] to [to], one without use at 0, oldest first; the
 *  latest sixty at most, so that all time still draws bars one can tell apart. */
internal fun List<TokenAmount>.days(from: Long, to: Long, by: UsageMeasure, zone: ZoneId = ZoneId.systemDefault(), most: Int = 60): List<UsageDay> {
    val used = associateBy { it.title }
    val words = DateTimeFormatter.ofPattern(if (PhoneWords.language == "ja") "M月d日" else "MMM d", PhoneWords.locale)
    fun day(at: Long) = Instant.ofEpochMilli(at).atZone(zone).toLocalDate()
    val first = day(from)
    // One name over the bars says it for all of them, or each says its own.
    val mixed = sum().first.basis == CostBasis.Partly
    return generateSequence(day(to)) { it.minusDays(1) }.takeWhile { it >= first }.take(most).map { d ->
        val total = used[d.toString()] ?: TokenAmount(d.toString(), 0, 0, 0.0)
        UsageDay(d.toString(), d.format(words), total.value(by), if (by == UsageMeasure.Cost && mixed) total.namedCost else total.amount(by))
    }.toList().asReversed()
}

/** The largest first by [drawn], a day's latest first; the rest past the limit as one line. [names]: the bots' or the
 *  sessions' names by their ids. [own]: what each bot did by itself. */
internal fun List<TokenAmount>.lines(split: UsageSplit, drawn: UsageMeasure = UsageMeasure.Cost, names: Map<String, String> = emptyMap(), own: Map<String, TokenAmount> = emptyMap(), services: Map<String, List<TokenAmount>> = emptyMap()): List<UsageLine> {
    val limit = if (split == UsageSplit.Day) 60 else 8
    val sorted = if (split == UsageSplit.Day) sortedByDescending { it.title }
        else sortedWith(compareByDescending<TokenAmount> { it.value(drawn) }.thenByDescending { it.input + it.output }.thenBy { it.title })
    fun service(key: String) = key.startsWith("service:") || key.startsWith("unpriced:")
    fun label(key: String) = key.substringAfter(':').let { if (it == "Voice") phoneText("Voice") else it }
    fun title(key: String) = when (split) {
        UsageSplit.Model -> if (service(key)) label(key) else if (key == "-" || key == "unknown") phoneText("Unknown") else key
        UsageSplit.Source -> planSource(key)
        UsageSplit.Bot -> if (key == "-") phoneText("No bot") else names[key] ?: key
        UsageSplit.Session -> if (key == "-") phoneText("No session") else if (key == "private-chats") phoneText("Private chats") else names[key] ?: key
        else -> if (key == "-" || key == "unknown") phoneText("Unknown") else key
    }
    val all = sumOf { it.value(drawn) }
    fun share(value: Double) = if (all > 0) (value / all * 100).roundToInt() else 0
    val shown = if (sorted.size > limit) sorted.take(limit - 1) else sorted
    val lines = shown.flatMap { a ->
        val parts = if (split == UsageSplit.Bot || split == UsageSplit.Session) services[a.title].orEmpty() else emptyList()
        listOfNotNull(UsageLine(title(a.title), a.words, share(a.value(drawn)), speed = a.speed?.words?.takeIf { split == UsageSplit.Model }), own[a.title]?.takeIf { split == UsageSplit.Bot }?.let { UsageLine(phoneText("On its own"), it.words, share(it.value(drawn)), true) }) +
            parts.filter { service(it.title) }.groupBy { it.title.substringAfter(':') }.toSortedMap().map { (key, uses) ->
                val (part, partial) = uses.sum()
                UsageLine(label(key), part.namedCost + if (partial) " + ?" else "", share(part.value(drawn)), service = true)
            }
    }
    val rest = sorted.drop(shown.size)
    return if (rest.isEmpty()) lines else lines + UsageLine(phoneText("{0} others", rest.size), rest.sum().first.words, share(rest.sumOf { it.value(drawn) }))
}

internal object UsageWords {
    /** 950, 1.2k, 34k, 1.2M; in Japanese by ten thousands. Cut down, never up. */
    fun compact(n: Long, language: String = PhoneWords.language): String {
        val units = if (language == "ja") listOf(1_000_000_000_000L to "兆", 100_000_000L to "億", 10_000L to "万") else listOf(1_000_000_000L to "B", 1_000_000L to "M", 1_000L to "k")
        val v = maxOf(0, n)
        val (size, unit) = units.firstOrNull { v >= it.first } ?: return v.toString()
        val tenths = v / (size / 10)
        return (if (tenths >= 100 || tenths % 10 == 0L) "${tenths / 10}" else "${tenths / 10}.${tenths % 10}") + unit
    }

    /** $0.42, <$0.01, $1,234: US dollars, which is what the providers price in. */
    fun money(usd: Double): String = when {
        usd == 0.0 -> "$0"
        usd < 0.01 -> "<$0.01"
        usd < 1000 -> "$" + "%.2f".format(Locale.US, usd)
        else -> "$" + "%,.0f".format(Locale.US, usd)
    }
}
