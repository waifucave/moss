package com.waifucave.moss.phone.ui

import android.os.SystemClock
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.vm.Uptime
import kotlin.math.max
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first

/** The least time between two steps told to TalkBack, in ms. */
private const val SPOKEN = 4_000L
/** The light is drawn about thirty times a second. */
private const val LIGHT_EVERY = 20L

/**
 * A bot's bubble while its turn runs: the step it is at, on one line. The words of a new step are written once in place of the ones
 * before, and the bubble goes with them, never narrower than it is high; then they stand, with a soft light running through them while the
 * bot is still at it. Out of sight, and without motion, they simply stand. TalkBack hears whole steps, one every few seconds.
 */
@Composable
internal fun ThinkingBubble(step: String, room: ChatRoom?, modifier: Modifier = Modifier) {
    val c = MossTheme.colors
    val sides = with(LocalDensity.current) { 2 * BubbleSize.horizontal.toPx() }
    val words = remember { StepWords() }
    var size by remember { mutableStateOf(Size.Zero) }
    var seen by remember { mutableStateOf(true) }
    val runs = seen && inFront() && !LocalStill.current && !animationsOff()
    // How it is drawn now: on its way to its size, or there.
    val drawn = { size.copy(width = words.now.value?.let { max(it.width, size.height) } ?: size.width) }
    // A new step, in the very frame it comes: what is there of the words before goes on from where it is.
    if (words.step != step) {
        val w = words.now.value
        if (runs) {
            words.start = if (words.step == null) 0f else (w?.width ?: size.width) - sides
            if (w?.old != true) { words.old = words.layout; words.oldEnds = words.step?.let(WrittenStep::ends) ?: IntArray(0) }
            val letters = if (words.there.isEmpty()) 0 else words.oldEnds.indexOfFirst { it >= words.there.length } + 1
            val widths = words.old?.takeIf { letters > 0 }?.let { WrittenStep.widths(it, words.oldEnds) } ?: floatArrayOf(0f)
            words.oldWidths = widths.copyOf(minOf(widths.size, letters + 1))
            words.now.value = Written(true, if (letters == 0) 0 else words.oldEnds[words.oldWidths.size - 2], words.start + sides)
        } else { words.now.value = null; words.there = step }
        words.light.floatValue = Float.NaN
        words.step = step
    }
    LaunchedEffect(step, runs) {
        words.light.floatValue = Float.NaN
        if (!runs) { words.now.value = null; words.there = step; return@LaunchedEffect }
        if (words.now.value != null) {
            val layout = snapshotFlow { words.layout }.first { it?.layoutInput?.text?.text == step }!!
            val ends = WrittenStep.ends(step)
            val widths = WrittenStep.widths(layout, ends)
            val before = words.old?.layoutInput?.text?.text.orEmpty()
            val from = words.oldWidths.size - 1
            val over = WrittenStep.takes(from, widths.size - 1)
            val began = Uptime.now()
            while (true) {
                val t = (Uptime.now() - began).toDouble()
                if (t >= over) break
                val look = WrittenStep.at(t, from, widths.size - 1)
                val end = if (look.letters == 0) 0 else if (look.old) words.oldEnds[look.letters - 1] else ends[look.letters - 1]
                words.there = (if (look.old) before else step).take(end)
                words.now.value = Written(look.old, end, WrittenStep.width(t, words.oldWidths, widths, words.start) + sides)
                withFrameNanos { }
            }
            words.now.value = null
            words.there = step
        }
        while (true) {
            delay(WrittenStep.REST)
            val began = Uptime.now()
            while (true) {
                withFrameNanos { }
                val at = (Uptime.now() - began).toFloat() / WrittenStep.SWEEP
                if (at >= 1) break
                words.light.floatValue = at
                delay(LIGHT_EVERY)
            }
            words.light.floatValue = Float.NaN
        }
    }
    if (room != null) DisposableEffect(room) {
        val mine: () -> Becoming? = { Becoming(drawn(), words.there) }
        room.thinking = mine
        onDispose { if (room.thinking === mine) room.thinking = null }
    }
    var told by remember { mutableStateOf(step) }
    val toldAt = remember { longArrayOf(SystemClock.uptimeMillis()) }
    LaunchedEffect(step) {
        if (told == step) return@LaunchedEffect
        delay((toldAt[0] + SPOKEN - SystemClock.uptimeMillis()).coerceAtLeast(0))
        told = step
        toldAt[0] = SystemClock.uptimeMillis()
    }
    BoxWithConstraints(modifier.trackVisibility { seen = it }.testTag("thinking-bubble").semantics {
        contentDescription = told
        liveRegion = LiveRegionMode.Polite
    }) {
        Box(Modifier.widthIn(max = ReplyStyle.Bubbles.proseWidth(maxWidth + 44.dp, false)).onSizeChanged { size = Size(it.width.toFloat(), it.height.toFloat()) }
            .drawBehind { drawRoundRect(c.botBubble, size = drawn().let { if (it.height > 0) it else this.size }, cornerRadius = CornerRadius(BUBBLE_RADIUS.toPx())) }
            .padding(horizontal = BubbleSize.horizontal, vertical = BubbleSize.vertical).clearAndSetSemantics {}) {
            Text(step, Modifier.lit(words, if (c.dark) Color.White else Color.White.copy(alpha = .62f)).fadeEnd(words.layout?.hasVisualOverflow == true).written(words, c.quiet),
                style = MossType.chat, color = c.quiet, maxLines = 1, softWrap = false, overflow = TextOverflow.Clip, onTextLayout = { words.layout = it })
        }
    }
}
