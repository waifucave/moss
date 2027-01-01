package com.waifucave.moss.phone.ui

import android.os.SystemClock
import androidx.compose.foundation.background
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
/** How long after it went a message that comes still is the bubble there was (ms). */
private const val TAKES_OVER = 50L

/**
 * A bot's bubble while its turn runs: the step it is at, on one line. A new step takes the place of the one before in a blur, and the
 * bubble goes with it, never narrower than it is high (`WrittenStep`); then it stands, with a soft light running through it while the
 * bot is still at it. Out of sight, and without motion, the words simply change. TalkBack hears whole steps, one every few seconds.
 */
@Composable
internal fun ThinkingBubble(/** None: the bot is saying something while it uses the computer, and the words before stay. */ step: String?, room: ChatRoom?, modifier: Modifier = Modifier,
    /** While the computer is used: the screen this bubble closes round. */ screen: ScreenInBubble? = null) {
    val c = MossTheme.colors
    val words = remember { StepWords() }
    val held = screen?.held
    @Suppress("NAME_SHADOWING") val step = held ?: step ?: words.said ?: phoneText("Using the computer")
    if (held == null) words.said = step
    var size by remember { mutableStateOf(Size.Zero) }
    var seen by remember { mutableStateOf(true) }
    // (While somebody has control it waits: no light.)
    val lights = held == null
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
    LaunchedEffect(step, runs, lights) {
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
        if (!runs || !lights) return@LaunchedEffect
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
    // With a screen in it, it doesn't become the next message.
    if (room != null && screen?.computer?.stays != true) DisposableEffect(room) {
        val mine: () -> Becoming? = { Becoming(drawn(), words.step.orEmpty()) }
        room.thinking = mine
        // It is taken down before the message that takes its place is put there, in the same frame: that one still finds it.
        onDispose { if (room.thinking === mine) { val last = mine(); val at = Uptime.now(); room.thinking = { if (Uptime.now() - at < TAKES_OVER) last else null } } }
    }
    var told by remember { mutableStateOf(step) }
    val toldAt = remember { longArrayOf(SystemClock.uptimeMillis()) }
    LaunchedEffect(step) {
        if (told == step) return@LaunchedEffect
        delay((toldAt[0] + SPOKEN - SystemClock.uptimeMillis()).coerceAtLeast(0))
        told = step
        toldAt[0] = SystemClock.uptimeMillis()
    }
    AroundScreen(screen, modifier.trackVisibility { seen = it }, told) { round -> BoxWithConstraints(Modifier.readsAsTurn(told, screen)) {
        val most = if (round) maxWidth else ReplyStyle.Bubbles.proseWidth(maxWidth + 44.dp, false)
        val ground = remember { Path() }
        // Who has control names a computer at its end: it goes on in the next line whatever the letters' size.
        if (held != null) Box((if (round) Modifier else Modifier.widthIn(max = most).background(c.botBubble, BUBBLE_SHAPE)).padding(horizontal = BubbleSize.horizontal, vertical = BubbleSize.vertical)) {
            Text(held, style = MossType.chat, color = c.quiet)
        } else Box(Modifier.widthIn(min = 48.dp, max = most).onSizeChanged { size = Size(it.width.toFloat(), it.height.toFloat()) }
            .drawWithContent {
                val now = drawn().let { if (it.height > 0) it else this.size }
                ground.rewind()
                ground.addRoundRect(RoundRect(Rect(Offset.Zero, now), CornerRadius(BUBBLE_RADIUS.toPx())))
                if (!round) drawPath(ground, c.botBubble)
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
    } }
}

/** A step's words on their one line; what is cut fades at its end. */
@Composable
private fun StepText(words: String, modifier: Modifier) {
    var cut by remember(words) { mutableStateOf(false) }
    Text(words, modifier.fadeEnd(cut), style = MossType.chat, color = MossTheme.colors.quiet, maxLines = 1, softWrap = false, overflow = TextOverflow.Clip, onTextLayout = { cut = it.hasVisualOverflow })
}
