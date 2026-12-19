package com.waifucave.moss.phone.ui

import android.graphics.Matrix
import android.graphics.RadialGradient
import android.graphics.Shader
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.ShaderBrush
import kotlin.math.roundToInt

/** The body-only fill in docs/bot-materials.md. Reuse the shader until the sleep fade changes its colour. */
internal class FaceGlow(private val bounds: Rect) {
    private var last: String? = null
    private var cached: ShaderBrush? = null

    fun brush(fill: String): ShaderBrush {
        cached?.let { if (last == fill) return it }
        val shader = RadialGradient(.57f, .38f, .61f, stops(fill), floatArrayOf(0f, .58f, 1f), Shader.TileMode.CLAMP)
        shader.setLocalMatrix(Matrix().apply {
            setScale(bounds.width, bounds.height)
            postTranslate(bounds.left, bounds.top)
        })
        return ShaderBrush(shader).also { cached = it; last = fill }
    }

    companion object {
        fun forMaterial(material: String?, bounds: Rect) = if (material == "glow") FaceGlow(bounds) else null

        fun stops(fill: String): IntArray {
            val rgb = if (fill.startsWith("#")) {
                val v = fill.drop(1).toInt(16)
                listOf(v shr 16, (v shr 8) and 255, v and 255)
            } else fill.removePrefix("rgb(").removeSuffix(")").split(',').map { it.trim().toInt() }
            fun packed(channels: List<Int>) = channels.fold(255) { acc, v -> (acc shl 8) or v }
            val body = packed(rgb)
            if (body == 0xFFF6A217.toInt()) return intArrayOf(0xFFDF8210.toInt(), body, 0xFFFFCF55.toInt())
            val warmth = (rgb.max() - rgb.min()) * .04
            val core = rgb.mapIndexed { i, v -> (v * .88 + (if (i == 0) warmth else 0.0)).roundToInt() }
            val rim = rgb.map { (it + (255 - it) * .35).roundToInt() }
            return intArrayOf(packed(core), body, packed(rim))
        }
    }
}
