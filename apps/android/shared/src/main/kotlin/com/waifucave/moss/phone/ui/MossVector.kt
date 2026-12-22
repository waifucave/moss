package com.waifucave.moss.phone.ui

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.unit.dp

/** Compose supplies the tint, size, accessibility and touch target as before. Parse once per drawing. */
internal fun iconVector(id: String, data: String): ImageVector =
    ImageVector.Builder(
        name = "MOSS/$id",
        defaultWidth = 24.dp,
        defaultHeight = 24.dp,
        viewportWidth = MossIcon.GRID,
        viewportHeight = MossIcon.GRID,
        autoMirror = id in setOf("sidebar", "arrow-left", "chevron-left", "chevron-right", "chevrons-left", "reply"),
    ).addPath(
        pathData = PathParser().parsePathString(data).toNodes(),
        fill = if (id == "stop") SolidColor(Color.Black) else null,
        stroke = SolidColor(Color.Black),
        strokeLineWidth = MossIcon.STROKE,
        strokeLineCap = StrokeCap.Round,
        strokeLineJoin = StrokeJoin.Round,
    ).build()
