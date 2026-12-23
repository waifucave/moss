package com.waifucave.moss.phone.ui

import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.dp
import kotlin.math.*
import kotlinx.coroutines.channels.Channel

/**
 * How messages move in a bot's conversation. A new one takes its place at the end and the bubbles above make room, each on a light
 * spring: the nearest swings a little past its place, each one further away evenly less, and from [REACH] on they only glide. No
 * bubble is ever bent or stretched: it only moves. The thinking bubble becomes the message: the same bubble grows to its size while
 * its words change. The desktop's `motion.ts` and the iPhone's `MessageMotion.swift` hold the same rules; a coding session has none.
 */
internal object MessageMotion {
    // The owner's values, here only.
    const val STRENGTH = 0.7
    const val BOUNCE = 0.3
    const val REACH = 20.0
    const val SPEED = 1.1

    /** How fully a bubble swings, by how many stand between it and the new message: 1 for the nearest, nothing from [REACH] on. */
    fun near(between: Int): Double = max(0.0, 1 - between / REACH)

    /** The damping that makes a bubble swing past its place [near] times as far as the nearest one does. */
    fun damping(near: Double): Double {
        val z = 1 - BOUNCE
        val full = if (z >= 1) 0.0 else exp(-PI * z / sqrt(1 - z * z)) * near
        return if (full <= 1e-4) 1.0 else -ln(full) / hypot(PI, ln(full))
    }

    /** A spring from 1 to its place, [t] seconds after it was let go. */
    fun springAt(t: Double, near: Double): Double {
        val w = 19 * SPEED * (1 - 0.3 * STRENGTH * near)
        val z = damping(near)
        if (z >= 1) return exp(-w * t) * (1 + w * t)
        val wd = w * sqrt(1 - z * z)
        return exp(-z * w * t) * (cos(wd * t) + z * w / wd * sin(wd * t))
    }

    /** By then every spring stands still, in seconds. */
    const val OVER = 1.0
    val SMALLER = (1 - 0.2 * STRENGTH).toFloat()
    val LOWER = 10.dp
    const val SHOWS = 0.14
    const val LEAVES = 0.09
    const val CHANGE = 0.34 / SPEED
    const val OLD_WORDS = 0.11 / SPEED
    const val NEW_WORDS = 0.3 / SPEED
    val CHANGES = CubicBezierEasing(.3f, (1 + BOUNCE * .5).toFloat(), .45f, 1f)

    /** The list lays a new row out under its end and then goes there: for so long the row's own place is not a way it goes, in seconds. */
    const val PLACED = 0.04

    /** A row drawn again later stands at once. */
    const val FRESH = 1_000L
}

/** The bubble there was, for the one it goes to. */
internal class Becoming(val size: Size, val words: String)

/** The open conversation while its bubbles move: one clock for all of them, which runs only while one does. */
internal class ChatRoom {
    /** The clock (frame time, s). */
    var now by mutableDoubleStateOf(0.0)
        private set
    /** This frame's changes make room: something came while the end was followed. */
    var makes = false
    /** The thinking bubble as it is drawn, mid-change too; none: it isn't there. */
    var thinking: (() -> Becoming?)? = null
    /** The text field, in the window's own coordinates. */
    var field = Rect.Zero
    private val moving = LinkedHashSet<Moves>()
    private val wake = Channel<Unit>(Channel.CONFLATED)

    fun start(m: Moves) { moving.add(m); wake.trySend(Unit) }
    fun stop(m: Moves) { moving.remove(m) }

    suspend fun run() {
        for (x in wake) while (moving.isNotEmpty()) withFrameNanos { frame ->
            val t = frame / 1e9
            // What began since the last frame begins with this one.
            moving.toList().forEach { if (!it.tick(t)) moving.remove(it) }
            now = t
        }
    }
}

/** What one bubble still has to go: each push is a spring of its own, and they add up. */
internal class Moves {
    private class Push(val x: Float, val y: Float, val near: Double) { var at = Double.NaN }
    private val pushes = ArrayList<Push>()
    var y = Float.NaN
    /** It comes by itself, out of the text field, or out of the thinking bubble: since when. */
    var arrives = Double.POSITIVE_INFINITY
    var leaves = Double.POSITIVE_INFINITY
    var becomes = Double.POSITIVE_INFINITY
    /** How wide the person's bubble is in its row. */
    var bubble = 0
    /** The bubble it grows from. */
    var from: Becoming? = null

    fun push(x: Float, y: Float, near: Double) { if (abs(x) + abs(y) >= 1) pushes.add(Push(x, y, near)) }

    /** False once it stands. */
    fun tick(t: Double): Boolean {
        for (p in pushes) if (p.at.isNaN()) p.at = t
        pushes.removeAll { t - it.at > MessageMotion.OVER }
        if (arrives.isNaN()) arrives = t
        if (leaves.isNaN()) leaves = t
        if (becomes.isNaN()) becomes = t
        return pushes.isNotEmpty() || listOf(arrives, leaves, becomes).any { it != Double.POSITIVE_INFINITY && t - it < MessageMotion.OVER }
    }

