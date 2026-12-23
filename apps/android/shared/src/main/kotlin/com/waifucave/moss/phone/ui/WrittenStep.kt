package com.waifucave.moss.phone.ui

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.drawText
import java.text.BreakIterator
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/**
 * The words of a bot's step: a new step deletes the old words letter by letter and is written in their place, once, and the bubble goes
 * with them in one soft movement. Then it stands, and a soft light runs through the words while the bot is still at it. Pure: the time
 * since the step came (ms), the letters of the old words that were there and the letters of the new ones go in. The desktop's
 * `writtenStep.ts` and the iPhone's `WrittenStep.swift` hold the same rules.
 */
internal data class WrittenStep(/** The words before, or the new ones. */ val old: Boolean, val letters: Int) {
    companion object {
        // The pace the owner liked, here only: letters a second, and the time on either side of a moment over which the bubble's width is
        // evened out (ms).
        const val WRITE = 42.0
        const val ERASE = 95.0
        const val SOFT = 60.0
        /** How far the edge is behind the letters (ms), so that it never touches the last one. */
        const val TRAIL = 15.0
        /** The light: how long it takes through the words, how long it is away (ms), and how wide it is, as a part of the words. */
        const val SWEEP = 1_700L
        const val REST = 900L
        const val BAND = .5f

        /** Nothing changes before the bubble's edge can go with it. */
        private const val LEAD = SOFT - TRAIL
        private fun erased(from: Int) = LEAD + from / ERASE * 1000
        /** How long the change takes, until words and bubble stand. */
        fun takes(from: Int, to: Int): Double = erased(from) + to / WRITE * 1000 + SOFT + TRAIL

        /** Which words are there at [t], and how many letters of them. */
        fun at(t: Double, from: Int, to: Int): WrittenStep {
            val gone = erased(from)
            return if (t < gone) WrittenStep(true, min(from, ceil(from - max(0.0, t - LEAD) / 1000 * ERASE).toInt()))
            else WrittenStep(false, min(to, floor((t - gone) / 1000 * WRITE + 1e-9).toInt()))
        }

        /**
         * The width at [t]: evened out over the letters just before and after. [from], [to]: how wide the first n letters of the old words
         * that were there, and of the new ones, are; [start]: how wide the words' part of the bubble was drawn.
         */
        fun width(t: Double, from: FloatArray, to: FloatArray, start: Float): Float {
            val had = from.size - 1
            val gone = erased(had)
            val parts = 8
            fun part(widths: FloatArray, n: Double): Float {
                val low = n.toInt()
                return widths[low] + (widths[min(low + 1, widths.size - 1)] - widths[low]) * (n - low).toFloat()
            }
            fun at(time: Double) = if (time < gone) part(from, (had - (time - LEAD) / 1000 * ERASE).coerceIn(0.0, had.toDouble()))
                else part(to, min(to.size - 1.0, (time - gone) / 1000 * WRITE))
            var sum = 0f
            for (i in 0..parts) sum += at(t - TRAIL + (i / parts.toDouble() * 2 - 1) * SOFT)
            // Where the bubble was on its way itself, it goes on from there.
            return sum / (parts + 1) + (start - from[had]) * max(0.0, 1 - t / (2 * SOFT)).toFloat()
        }

        /** Where each letter of [words] ends. */
        fun ends(words: String): IntArray {
            val each = BreakIterator.getCharacterInstance().apply { setText(words) }
            each.first()
            return generateSequence { each.next().takeIf { it != BreakIterator.DONE } }.toList().toIntArray()
        }

        /** How wide the first letters are, one after the other. What is cut at the bubble's edge is not written: nobody would see it. */
        fun widths(l: TextLayoutResult, ends: IntArray): FloatArray {
            val out = ArrayList<Float>().apply { add(0f) }
            val start = l.getHorizontalPosition(0, true)
            for (end in ends) {
                val w = abs(l.getHorizontalPosition(end, true) - start)
                if (w > l.size.width + 1) { out.add(l.size.width.toFloat()); break }
                out.add(w)
            }
            return out.toFloatArray()
        }
    }
}

/** What a thinking bubble shows of its step now: which words, up to where in the text, and how wide the bubble is drawn (px). */
internal class Written(val old: Boolean, val end: Int, val width: Float)

/**
 * What a thinking bubble knows of its words from one step to the next. Each text is laid out whole, once: only the drawing reads how many
 * letters there are, and where the light is.
 */
internal class StepWords {
    /** None: the words stand. */
    val now = mutableStateOf<Written?>(null)
    /** Where the light is: 0 before the words, 1 past them; NaN: there is none. */
    val light = mutableFloatStateOf(Float.NaN)
    var layout by mutableStateOf<TextLayoutResult?>(null)
    var step: String? = null
    /** The letters that are there. */
    var there = ""
    /** The words before, while they are deleted: how wide their first letters were. */
    var old: TextLayoutResult? = null
    var oldEnds = IntArray(0)
    var oldWidths = floatArrayOf(0f)
    var start = 0f
}

/** Draws the letters there are, of the words that go or of the ones that come. */
internal fun Modifier.written(words: StepWords, color: Color): Modifier = drawWithContent {
    val w = words.now.value
    val l = if (w?.old == true) words.old else words.layout
    if (w == null) drawContent()
    else if (l != null && w.end > 0) clipPath(l.getPathForRange(0, min(w.end, l.layoutInput.text.length))) { if (w.old) drawText(l, color) else this@drawWithContent.drawContent() }
}

/** The soft light that runs through the letters, and only through them. */
internal fun Modifier.lit(words: StepWords, light: Color): Modifier =
    graphicsLayer { compositingStrategy = if (words.light.floatValue.isNaN()) CompositingStrategy.Auto else CompositingStrategy.Offscreen }.drawWithContent {
        drawContent()
        val at = words.light.floatValue
        if (at.isNaN()) return@drawWithContent
        val band = size.width * WrittenStep.BAND
        val x = -band + at * (size.width + band)
        drawRect(Brush.horizontalGradient(listOf(light.copy(alpha = 0f), light, light.copy(alpha = 0f)), startX = x, endX = x + band),
            topLeft = Offset(x, 0f), size = Size(band, size.height), blendMode = BlendMode.SrcAtop)
    }
