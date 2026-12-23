package com.waifucave.moss.phone.ui

import androidx.compose.runtime.State
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.text.TextLayoutResult
import java.text.BreakIterator
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/**
 * The words of a bot's step while it stands: they stand long enough to be read, are deleted letter by letter and written again, for as
 * long as nothing new comes, and the bubble goes with them in one soft movement. Pure: the time since the step came (ms) and its number
 * of letters go in; the letters to show, how wide the bubble is and when to look again come out. The desktop's `writtenStep.ts` and the
 * iPhone's `WrittenStep.swift` hold the same rules.
 */
internal data class WrittenStep(val letters: Int, /** How long nothing changes, words and width; 0 while they move: look again at the next frame. */ val rest: Double) {
    companion object {
        // The pace the owner liked, here only: letters a second, how long the words stand (ms), and the time on either side of a moment over
        // which the bubble's width is evened out (ms).
        const val WRITE = 42.0
        const val ERASE = 95.0
        const val STAND = 1_100.0
        const val SOFT = 60.0
        /** How far the edge is behind the letters (ms), so that it never touches the last one. */
        const val TRAIL = 15.0

        /** How many letters there are, in parts of one. */
        private fun amount(t: Double, all: Double): Double {
            val erase = all / ERASE * 1000
            val at = max(0.0, t) % (STAND + erase + all / WRITE * 1000)
            if (at < STAND) return all
            val gone = at - STAND
            return if (gone < erase) all - gone / 1000 * ERASE else min(all, (gone - erase) / 1000 * WRITE)
        }

        fun at(t: Double, letters: Int): WrittenStep {
            val all = letters.toDouble()
            val erased = STAND + all / ERASE * 1000
            val cycle = erased + all / WRITE * 1000
            val at = max(0.0, t) % cycle
            val n = amount(t, all)
            val still = at < STAND - SOFT && (at >= SOFT + TRAIL || t < cycle)
            return WrittenStep((if (at < erased) ceil(n) else floor(n)).toInt(), if (still) STAND - SOFT - at else 0.0)
        }

        /** The width at [t]: evened out over the letters just before and after. `widths[n]`: how wide the first n letters are. */
        fun width(t: Double, widths: FloatArray): Float {
            val parts = 8
            fun at(time: Double): Float {
                val n = amount(time, widths.size - 1.0)
                val low = n.toInt()
                return widths[low] + (widths[min(low + 1, widths.size - 1)] - widths[low]) * (n - low).toFloat()
            }
            var sum = 0f
            for (i in 0..parts) sum += at(t - TRAIL + (i / parts.toDouble() * 2 - 1) * SOFT)
            return sum / (parts + 1)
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

/** What a thinking bubble shows of its step now: how many letters, up to where in the text, and how wide the bubble is drawn (px). */
internal class Written(val end: Int, val width: Float)

/** Draws the first letters of a line. The text is laid out whole, once: only the drawing reads how many there are. */
internal fun Modifier.written(now: State<Written?>, layout: () -> TextLayoutResult?): Modifier = drawWithContent {
    val w = now.value
    val l = layout()
    if (w == null || l == null || w.end >= l.layoutInput.text.length) drawContent()
    else if (w.end > 0) clipPath(l.getPathForRange(0, w.end)) { this@drawWithContent.drawContent() }
}
