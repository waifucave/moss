package com.waifucave.moss.phone.ui

import androidx.compose.foundation.border
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.unit.dp

// The thin rim of what stands on a bot's ground beside its words: a coding session, a table, a block of code. One and the same line
// around all of them, following the bubble's corners: what is changed here changes on each.

/** How much of the text's colour it takes: a step darker than the ground on light, lighter on dark. */
internal const val RIM_STRENGTH = .16f
private val RIM_WIDTH = 1.dp
internal val BUBBLE_RADIUS = 24.dp
internal val BUBBLE_SHAPE = RoundedCornerShape(BUBBLE_RADIUS)

/** The rim's colour as it stands on the bubble's ground. */
@Composable
internal fun rimColour(): Color = MossTheme.colors.run { text.copy(alpha = RIM_STRENGTH).compositeOver(botBubble) }

/** The rim around something with the bubble's corners. */
@Composable
internal fun Modifier.bubbleRim(shape: androidx.compose.ui.graphics.Shape = BUBBLE_SHAPE): Modifier = border(RIM_WIDTH, rimColour(), shape)

/** The rim within a ground that is drawn by hand, because it grows or its top edge moves. */
internal fun DrawScope.drawRim(ground: Path, colour: Color) = clipPath(ground) { drawPath(ground, colour, style = Stroke(2 * RIM_WIDTH.toPx())) }
