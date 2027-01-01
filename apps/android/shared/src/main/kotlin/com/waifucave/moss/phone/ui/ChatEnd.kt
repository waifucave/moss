package com.waifucave.moss.phone.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.TurnRetry
import kotlin.math.PI
import kotlin.math.sin

internal enum class JumpKind(val label: String) {
    Arrow("Go to the end"), Thinking("Thinking, go to the end"), Answer("Answer ready, go to the end")
}

internal fun dotRise(seconds: Double, index: Int) = sin((seconds * 1.3 - index * .16) * 2 * PI).coerceAtLeast(0.0).toFloat()

@Composable
private fun ThinkingDots(small: Boolean = false, /** The person's own, over a coding session's end (the desktop's values); without one, ink. */ colour: Color? = null) {
    val ink = MossTheme.colors.text
    val still = LocalStill.current || animationsOff()
    var visible by remember { mutableStateOf(false) }
    var seconds by remember { mutableDoubleStateOf(0.0) }
    if (visible && !still && inFront()) LaunchedEffect(Unit) {
        val start = withFrameNanos { it }
        var due = start
        while (true) {
            val now = withFrameNanos { it }
            if (now < due) continue
            seconds = (now - start) / 1e9
            due = now + 33_333_333L - (now - due) % 33_333_333L
        }
    }
    // In the pill over the conversation's end they are small and hardly rise.
    Canvas(Modifier.size(if (small) 24.dp else 34.dp, if (small) 8.dp else 12.dp).trackVisibility { visible = it }.clearAndSetSemantics {}) {
        val radius = (if (small) 2.75.dp else 4.dp).toPx()
        repeat(3) { i ->
            val up = if (still) 0f else dotRise(seconds, i)
            drawCircle(colour?.copy(alpha = if (still) 1f else .4f + .6f * up) ?: ink.copy(alpha = .4f + .45f * up), radius,
                Offset(center.x + (i - 1) * radius * 3.2f, size.height - radius - radius * (if (small) .45f else .9f) * up))
        }
    }
}

@Composable
internal fun TurnBubble(label: String, afterUser: Boolean = false, /** The request is tried again: the dots say so, with the time since [since]. */ retry: TurnRetry? = null, since: Long? = null,
    /** While the computer is used: the screen this bubble closes round. */ screen: ScreenInBubble? = null) {
    val held = screen?.held
    AroundScreen(screen, Modifier.padding(top = if (afterUser) 12.dp else 0.dp), retry?.line ?: label) { round -> Row((if (round) Modifier else Modifier.background(MossTheme.colors.botBubble, BUBBLE_SHAPE))
        .readsAsTurn(retry?.line ?: label, screen).padding(horizontal = BubbleSize.horizontal, vertical = BubbleSize.vertical), verticalAlignment = Alignment.CenterVertically) {
        if (held != null) { Text(held, style = MossType.chat, color = MossTheme.colors.quiet); return@Row }
        ThinkingDots()
        if (retry != null) RetryWords(retry, since, Modifier.padding(start = 12.dp).clearAndSetSemantics {})
    } }
}

@Composable
internal fun JumpToEnd(kind: JumpKind, modifier: Modifier, /** A coding session's: it wears the message box's surface, and says how many new answers are below. */ session: Boolean = false, replies: Int = 0, jump: () -> Unit) {
    val c = MossTheme.colors
    // While a coding session's agent works, the dots wear the person's colour and the rim a faint tone of it.
    val colour = if (session && kind == JumpKind.Thinking) personLine() else null
    val words = if (replies == 1) phoneText("1 new reply") else phoneText("{0} new replies", replies)
    ElevatedButton(onClick = jump, modifier = modifier.heightIn(min = 48.dp).widthIn(min = 48.dp)
        .testTag("jump-to-end").semantics { contentDescription = if (replies > 0) words else phoneText(kind.label); if (replies > 0) liveRegion = LiveRegionMode.Polite },
        colors = ButtonDefaults.elevatedButtonColors(containerColor = if (session) c.softButton else c.card, contentColor = c.text),
        border = if (session) androidx.compose.foundation.BorderStroke(1.dp, colour?.copy(alpha = .26f) ?: c.stroke) else null,
        contentPadding = PaddingValues(horizontal = if (kind == JumpKind.Arrow && replies == 0) 12.dp else 18.dp),
        shape = CircleShape) {
        if (replies > 0) {
            if (kind == JumpKind.Thinking) ThinkingDots(small = true, colour) else Icon(MossIcon.ArrowDown.vector, null, modifier = Modifier.size(24.dp))
            Spacer(Modifier.width(8.dp))
            Text(words, style = MossType.name)
        } else if (kind == JumpKind.Thinking) ThinkingDots(small = true, colour)
        else {
            if (kind == JumpKind.Answer) {
                Text(phoneText("Answer"), style = MossType.name)
                Spacer(Modifier.width(6.dp))
            }
            Icon(MossIcon.ArrowDown.vector, null, modifier = Modifier.size(24.dp))
        }
    }
}
