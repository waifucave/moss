package com.waifucave.moss.phone.ui

import android.os.SystemClock
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.ui.openui.LocalCardAccent
import com.waifucave.moss.phone.ui.openui.accentText
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlinx.coroutines.delay

/** Speed (letters a second), the least a finished line stands, and the least time between two changes (30 a second), in ms. */
internal object StepTiming {
    const val WRITE = 42.0
    const val ERASE = 95.0
    const val HOLD = 550.0
    const val FRAME = 1000.0 / 30
    /** The least time between two steps told to TalkBack. */
    const val SPOKEN = 4_000L
}

/**
 * The line that says what a bot is doing: each step is written letter by letter, stands, is deleted letter by letter and gives way
 * to the newest one. Pure: the clock and the newest step go in, the letters to show and when to look again come out. Nothing is
 * due while a line stands, so nothing runs then. The desktop's `stepLine.ts` and the iPhone's `StepLine.swift` hold the same rules.
 */
internal data class StepLine(val target: String, val phase: Phase, val at: Double) {
    enum class Phase { Write, Rest, Erase }
    data class Look(val line: StepLine, val shown: String, /** Until it changes again by itself, in ms; none while it stands. */ val next: Double?)

    /** The line at [now], with [step] the newest there is. [calm] (reduced motion): whole steps, no letters. */
    fun look(now: Double, step: String, calm: Boolean = false): Look {
        val all = target.codePoints().toArray()
        val spent = max(0.0, now - at)
        fun due(done: Int, rate: Double) = max(StepTiming.FRAME, (done + 1) / rate * 1000 - spent)
        fun first(n: Int) = String(all, 0, n)
        return when (phase) {
            Phase.Write -> {
                val n = if (calm) all.size else floor(spent / 1000 * StepTiming.WRITE).toInt()
                if (n < all.size) Look(this, first(n), due(n, StepTiming.WRITE)) else standing(target, now).look(now, step, calm)
            }
            Phase.Rest -> when {
                step == target -> Look(this, target, null)
                spent < StepTiming.HOLD -> Look(this, target, StepTiming.HOLD - spent)
                calm -> standing(step, now).look(now, step, true)
                else -> StepLine(target, Phase.Erase, now).look(now, step)
            }
            Phase.Erase -> {
                val gone = if (calm) all.size else floor(spent / 1000 * StepTiming.ERASE).toInt()
                // Deleted: the newest step is next, whatever passed meanwhile.
                if (gone < all.size) Look(this, first(all.size - gone), due(gone, StepTiming.ERASE)) else begin(step, now).look(now, step, calm)
            }
        }
    }

    companion object {
        fun begin(step: String, now: Double) = StepLine(step, Phase.Write, now)
        /** A line that stands already: back in sight, it shows the step there is now, whole. */
        fun standing(step: String, now: Double) = StepLine(step, Phase.Rest, now)
    }
}

/** A bot's bubble while its turn runs: the step it is at, written out. Out of sight nothing runs. TalkBack hears whole steps, one every few seconds. */
@Composable
internal fun StepBubble(step: String, accent: String?, afterUser: Boolean = false) {
    val calm = animationsOff()
    val still = LocalStill.current
    var seen by remember { mutableStateOf(true) }
    val moving = seen && !still && inFront()
    var shown by remember { mutableStateOf(if (still) step else "") }
    val line = remember { arrayOfNulls<StepLine>(1) }
    LaunchedEffect(step, moving, calm) {
        if (!moving) { line[0] = null; shown = step; return@LaunchedEffect }
        while (true) {
            val now = withFrameNanos { it } / 1e6
            // Its first line is written; one that comes back into sight stands.
            val r = (line[0] ?: if (shown.isEmpty()) StepLine.begin(step, now) else StepLine.standing(step, now)).look(now, step, calm)
            line[0] = r.line
            shown = r.shown
            delay(ceil(r.next ?: break).toLong())
        }
    }
    var told by remember { mutableStateOf(step) }
    val toldAt = remember { longArrayOf(SystemClock.uptimeMillis()) }
    LaunchedEffect(step) {
        if (told == step) return@LaunchedEffect
        delay((toldAt[0] + StepTiming.SPOKEN - SystemClock.uptimeMillis()).coerceAtLeast(0))
        told = step
        toldAt[0] = SystemClock.uptimeMillis()
    }
    StepWords(shown, accent, Modifier.padding(top = if (afterUser) 12.dp else 0.dp).trackVisibility { seen = it }.testTag("thinking-bubble").semantics {
        contentDescription = told
        liveRegion = LiveRegionMode.Polite
    })
}

/** The bubble with the letters there are: one line, as wide as they are up to a bubble's widest, then cut. */
@Composable
internal fun StepWords(shown: String, accent: String?, modifier: Modifier = Modifier) {
    val c = MossTheme.colors
    CompositionLocalProvider(LocalCardAccent provides accent) {
        val cursor = accentText(minimum = 3f)
        BoxWithConstraints(modifier) {
            Row(Modifier.widthIn(max = ReplyStyle.Bubbles.proseWidth(maxWidth + 44.dp, false)).background(c.botBubble, RoundedCornerShape(20.dp))
                .padding(horizontal = BubbleSize.horizontal, vertical = BubbleSize.vertical).clearAndSetSemantics {}, verticalAlignment = Alignment.CenterVertically) {
                Text(shown, Modifier.weight(1f, fill = false), style = MossType.body, color = c.secondary, maxLines = 1, softWrap = false, overflow = TextOverflow.Ellipsis)
                Box(Modifier.padding(start = 2.dp).size(2.dp, 17.dp).background(cursor, RoundedCornerShape(1.dp)))
            }
        }
    }
}
