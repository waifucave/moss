package com.waifucave.moss.phone.ui

import androidx.compose.runtime.State
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.style.ResolvedTextDirection
import androidx.compose.ui.unit.dp
import java.text.BreakIterator
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/**
 * The words of a bot's step while it stands: they stand long enough to be read, are deleted letter by letter and written again, for as
 * long as nothing new comes. Pure: the time since the step came (ms) and its number of letters go in; the letters to show, how strong
 * the cursor is and when to look again come out. The desktop's `writtenStep.ts` and the iPhone's `WrittenStep.swift` hold the same rules.
 */
internal data class WrittenStep(val letters: Int, val cursor: Float, val next: Double) {
    companion object {
        // The pace the owner liked, here only: letters a second, how long the words stand (one blink of the cursor), the least time between two changes (ms).
        const val WRITE = 42.0
        const val ERASE = 95.0
        const val STAND = 1_100.0
        const val FRAME = 1000.0 / 60

        fun at(t: Double, all: Int): WrittenStep {
            val erase = all / ERASE * 1000
            val write = all / WRITE * 1000
            val at = max(0.0, t) % (STAND + erase + write)
            fun due(done: Int, rate: Double, spent: Double) = max(FRAME, (done + 1) / rate * 1000 - spent)
            if (at < STAND) {
                val (cursor, next) = blink(at / STAND)
                return WrittenStep(all, cursor.toFloat(), min(next * STAND, STAND - at) + .01)
            }
            val gone = at - STAND
            if (gone < erase) return floor(gone / 1000 * ERASE).toInt().let { WrittenStep(all - it, 1f, due(it, ERASE, gone)) }
            val spent = gone - erase
            return min(all, floor(spent / 1000 * WRITE).toInt()).let { WrittenStep(it, 1f, due(it, WRITE, spent)) }
        }

        /** The cursor in one blink (0 to 1), and how long until it changes, in blinks. */
        private fun blink(p: Double): Pair<Double, Double> {
            val frame = FRAME / STAND
            val low = .1
            fun soft(x: Double) = x * x * (3 - 2 * x)
            return when {
                p < .45 -> 1.0 to .45 - p
                p < .65 -> 1 - (1 - low) * soft((p - .45) / .2) to frame
                p < .85 -> low to .85 - p
                else -> low + (1 - low) * soft((p - .85) / .15) to frame
            }
        }

        /** Where each letter of [words] ends. */
        fun ends(words: String): IntArray {
            val each = BreakIterator.getCharacterInstance().apply { setText(words) }
            each.first()
            return generateSequence { each.next().takeIf { it != BreakIterator.DONE } }.toList().toIntArray()
        }
    }
}

/** Draws the first letters of a line and the cursor after them. The text is laid out whole, once: only the drawing reads how many there are. */
internal fun Modifier.written(now: State<WrittenStep?>, ends: IntArray, layout: () -> TextLayoutResult?, ink: Color): Modifier = drawWithContent {
    val w = now.value
    val l = layout()
    if (w == null || l == null) return@drawWithContent drawContent()
    val end = if (w.letters == 0) 0 else ends[min(w.letters, ends.size) - 1]
    if (w.letters >= ends.size) drawContent() else if (end > 0) clipPath(l.getPathForRange(0, end)) { this@drawWithContent.drawContent() }
    val back = l.getParagraphDirection(0) == ResolvedTextDirection.Rtl
    val x = l.getHorizontalPosition(end, true) + if (back) -4.dp.toPx() else 2.dp.toPx()
    if (x <= size.width + 3.dp.toPx()) drawRoundRect(ink, Offset(x, size.height * .1f), Size(2.dp.toPx(), size.height * .8f), CornerRadius(1.dp.toPx()), alpha = w.cursor)
}
