package com.waifucave.moss.phone.ui

import android.os.SystemClock
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay

/** The least time between two steps told to TalkBack, in ms. */
private const val SPOKEN = 4_000L

/**
 * A bot's bubble while its turn runs: the step it is at, on one line. When the step changes, the same bubble goes softly to its new
 * width while the old words fade in it and the new ones come in; it starts from wherever it stands. TalkBack hears whole steps, one
 * every few seconds.
 */
@Composable
internal fun ThinkingBubble(step: String, room: ChatRoom?, modifier: Modifier = Modifier) {
    val c = MossTheme.colors
    val moves = remember { Moves() }
    var size by remember { mutableStateOf(Size.Zero) }
    // How it is drawn now: on its way to its size, or there.
    val drawn = {
        val from = moves.from
        val t = room?.let { moves.since(moves.becomes, it.now) } ?: Double.POSITIVE_INFINITY
        if (from == null || t >= MessageMotion.CHANGE) size else {
            val grown = MessageMotion.CHANGES.transform((t / MessageMotion.CHANGE).toFloat())
            Size(from.size.width + (size.width - from.size.width) * grown, from.size.height + (size.height - from.size.height) * grown)
        }
    }
    val was = remember { arrayOf(step) }
    if (was[0] != step) {
        if (room != null && size != Size.Zero) moves.from = Becoming(drawn(), was[0])
        was[0] = step
    }
    if (room != null) DisposableEffect(room) {
        val mine: () -> Becoming? = { Becoming(drawn(), was[0]) }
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
    BoxWithConstraints(modifier.testTag("thinking-bubble").semantics {
        contentDescription = told
        liveRegion = LiveRegionMode.Polite
    }) {
        val ground = if (room != null && from != null) Modifier.becomes(room, from, moves, c.botBubble, c.secondary) else Modifier.background(c.botBubble, RoundedCornerShape(20.dp))
        Box(Modifier.widthIn(max = ReplyStyle.Bubbles.proseWidth(maxWidth + 44.dp, false)).onSizeChanged { size = Size(it.width.toFloat(), it.height.toFloat()) }.then(ground)
            .padding(horizontal = BubbleSize.horizontal, vertical = BubbleSize.vertical).clearAndSetSemantics {}) {
            FadingText(step, MossType.body, c.secondary, if (room != null) Modifier.comesIn(room, moves) else Modifier, maxLines = 1, softWrap = false)
        }
    }
}
