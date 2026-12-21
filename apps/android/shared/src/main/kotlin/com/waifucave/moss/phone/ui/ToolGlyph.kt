package com.waifucave.moss.phone.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.unit.dp

internal fun toolIcon(wire: String): MossIcon {
    fun key(part: String) = part.filterNot { it == '-' || it == '_' || it == ' ' }
    val parts = wire.lowercase().split("__").toMutableList()
    if (parts.firstOrNull() == "mcp" || parts.firstOrNull() == "plugin") parts.removeAt(0)
    if (parts.firstOrNull().orEmpty() in MossToolData.local) parts.removeAt(0)
    val leaf = parts.removeLastOrNull().orEmpty()
    val server = key(parts.firstOrNull().orEmpty())
    MossToolData.server(server)?.let { return it }
    if (server.isNotEmpty() && server !in MossToolData.passthrough) return MossIcon.Plugin
    return MossToolData.call(key(leaf)) ?: MossToolData.call(key(leaf.substringBefore(' ')))
        ?: if (server.isEmpty()) MossIcon.Tools else MossIcon.Plugin
}

internal data class ToolPose(val ms: Float, val x: Float, val y: Float)

internal fun toolPose(frames: List<ToolPose>, ms: Float): ToolPose {
    val index = frames.indexOfFirst { it.ms >= ms }
    if (index < 0) return frames.last()
    if (index == 0) return frames.first()
    val a = frames[index - 1]
    val b = frames[index]
    val t = (ms - a.ms) / (b.ms - a.ms)
    fun mix(start: Float, end: Float) = start + (end - start) * t
    return ToolPose(ms, mix(a.x, b.x), mix(a.y, b.y))
}

/** Cache the paths once per visible tool, independent of the frame clock. */
internal class ToolLayers(icon: MossIcon) {
    private val terminal = icon == MossIcon.Terminal
    private val poses = if (terminal) MossToolData.terminal else MossToolData.pointer
    val duration = if (terminal) MossToolData.TERMINAL_DURATION else MossToolData.POINTER_DURATION
    private val inset = if (terminal) MossToolData.TERMINAL_INSET else 0f
    private val pen = Stroke(width = MossIcon.STROKE, cap = StrokeCap.Round, join = StrokeJoin.Round)
    private val frame: Path
    private val moving: Path

    init {
        val fixed = if (terminal) MossToolData.TERMINAL_FIXED else MossToolData.POINTER_FIXED
        val sections = icon.pathData.split(" M")
        frame = PathParser().parsePathString(sections.take(fixed).joinToString(" M")).toPath()
        val part = PathParser().parsePathString("M" + sections.drop(fixed).joinToString(" M")).toPath()
        moving = if (!terminal) part else Path().apply {
            addPath(part)
            addPath(PathParser().parsePathString(MossToolData.TERMINAL_OUTPUT).toPath())
            addPath(part, Offset(0f, MossToolData.TERMINAL_ADVANCE))
        }
    }

    fun draw(scope: DrawScope, ink: Color, ms: Float) = with(scope) {
        val pose = toolPose(poses, ms)
        scale(size.width / MossIcon.GRID, pivot = Offset.Zero) {
            drawPath(frame, ink, style = pen)
            clipRect(inset, inset, MossIcon.GRID - inset, MossIcon.GRID - inset) {
                val y = if (terminal) pose.y % MossToolData.TERMINAL_ADVANCE else pose.y
                translate(pose.x, y) { drawPath(moving, ink, style = pen) }
            }
        }
    }
}

/** The square stays still. Scroll the terminal or move the pointer for visible, active calls only. */
@Composable
internal fun ToolGlyph(icon: MossIcon, running: Boolean) {
    val ink = MossTheme.colors.secondary
    val modifier = Modifier.size(18.dp)
    val terminal = icon == MossIcon.Terminal
    if (!running || (!terminal && icon != MossIcon.ComputerUse) || LocalStill.current || animationsOff() || !inFront()) {
        Icon(icon.vector, contentDescription = null, modifier = modifier, tint = ink)
        return
    }
    val layers = remember(icon) { ToolLayers(icon) }
    var visible by remember { mutableStateOf(false) }
    var ms by remember(icon) { mutableFloatStateOf(0f) }
    if (visible) LaunchedEffect(icon) {
        val start = withFrameNanos { it }
        var due = start
        while (true) {
            val now = withFrameNanos { it }
            if (now < due) continue
            ms = ((now - start) / 1_000_000L % layers.duration).toFloat()
            due = now + 33_333_333L - (now - due) % 33_333_333L
        }
    }
    Canvas(modifier.trackVisibility { visible = it }) {
        layers.draw(this, ink, ms)
    }
}
