package com.waifucave.moss.phone.ui

import android.graphics.Paint
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Matrix
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathOperation
import androidx.compose.ui.graphics.asAndroidPath
import androidx.compose.ui.graphics.asComposePath
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.PhoneApp

/**
 * The app's own logo, from the masters in assets/brand (moss/app-icon.svg, moss-code/app-icon/app-icon.svg), in the masters'
 * 100 by 100 space. The cuts and the eyes are open: whatever is behind shows through them.
 */
internal object StartMark {
    val SIZE = 36.dp
    val Gold = Color(0xFFF6A217)

    private val ball by lazy {
        val eyes = Path().apply {
            addRoundRect(RoundRect(Rect(-15.5f, -10f, -5.5f, 10f), CornerRadius(5f)))
            addRoundRect(RoundRect(Rect(6f, -9f, 15f, 9f), CornerRadius(4.5f)))
            transform(Matrix().apply { translate(42.9f, 31f); rotateZ(-6f); scale(1.19f, 1.19f) })
        }
        Path().apply { addOval(Rect(0f, 0f, 100f, 100f)) } - line(8f, -3f to 85f, 103f to 26f) - eyes
    }
    private val gem by lazy {
        polygon(50f to 0f, 85f to 14f, 100f to 50f, 85f to 86f, 50f to 100f, 15f to 86f, 0f to 50f, 15f to 14f) -
            line(7f, -2f to 51f, 63f to 47f, 86f to 10f) - line(7f, 63f to 47f, 49f to 103f)
    }

    fun path(app: PhoneApp): Path = if (app == PhoneApp.moss) ball else gem

    /** Draws in the masters' space, `side` pixels wide around `centre`. */
    fun DrawScope.mark(centre: Offset, side: Float, draw: DrawScope.() -> Unit) = withTransform({
        translate(centre.x - side / 2, centre.y - side / 2)
        scale(side / 100, side / 100, Offset.Zero)
    }, draw)

    fun DrawScope.gold(app: PhoneApp, alpha: Float) = clipPath(path(app)) {
        if (app == PhoneApp.moss) {
            drawRect(Brush.radialGradient(0f to Color(0xFFDF8210), .58f to Color(0xFFF6A217), 1f to Color(0xFFFFCF55),
                center = Offset(57f, 38f), radius = 61f), Offset.Zero, FACE, alpha)
            drawPath(polygon(9f to 78f, 96f to 30f, 110f to 110f, 0f to 110f), Color(0xFFBD5600), .26f * alpha)
        } else {
            drawRect(Brush.radialGradient(0f to Color(0xFFFFF1A0), .6f to Color(0xFFFFC334), 1f to Color(0xFFE5740E),
                center = Offset(40f, 3f), radius = 96f), Offset.Zero, FACE, alpha)
            drawPath(polygon(15f to 14f, 50f to 0f, 85f to 14f, 64f to 47f), Color(0xFFFFF7CC), .72f * alpha)
            drawPath(polygon(64f to 47f, 85f to 14f, 100f to 50f, 85f to 86f), Color(0xFFFFF5C3), .36f * alpha)
            drawPath(polygon(0f to 50f, 64f to 47f, 50f to 100f, 15f to 86f), Color(0xFFCE5700), .36f * alpha)
        }
    }

    private val FACE = androidx.compose.ui.geometry.Size(100f, 100f)
    private operator fun Path.minus(other: Path) = Path.combine(PathOperation.Difference, this, other)
    private fun Path.run(points: Array<out Pair<Float, Float>>) =
        points.forEachIndexed { i, (x, y) -> if (i == 0) moveTo(x, y) else lineTo(x, y) }
    private fun polygon(vararg points: Pair<Float, Float>) = Path().apply { run(points); close() }
    private fun line(width: Float, vararg points: Pair<Float, Float>): Path {
        val pen = Paint().apply { style = Paint.Style.STROKE; strokeWidth = width; strokeMiter = 10f }
        val out = android.graphics.Path()
        pen.getFillPath(Path().apply { run(points) }.asAndroidPath(), out)
        return out.asComposePath()
    }
}

/** How strongly the grey shows: a slow rise and fall while the app is trying, dim and still when it can't connect. */
internal object StartLight {
    const val LOW = .11f
    const val HIGH = .17f
    const val STILL = .15f
    fun ink(dark: Boolean) = if (dark) Color(0xFFEDEDED) else Color(0xFF1F1F1F)
}

@Composable
internal fun startLevel(resting: Boolean): State<Float> {
    val still = LocalStill.current || animationsOff()
    if (resting || still || !inFront()) return rememberUpdatedState(if (still && !resting) StartLight.STILL else StartLight.LOW)
    return rememberInfiniteTransition(label = "Start").animateFloat(StartLight.LOW, StartLight.HIGH,
        infiniteRepeatable(tween(1400, easing = CubicBezierEasing(.42f, 0f, .58f, 1f)), RepeatMode.Reverse), label = "Light")
}

/** The grey logo alone. Only its drawing reads the light: nothing is composed again while it breathes. */
@Composable
internal fun StartMarkView(app: PhoneApp, resting: Boolean, modifier: Modifier = Modifier) {
    val ink = StartLight.ink(MossTheme.colors.dark)
    val level = startLevel(resting)
    Canvas(modifier.size(StartMark.SIZE)) {
        with(StartMark) { mark(center, size.width) { drawPath(path(app), ink, level.value) } }
    }
}
