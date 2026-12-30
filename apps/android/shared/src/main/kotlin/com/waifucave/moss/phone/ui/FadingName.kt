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
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextFieldColors
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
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
import androidx.compose.ui.text.style.ResolvedTextDirection
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/**
 * A session's or bot's name on one line: drawn whole and, when it does not fit, faded out at its trailing end (as the Mac's is)
 * instead of ending in "…". A name that fits is drawn as it was. TalkBack still reads the whole name (the text is clipped, not cut).
 */
object NameFade {
    val WIDTH: Dp = 28.dp

    /** With wrapping off Compose lays out a paragraph at its full width.
     * Keep its reading start inside the viewport before clipping it. */
    internal fun offset(line: Rect, width: Float, rtl: Boolean): Float = when {
        line.width <= width -> 0f
        rtl -> width - line.right
        else -> -line.left
    }
}

@Composable
fun NameText(text: String, style: TextStyle, color: Color, modifier: Modifier = Modifier) {
    FadingText(text = text, style = style, color = color, maxLines = 1, softWrap = false, modifier = modifier)
}

/** Give a conversation heading two lines at accessibility sizes. A wrapped word can end well
 * before the edge of the column, so put the fade over the last visible word, on its line alone. */
@Composable
internal fun ConversationTitle(text: String, style: TextStyle, color: Color, modifier: Modifier) {
    FadingText(text, style, color, modifier, maxLines = if (largeText()) 2 else 1)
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
    FadingText(remember(text) { androidx.compose.ui.text.AnnotatedString(text) }, style, color, modifier, maxLines, softWrap, textAlign)
}

@Composable
fun FadingText(
    text: androidx.compose.ui.text.AnnotatedString,
    style: TextStyle,
    color: Color,
    modifier: Modifier = Modifier,
    maxLines: Int = 1,
    softWrap: Boolean = maxLines > 1,
    textAlign: androidx.compose.ui.text.style.TextAlign? = null,
) {
    var end by remember(text, maxLines, softWrap) { mutableStateOf<Pair<Rect, Boolean>?>(null) }
    // Compose otherwise resolves an unspecified paragraph direction from the
    // window, even for an Arabic title in an English session.
    Text(text, style = style.copy(textDirection = TextDirection.Content), color = color, maxLines = maxLines, softWrap = softWrap, textAlign = textAlign,
        overflow = if (softWrap) TextOverflow.Clip else TextOverflow.Visible,
        onTextLayout = { layout ->
            end = if (!layout.hasVisualOverflow || layout.lineCount == 0) null else {
                val last = layout.lineCount - 1
                val bounds = Rect(layout.getLineLeft(last), layout.getLineTop(last), layout.getLineRight(last), layout.getLineBottom(last))
                bounds to (layout.getParagraphDirection(layout.getLineStart(last)) == ResolvedTextDirection.Rtl)
            }
        },
        modifier = if (end == null) modifier else modifier.clipToBounds().graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen).drawWithContent {
            val (line, rtl) = end ?: return@drawWithContent drawContent()
            val offset = if (softWrap) 0f else NameFade.offset(line, size.width, rtl)
            translate(left = offset) { this@drawWithContent.drawContent() }
            val left = (line.left + offset).coerceIn(0f, size.width)
            val right = (line.right + offset).coerceIn(0f, size.width)
            val w = minOf(NameFade.WIDTH.toPx(), (right - left) / 2)
            if (w <= 0f) return@drawWithContent
            val x = if (rtl) left else right - w
            val colors = if (rtl) listOf(Color.Transparent, Color.Black) else listOf(Color.Black, Color.Transparent)
            drawRect(Brush.horizontalGradient(colors, x, x + w), Offset(x, line.top), Size(w, line.height), blendMode = BlendMode.DstIn)
        })
}

/**
 * A name in an outlined field of one line, drawn as a name is: it fades at its end as long as more of it lies beyond the field's edge.
 * The field keeps the whole name, for TalkBack and all else. [keepsEnd]: a path, which says the most at its end; that shows, and its beginning fades.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun NameField(name: String, change: (String) -> Unit, label: String, colors: TextFieldColors, modifier: Modifier = Modifier, enabled: Boolean = true, most: Int = 200, keepsEnd: Boolean = false) {
    val source = remember { MutableInteractionSource() }
    val writing by source.collectIsFocusedAsState()
    val written = rememberTextFieldState(name, if (keepsEnd) TextRange(name.length) else TextRange.Zero)
    // What it and its owner last agreed on: what differs in the field was written, what differs outside was set there.
    val agreed = remember { arrayOf(name) }
    SideEffect { if (name != agreed[0]) { agreed[0] = name; written.setTextAndPlaceCursorAtEnd(name) } }
    val told by rememberUpdatedState(change)
    val moved = rememberScrollState()
    LaunchedEffect(written) { snapshotFlow { written.text.toString() }.collect { if (it != agreed[0]) { agreed[0] = it; told(it) } } }
    // Left, it shows the name's beginning again, or the path's end.
    LaunchedEffect(writing, if (keepsEnd) moved.maxValue else 0) { if (!writing) moved.scrollTo(if (keepsEnd) moved.maxValue else 0) }
    // The label stands half over the outline, as in the system's own field.
    val over = with(LocalDensity.current) { (MaterialTheme.typography.bodySmall.lineHeight / 2).toDp() }
    BasicTextField(
        state = written, enabled = enabled, inputTransformation = InputTransformation.maxLength(most), lineLimits = TextFieldLineLimits.SingleLine, interactionSource = source, scrollState = moved,
        modifier = modifier.semantics(mergeDescendants = true) {}.padding(top = over).defaultMinSize(minHeight = OutlinedTextFieldDefaults.MinHeight),
        textStyle = LocalTextStyle.current.copy(color = if (enabled) MossTheme.colors.text else colors.disabledTextColor), cursorBrush = SolidColor(MossTheme.colors.text),
        decorator = { inner ->
            OutlinedTextFieldDefaults.DecorationBox(
                value = written.text.toString(), enabled = enabled, singleLine = true, visualTransformation = VisualTransformation.None, interactionSource = source, colors = colors,
                label = { Text(label) },
                innerTextField = { Box(Modifier.fillMaxWidth().fadeEnd(moved.canScrollForward).fadeStart(moved.canScrollBackward)) { inner() } },
            )
        },
    )
}

/** The leading [width] of what is drawn fades in from nothing, when [on]. */
private fun Modifier.fadeStart(on: Boolean, width: Dp = NameFade.WIDTH): Modifier =
    if (!on) this else this
        .graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen)
        .drawWithContent {
            drawContent()
            val w = width.toPx().coerceAtMost(size.width)
            drawRect(brush = Brush.horizontalGradient(listOf(Color.Transparent, Color.Black), startX = 0f, endX = w), size = Size(w, size.height), blendMode = BlendMode.DstIn)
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
