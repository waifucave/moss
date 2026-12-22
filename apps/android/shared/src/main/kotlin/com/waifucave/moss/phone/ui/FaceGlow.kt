package com.waifucave.moss.phone.ui

import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.RadialGradient
import android.graphics.Shader
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.ShaderBrush
import androidx.compose.ui.graphics.asAndroidPath
import androidx.compose.ui.graphics.asComposePath
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import kotlin.math.roundToInt

/** Body-only recipes from docs/bot-materials.md. The outline moves, its local paint stays fixed. */
internal class FaceGlow private constructor(private val material: String, private val bounds: Rect) {
    private var last: String? = null
    private var brush: ShaderBrush? = null
    private var rim = Color.Unspecified
    private var light = Color.Unspecified
    private var shade = Color.Unspecified
    private val edge = Stroke(width = bounds.width * .05f)
    private var rimPath: Path? = null
    private var triedRim = false
    private val fold = if (material == "fold") Path().apply {
        moveTo(bounds.left + .2f * bounds.width, bounds.bottom)
        lineTo(bounds.right, bounds.top + .2f * bounds.height)
        lineTo(bounds.right, bounds.bottom)
        close()
    } else null

    fun draw(scope: DrawScope, outline: Path, fill: String) {
        if (last != fill) {
            prepare(fill)
            last = fill
        }
        with(scope) {
            if (fold != null) {
                drawPath(outline, light)
                clipPath(outline) { drawPath(fold, shade) }
            } else {
                drawPath(outline, checkNotNull(brush))
                if (rim != Color.Unspecified) {
                    if (!triedRim) {
                        rimPath = innerRim(outline)
                        triedRim = true
                    }
                    val border = rimPath
                    if (border != null) drawPath(border, rim)
                    else clipPath(outline) { drawPath(outline, rim, style = edge) }
                }
            }
        }
    }

    // The animation transforms the same outline. Intersect its stroke with the body once,
    // instead of rasterizing a fresh clip and stroke on every display tick.
    private fun innerRim(outline: Path): Path? {
        val body = outline.asAndroidPath()
        val border = android.graphics.Path()
        val pen = Paint().apply {
            style = Paint.Style.STROKE
            strokeWidth = edge.width
        }
        if (!pen.getFillPath(body, border)) return null
        if (!border.op(body, android.graphics.Path.Op.INTERSECT) || border.isEmpty) return null
        return border.asComposePath()
    }

    private fun prepare(fill: String) {
        val channels = rgb(fill)
        fun tint(amount: Double, alpha: Double = 1.0) = packed(channels.map {
            (if (amount < 0) it * (1 + amount) else it + (255 - it) * amount).roundToInt()
        }, (alpha * 255).roundToInt())
        val shader: Shader = when (material) {
            "clay" -> {
                rim = Color(tint(-.45, .26))
                RadialGradient(.34f, .23f, .84f, intArrayOf(tint(.39), packed(channels), tint(-.17), tint(-.43)),
                    floatArrayOf(0f, .48f, .78f, 1f), Shader.TileMode.CLAMP)
            }
            "glass" -> {
                rim = Color(tint(.82, .94))
                LinearGradient(0f, 0f, 0f, 1f, intArrayOf(tint(-.24), tint(.06), tint(.68, .95), tint(.10, .89),
                    tint(.27, .74), tint(-.04, .86), tint(.49, .91), tint(-.14, .96), tint(-.36)),
                    floatArrayOf(0f, .08f, .18f, .29f, .52f, .69f, .79f, .87f, 1f), Shader.TileMode.CLAMP)
            }
            "fold" -> {
                light = Color(tint(.12))
                shade = Color(tint(-.27))
                return
            }
            else -> RadialGradient(.57f, .38f, .61f, glowStops(channels), floatArrayOf(0f, .58f, 1f), Shader.TileMode.CLAMP)
        }
        shader.setLocalMatrix(Matrix().apply {
            setScale(bounds.width, bounds.height)
            postTranslate(bounds.left, bounds.top)
        })
        brush = ShaderBrush(shader)
    }

    companion object {
        fun forMaterial(material: String?, bounds: Rect) = when (material) {
            "glow", "clay", "glass", "fold" -> FaceGlow(requireNotNull(material), bounds)
            else -> null
        }

        private fun rgb(fill: String) = if (fill.startsWith("#")) {
            val v = fill.drop(1).toInt(16)
            listOf(v shr 16, (v shr 8) and 255, v and 255)
        } else fill.removePrefix("rgb(").removeSuffix(")").split(',').map { it.trim().toInt() }

        private fun packed(channels: List<Int>, alpha: Int = 255) = channels.fold(alpha) { acc, v -> (acc shl 8) or v }
        fun stops(fill: String): IntArray = glowStops(rgb(fill))
        private fun glowStops(rgb: List<Int>): IntArray {
            val body = packed(rgb)
            if (body == 0xFFF6A217.toInt()) return intArrayOf(0xFFDF8210.toInt(), body, 0xFFFFCF55.toInt())
            val warmth = (rgb.max() - rgb.min()) * .04
            val core = rgb.mapIndexed { i, v -> (v * .88 + (if (i == 0) warmth else 0.0)).roundToInt() }
            val rim = rgb.map { (it + (255 - it) * .35).roundToInt() }
            return intArrayOf(packed(core), body, packed(rim))
        }
    }
}
