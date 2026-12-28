package com.waifucave.moss.phone.ui

import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.input.InputTransformation
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.maxLength
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextFieldColors
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/**
 * A session's or bot's name on one line: drawn whole and, when it does not fit, faded out at its trailing end (as the Mac's is)
 * instead of ending in "…". A name that fits is drawn as it was. TalkBack still reads the whole name (the text is clipped, not cut).
 */
object NameFade {
    val WIDTH: Dp = 28.dp
}

@Composable
fun NameText(text: String, style: TextStyle, color: Color, modifier: Modifier = Modifier) {
    FadingText(text = text, style = style, color = color, maxLines = 1, softWrap = false, modifier = modifier)
}

/**
 * Text drawn whole up to [maxLines] and faded out at its trailing end when it overflows, never ending in an ellipsis.
 * TalkBack still reads the whole string.
 */
@Composable
fun FadingText(
    text: String,
    style: TextStyle,
    color: Color,
    modifier: Modifier = Modifier,
    maxLines: Int = 1,
    softWrap: Boolean = maxLines > 1,
    textAlign: androidx.compose.ui.text.style.TextAlign? = null,
) {
    var overflows by remember(text, maxLines) { mutableStateOf(false) }
    Text(
        text = text,
        style = style,
        color = color,
        maxLines = maxLines,
        softWrap = softWrap,
        textAlign = textAlign,
        overflow = TextOverflow.Clip,
        onTextLayout = { overflows = it.hasVisualOverflow },
        modifier = modifier.fadeEnd(overflows),
    )
}

/**
 * A name in an outlined field of one line, drawn as a name is: it fades at its end as long as more of it lies beyond the field's edge.
 * The field keeps the whole name, for TalkBack and all else. [name] is what it begins with; from then on what is written is told to [change].
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun NameField(name: String, change: (String) -> Unit, label: String, colors: TextFieldColors, modifier: Modifier = Modifier, enabled: Boolean = true) {
    val source = remember { MutableInteractionSource() }
    val writing by source.collectIsFocusedAsState()
    val written = rememberTextFieldState(name, TextRange.Zero)
    val told by rememberUpdatedState(change)
    val moved = rememberScrollState()
    LaunchedEffect(written) { snapshotFlow { written.text.toString() }.collect { told(it) } }
    // Left, it shows the name's beginning again.
    LaunchedEffect(writing) { if (!writing) moved.scrollTo(0) }
    // The label stands half over the outline, as in the system's own field.
    val over = with(LocalDensity.current) { (MaterialTheme.typography.bodySmall.lineHeight / 2).toDp() }
    BasicTextField(
        state = written, enabled = enabled, inputTransformation = InputTransformation.maxLength(200), lineLimits = TextFieldLineLimits.SingleLine, interactionSource = source, scrollState = moved,
        modifier = modifier.semantics(mergeDescendants = true) {}.padding(top = over).defaultMinSize(minHeight = OutlinedTextFieldDefaults.MinHeight),
        textStyle = LocalTextStyle.current.copy(color = if (enabled) MossTheme.colors.text else colors.disabledTextColor), cursorBrush = SolidColor(MossTheme.colors.text),
        decorator = { inner ->
            OutlinedTextFieldDefaults.DecorationBox(
                value = written.text.toString(), enabled = enabled, singleLine = true, visualTransformation = VisualTransformation.None, interactionSource = source, colors = colors,
                label = { Text(label) },
                innerTextField = { Box(Modifier.fillMaxWidth().fadeEnd(moved.canScrollForward)) { inner() } },
            )
        },
    )
}

/** The trailing [width] of what is drawn fades to nothing, when [on]. */
fun Modifier.fadeEnd(on: Boolean, width: Dp = NameFade.WIDTH): Modifier =
    if (!on) this else this
        .graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen)
        .drawWithContent {
            drawContent()
            val w = width.toPx().coerceAtMost(size.width)
            drawRect(
                brush = Brush.horizontalGradient(listOf(Color.Black, Color.Transparent), startX = size.width - w, endX = size.width),
                topLeft = Offset(size.width - w, 0f), size = Size(w, size.height), blendMode = BlendMode.DstIn,
            )
        }
