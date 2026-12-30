package com.waifucave.moss.phone.ui

import android.os.SystemClock
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.vm.Uptime
import kotlinx.coroutines.delay

/** The least time between two steps told to TalkBack, in ms. */
private const val SPOKEN = 4_000L
/** The light is drawn about thirty times a second. */
private const val LIGHT_EVERY = 20L

/**
 * A bot's bubble while its turn runs: the step it is at, on one line. A new step takes the place of the one before in a blur, and the
 * bubble goes with it, never narrower than it is high (`WrittenStep`); then it stands, with a soft light running through it while the
 * bot is still at it. Out of sight, and without motion, the words simply change. TalkBack hears whole steps, one every few seconds.
 */
@Composable
internal fun ThinkingBubble(step: String, room: ChatRoom?, modifier: Modifier = Modifier) {
    val c = MossTheme.colors
    val words = remember { StepWords() }
    var size by remember { mutableStateOf(Size.Zero) }
    var seen by remember { mutableStateOf(true) }
    val runs = seen && inFront() && !LocalStill.current && !animationsOff()
    // How it is drawn now: on its way to its size, or there.
    val drawn = { size.copy(width = words.start + (size.width - words.start) * words.change.floatValue) }
    // A new step, in the very frame it comes. The first one is there at once.
    if (words.step != step) {
        if (runs && words.step != null) {
            words.start = Snapshot.withoutReadObservation { drawn().width }
            words.before = words.step
            words.change.floatValue = 0f
        } else { words.before = null; words.change.floatValue = 1f }
        words.light.floatValue = Float.NaN
        words.step = step
    }
    LaunchedEffect(step, runs) {
        words.light.floatValue = Float.NaN
        if (runs && words.change.floatValue < 1f) {
            val began = Uptime.now()
            while (true) {
                val t = Uptime.now() - began
                if (t >= WrittenStep.CHANGE) break
                words.change.floatValue = WrittenStep.at(t)
                withFrameNanos { }
            }
        }
        words.change.floatValue = 1f
        words.before = null
        if (!runs) return@LaunchedEffect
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
        val mine: () -> Becoming? = { Becoming(drawn(), words.step.orEmpty()) }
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
        val most = ReplyStyle.Bubbles.proseWidth(maxWidth + 44.dp, false)
        val ground = remember { Path() }
        Box(Modifier.widthIn(min = 48.dp, max = most).onSizeChanged { size = Size(it.width.toFloat(), it.height.toFloat()) }
            .drawWithContent {
                val now = drawn().let { if (it.height > 0) it else this.size }
                ground.rewind()
                ground.addRoundRect(RoundRect(Rect(Offset.Zero, now), CornerRadius(BUBBLE_RADIUS.toPx())))
                drawPath(ground, c.botBubble)
                clipPath(ground) { this@drawWithContent.drawContent() }
            }
            .padding(horizontal = BubbleSize.horizontal, vertical = BubbleSize.vertical).clearAndSetSemantics {}) {
            // The words that go take no room: the bubble has the new ones' already.
            words.before?.let { old ->
                StepText(old, Modifier.layout { m, _ ->
                    val p = m.measure(Constraints(maxWidth = (most - BubbleSize.horizontal * 2).roundToPx()))
                    layout(0, 0) { p.place(0, 0) }
                }.focused { 1 - words.change.floatValue })
            }
            StepText(step, Modifier.focused { words.change.floatValue }.lit(words, if (c.dark) Color.White else Color.White.copy(alpha = .62f)))
        }
    }
}

/** A step's words on their one line; what is cut fades at its end. */
@Composable
private fun StepText(words: String, modifier: Modifier) {
    var cut by remember(words) { mutableStateOf(false) }
    Text(words, modifier.fadeEnd(cut), style = MossType.chat, color = MossTheme.colors.quiet, maxLines = 1, softWrap = false, overflow = TextOverflow.Clip, onTextLayout = { cut = it.hasVisualOverflow })
}
