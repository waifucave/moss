package com.waifucave.moss.phone.ui.openui

import com.openui.lang.OpenUIValue
import java.math.BigDecimal
import java.math.MathContext
import java.math.RoundingMode

/** The words a reply's interface draws itself (the desktop's client/openui/strings.ts, verbatim). Everything else in a block is the bot's. */
object VisualStrings {
    /** The accessibility name of a drawn block. */
    const val REGION = "Interface from the bot"
    const val NO_VALUE = "(none)"
    const val YES = "Yes"
    /** A Select's empty choice when the bot gave no placeholder. */
    const val SELECT_PLACEHOLDER = "Choose…"

    enum class ChartKind { bar, line }

    /** A chart's spoken summary: "Bar chart: Q1. Series: Sales, Costs; labels Jan, Feb." */
    fun chart(kind: ChartKind, title: String?, series: List<String>, labels: List<String>): String {
        val head = if (kind == ChartKind.bar) "Bar" else "Line"
        val titled = if (title.isNullOrEmpty()) "" else ": $title"
        val seriesWord = if (series.size == 1) "Series" else "Series:"
        return "$head chart$titled. $seriesWord ${series.joinToString(", ")}; labels ${labels.joinToString(", ")}."
    }
}

/**
 * A value as the words it shows (the desktop's `words()`): a string as it is; a finite number rounded to 12 significant digits,
 * then written as JavaScript writes it ("3", never "3.0"; "48.3"); a boolean "true" or "false"; anything else (null, an array,
 * a component) no words. It is used for every value shown or sent.
 */
object VisualWords {
    fun of(value: OpenUIValue?): String = when (value) {
        is OpenUIValue.Str -> value.value
        is OpenUIValue.Num -> number(value.value)
        is OpenUIValue.Bool -> if (value.value) "true" else "false"
        else -> ""
    }

    fun number(x: Double): String = if (x.isFinite()) OpenUIValue.of(rounded12(x)).toJsString() else ""

    /** JavaScript `Number(x.toPrecision(12))`. */
    fun rounded12(x: Double): Double {
        if (x == 0.0) return 0.0
        return BigDecimal(x).round(MathContext(12, RoundingMode.HALF_UP)).toDouble()
    }
}
