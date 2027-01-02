package com.waifucave.moss.phone.ui

import android.os.Build
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.BlurEffect
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.TileMode
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.unit.dp

/**
 * How a bot's step takes the place of the one before: the old words blur away while the new ones come into focus, each where it stands, and
 * the bubble goes to their width in the same movement. Then they stand, and a soft light runs through them while the bot is still at it. The
 * desktop's `writtenStep.ts` and the iPhone's `WrittenStep.swift` hold the same times.
 */
internal object WrittenStep {
    /** How long the change takes (ms). */
    const val CHANGE = 400L
    /** How blurred the words are where they come from and where they go. */
    val BLUR = 7.dp
    /** The light: how long it takes through the words, how long it is away (ms), and how wide it is, as a part of the words. */
    const val SWEEP = 1_700L
    const val REST = 900L
    const val BAND = .5f

    /** How far the change is [t] ms after it began: 0 the old words, 1 the new ones. */
    fun at(t: Long): Float = FastOutSlowInEasing.transform((t / CHANGE.toFloat()).coerceIn(0f, 1f))
}

/** What a thinking bubble knows of its words from one step to the next. Only the drawing reads how far the change is, and where the light is. */
internal class StepWords {
    /** How far the change is; 1: the words stand. */
    val change = mutableFloatStateOf(1f)
    /** Where the light is: 0 before the words, 1 past them; NaN: there is none. */
    val light = mutableFloatStateOf(Float.NaN)
    var step: String? = null
    /** The newest step the bot said, for when it says something while it uses the computer. */
    var said: String? = null
    /** The words before, while they go. */
    var before by mutableStateOf<String?>(null)
    /** How wide the bubble was drawn when the change began (px). */
    var start = 0f
}

/** In focus and there at 1, out of focus and gone at 0. (Before Android 12 a system can't blur: there the words only fade.) */
internal fun Modifier.focused(there: () -> Float): Modifier = graphicsLayer {
    val at = there()
    alpha = at
    val blur = WrittenStep.BLUR.toPx() * (1 - at)
    renderEffect = if (Build.VERSION.SDK_INT >= 31 && blur > .1f) BlurEffect(blur, blur, TileMode.Decal) else null
}

/** The soft light that runs through the letters, and only through them. */
internal fun Modifier.lit(words: StepWords, light: Color): Modifier =
    graphicsLayer { compositingStrategy = if (words.light.floatValue.isNaN()) CompositingStrategy.Auto else CompositingStrategy.Offscreen }.drawWithContent {
        drawContent()
        val at = words.light.floatValue
        if (at.isNaN()) return@drawWithContent
        val band = size.width * WrittenStep.BAND
        val x = -band + at * (size.width + band)
        drawRect(Brush.horizontalGradient(listOf(light.copy(alpha = 0f), light, light.copy(alpha = 0f)), startX = x, endX = x + band),
            topLeft = Offset(x, 0f), size = Size(band, size.height), blendMode = BlendMode.SrcAtop)
    }