    /** How long since, in seconds; endless when it never began: it stands. */
    fun since(at: Double, now: Double) = if (at.isNaN()) 0.0 else if (at == Double.POSITIVE_INFINITY) Double.POSITIVE_INFINITY else max(0.0, now - at)
    fun way(now: Double): Offset {
        var x = 0f; var y = 0f
        for (p in pushes) { val s = MessageMotion.springAt(since(p.at, now), p.near).toFloat(); x += p.x * s; y += p.y * s }
        return Offset(x, y)
    }
}

/**
 * One bubble, component or line of the conversation: it is laid out where it ends up and drawn on its way there. [after]: how many
 * stand between it and the end. [comes]: it came while the person is here; [sent]: out of the text field; [end]: at the trailing side.
 */
@Composable
internal fun Modifier.moves(room: ChatRoom?, after: Int, comes: Boolean = false, sent: Boolean = false, end: Boolean = false, moves: Moves = remember { Moves() }): Modifier {
    if (room == null) return this
    val haptic = LocalHapticFeedback.current
    remember {
        if (comes) { if (sent) moves.leaves = Double.NaN else moves.arrives = Double.NaN; room.start(moves) }
        true
    }
    DisposableEffect(room) { onDispose { room.stop(moves) } }
    // One light tick as the message leaves the field; the system's own setting decides whether it is felt.
    if (comes && sent) LaunchedEffect(Unit) { haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove) }
    return layout { measurable, constraints ->
        val p = measurable.measure(constraints)
        layout(p.width, p.height) {
            val at = coordinates?.takeIf { it.isAttached }?.positionInRoot()
            if (at != null) {
                if (moves.y.isNaN()) {
                    if (comes && sent && room.field != Rect.Zero) moves.push(room.field.left + 14.dp.toPx() - (at.x + if (end) p.width - moves.bubble else 0), room.field.top + 2.dp.toPx() - at.y, 1.0)
                } else if (room.makes && moves.y != at.y && moves.since(moves.arrives, room.now) >= MessageMotion.PLACED) {
                    moves.push(0f, moves.y - at.y, MessageMotion.near(max(0, after - 1)))
                    room.start(moves)
                }
                moves.y = at.y
            }
            p.placeWithLayer(0, 0) {
                val now = room.now
                val way = moves.way(now)
                val arrives = moves.since(moves.arrives, now)
                val leaves = moves.since(moves.leaves, now)
                translationX = way.x
                translationY = way.y
                if (arrives < MessageMotion.OVER) {
                    val s = MessageMotion.springAt(arrives, 1.0).toFloat()
                    transformOrigin = TransformOrigin(if (end) 1f else 0f, 1f)
                    scaleX = 1 - (1 - MessageMotion.SMALLER) * s
                    scaleY = scaleX
                    translationY += MessageMotion.LOWER.toPx() * s
                    alpha = min(1.0, arrives / MessageMotion.SHOWS).toFloat()
                } else if (leaves < MessageMotion.OVER) alpha = min(1.0, leaves / MessageMotion.LEAVES).toFloat()
            }
        }
    }
}

/** The bubble's ground and words on their way from the bubble there was: it stays where it stands, at the bottom of its leading edge.
 *  [wide]: how wide it is drawn once it is there; none: as it is laid out. */
@Composable
internal fun Modifier.becomes(room: ChatRoom, from: Becoming, moves: Moves, ground: Color, soft: Color, /** The rim of what it becomes, where that wears one. */ rim: Color? = null, wide: (() -> Float)? = null): Modifier {
    val measurer = rememberTextMeasurer()
    val old = remember(from) { measurer.measure(from.words, MossType.body.copy(color = soft), maxLines = 1, softWrap = false) }
    val path = remember { Path() }
    remember(from) { moves.becomes = Double.NaN; room.start(moves); true }
    return drawWithContent {
        val t = moves.since(moves.becomes, room.now)
        val grown = if (t >= MessageMotion.CHANGE) 1f else MessageMotion.CHANGES.transform((t / MessageMotion.CHANGE).toFloat())
        val w = if (wide != null) wide() else from.size.width + (size.width - from.size.width) * grown
        val h = from.size.height + (size.height - from.size.height) * grown
        path.reset()
        path.addRoundRect(RoundRect(Rect(0f, size.height - h, w, size.height), CornerRadius(20.dp.toPx())))
        drawPath(path, ground)
        clipPath(path) {
            this@drawWithContent.drawContent()
            val gone = min(1.0, t / MessageMotion.OLD_WORDS).toFloat()
            if (rim != null) drawRim(path, rim)
            if (gone < 1) drawText(old, alpha = 1 - gone, topLeft = Offset(BubbleSize.horizontal.toPx(), size.height - BubbleSize.vertical.toPx() - old.size.height))
        }
    }
}

/** The new words of a bubble that changes, coming in once the old ones are going. */
internal fun Modifier.comesIn(room: ChatRoom, moves: Moves): Modifier = graphicsLayer {
    val t = moves.since(moves.becomes, room.now) / MessageMotion.NEW_WORDS
    alpha = ((t - .3) / .7).coerceIn(0.0, 1.0).toFloat()
}
