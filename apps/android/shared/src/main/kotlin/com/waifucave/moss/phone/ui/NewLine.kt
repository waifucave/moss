package com.waifucave.moss.phone.ui

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.unit.dp
import kotlin.math.PI
import kotlin.math.sin

/** Before the first thing that came since the person last saw the session's end: the word between two thin waves, in their own colour. */
@Composable
internal fun NewLine() {
    val colour = personLine()
    val still = LocalStill.current || animationsOff()
    // It runs by three waves as it comes; then it lies still.
    val shift = remember { Animatable(if (still) 3f else 0f) }
    LaunchedEffect(Unit) { shift.animateTo(3f, tween(2400, easing = LinearOutSlowInEasing)) }
    Row(Modifier.fillMaxWidth().padding(vertical = 10.dp).testTag("new-line").clearAndSetSemantics { contentDescription = phoneText("New"); heading() },
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(11.dp)) {
        Wave(colour, { shift.value }, Modifier.weight(1f))
        Text(phoneText("New"), style = MossType.footnote, color = colour)
        Wave(colour, { shift.value }, Modifier.weight(1f))
    }
}

@Composable
private fun Wave(colour: Color, shift: () -> Float, modifier: Modifier) {
    Canvas(modifier.height(4.dp).clipToBounds()) {
        val step = 1.dp.toPx()
        val path = Path()
        var x = 0f
        while (x <= size.width) {
            val y = center.y - sin((x / 12.dp.toPx() + shift()) * 2 * PI).toFloat() * 1.2.dp.toPx()
            if (x == 0f) path.moveTo(x, y) else path.lineTo(x, y)
            x += step
        }
        drawPath(path, colour.copy(alpha = .7f), style = Stroke(1.dp.toPx()))
    }
}

/** The person's own colour, their shard's seam, for what is thin or small on the conversation's ground. */
@Composable
internal fun personLine(): Color {
    val ground = MossTheme.colors.background
    val design = LocalShard.current
    return remember(design, ground) { readableOn(design.seamColor(), ground) }
}

/** The colour, moved towards black or white as far as it takes to stand 4.5 to 1 against `ground`. */
internal fun readableOn(colour: Color, ground: Color): Color {
    val under = ground.luminance()
    val end = if (under > .18f) Color.Black else Color.White
    for (i in 0..20) {
        val mixed = lerp(colour, end, i / 20f)
        val light = mixed.luminance()
        if ((maxOf(light, under) + .05f) / (minOf(light, under) + .05f) >= 4.5f) return mixed
    }
    return end
}
