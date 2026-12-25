package com.waifucave.moss.phone.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp

/** The chosen tab's sign, as on the iPhone (`MossGlyph.swift`): its own silhouette, solid, with the small details inside it left open so the
 *  pill shows through them. */
internal class SolidSign(private val icon: MossIcon) {
    private val parts = icon.pathData.split(" M").mapIndexed { i, part ->
        val d = if (i == 0) part else "M$part"
        val open = when (icon) {
            MossIcon.Calendar -> i >= 3
            MossIcon.Chat, MossIcon.Folder, MossIcon.Memory -> i > 0
            MossIcon.Agent -> i > 2
            else -> false
        }
        Triple(PathParser().parsePathString(d).toPath(), open, part.endsWith("Z") || icon == MossIcon.Laptop)
    }

    /** Into a layer of its own: what stays open is taken out of it. */
    fun draw(scope: DrawScope, ink: Color) = with(scope) {
        scale(size.width / MossIcon.GRID, size.height / MossIcon.GRID, pivot = androidx.compose.ui.geometry.Offset.Zero) {
            val line = Stroke(MossIcon.STROKE, cap = StrokeCap.Round, join = StrokeJoin.Round)
            for ((path, open, closed) in parts) {
                val mode = if (open) BlendMode.Clear else BlendMode.SrcOver
                if (closed) drawPath(path, ink, blendMode = mode)
                drawPath(path, ink, style = line, blendMode = mode)
            }
        }
    }
}

@Composable
internal fun SolidTabSign(icon: MossIcon, title: String, modifier: Modifier = Modifier) {
    val sign = remember(icon) { SolidSign(icon) }
    val ink = MossTheme.colors.text
    Canvas(modifier.size(24.dp).graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
        .semantics { contentDescription = title; role = Role.Image }) { sign.draw(this, ink) }
}
