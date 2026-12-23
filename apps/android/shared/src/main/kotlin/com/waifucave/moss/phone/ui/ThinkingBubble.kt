package com.waifucave.moss.phone.ui

import android.os.SystemClock
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.vm.Uptime
import kotlin.math.ceil
import kotlin.math.min
import kotlinx.coroutines.delay

/** The least time between two steps told to TalkBack, in ms. */
private const val SPOKEN = 4_000L

/**
 * A bot's bubble while its turn runs: the step it is at, on one line. When the step changes, the same bubble goes softly to its new
 * width while the old words fade in it and the new ones come in; it starts from wherever it stands. While it stands its words are
 * deleted and written again and the bubble grows and shrinks with them, never narrower than it is high; out of sight they stand. TalkBack hears whole steps, one every few seconds.
 */
@Composable
internal fun ThinkingBubble(step: String, room: ChatRoom?, modifier: Modifier = Modifier) {
    val c = MossTheme.colors
    val ends = remember(step) { WrittenStep.ends(step) }
    val now = remember { mutableStateOf<Written?>(null) }
    var layout by remember { mutableStateOf<TextLayoutResult?>(null) }
    val sides = with(LocalDensity.current) { 2 * BubbleSize.horizontal.toPx() }
    var seen by remember { mutableStateOf(true) }
    val runs = seen && inFront() && !LocalStill.current && !animationsOff()
    // The letters that are there, for what takes the bubble's place: read when it does, never watched.
    val there = remember { arrayOf(step) }
    LaunchedEffect(step, runs) {
        now.value = null
        there[0] = step
        if (!runs) return@LaunchedEffect
        val began = Uptime.now()
        delay((WrittenStep.STAND - WrittenStep.SOFT).toLong())
        val widths = WrittenStep.widths(layout?.takeIf { it.layoutInput.text.text == step } ?: return@LaunchedEffect, ends)
        while (true) {
            val t = (Uptime.now() - began).toDouble()
            val look = WrittenStep.at(t, widths.size - 1)
            val end = if (look.letters >= widths.size - 1) step.length else if (look.letters == 0) 0 else ends[look.letters - 1]
            now.value = if (look.rest > 0) null else Written(end, WrittenStep.width(t, widths) + sides)
            there[0] = step.take(end)
            // The words stand: nothing is drawn until they go again.
            if (look.rest > 0) delay(ceil(look.rest).toLong()) else withFrameNanos { }
        }
    }
    val moves = remember { Moves() }
    var size by remember { mutableStateOf(Size.Zero) }
    // How it is drawn now: on its way to its size, or there.
    val drawn = {
        val from = moves.from
        val t = room?.let { moves.since(moves.becomes, it.now) } ?: Double.POSITIVE_INFINITY
        if (from == null || t >= MessageMotion.CHANGE) size.copy(width = now.value?.width?.coerceIn(min(size.height, size.width), size.width) ?: size.width) else {
            val grown = MessageMotion.CHANGES.transform((t / MessageMotion.CHANGE).toFloat())
            Size(from.size.width + (size.width - from.size.width) * grown, from.size.height + (size.height - from.size.height) * grown)
        }
    }
    val was = remember { arrayOf(step) }
    if (was[0] != step) {
        if (room != null && size != Size.Zero) moves.from = Becoming(drawn(), there[0])
        was[0] = step
        there[0] = step
        now.value = null
    }
    if (room != null) DisposableEffect(room) {
        val mine: () -> Becoming? = { Becoming(drawn(), there[0]) }
        room.thinking = mine
        onDispose { if (room.thinking === mine) room.thinking = null; room.stop(moves) }
    }
    var told by remember { mutableStateOf(step) }
    val toldAt = remember { longArrayOf(SystemClock.uptimeMillis()) }
    LaunchedEffect(step) {
        if (told == step) return@LaunchedEffect
        delay((toldAt[0] + SPOKEN - SystemClock.uptimeMillis()).coerceAtLeast(0))
        told = step
        toldAt[0] = SystemClock.uptimeMillis()
    }
    val from = moves.from
    BoxWithConstraints(modifier.trackVisibility { seen = it }.testTag("thinking-bubble").semantics {
        contentDescription = told
        liveRegion = LiveRegionMode.Polite
    }) {
        val ground = if (room != null && from != null) Modifier.becomes(room, from, moves, c.botBubble, c.secondary) { drawn().width }
            else Modifier.drawBehind { drawRoundRect(c.botBubble, size = drawn().let { if (it.height > 0) it else this.size }, cornerRadius = CornerRadius(20.dp.toPx())) }
        Box(Modifier.widthIn(max = ReplyStyle.Bubbles.proseWidth(maxWidth + 44.dp, false)).onSizeChanged { size = Size(it.width.toFloat(), it.height.toFloat()) }.then(ground)
            .padding(horizontal = BubbleSize.horizontal, vertical = BubbleSize.vertical).clearAndSetSemantics {}) {
            Text(step, (if (room != null) Modifier.comesIn(room, moves) else Modifier).written(now) { layout }.fadeEnd(layout?.hasVisualOverflow == true),
                style = MossType.body, color = c.secondary, maxLines = 1, softWrap = false, overflow = TextOverflow.Clip, onTextLayout = { layout = it })
        }
    }
}
