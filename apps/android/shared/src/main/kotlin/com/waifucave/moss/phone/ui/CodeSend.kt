package com.waifucave.moss.phone.ui

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.lazy.LazyListLayoutInfo
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.graphicsLayer
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch

internal enum class CodeSendStyle(val ms: Int) { Lift(280), Slide(220), Unfold(180) }

/** The list is already scrolled to its final position. Move only the drawing,
 * adding the distance still to go from any send immediately before this one. */
internal class CodeSend(private var last: String?) {
    private class Push(val id: String, val by: Float) {
        val left = Animatable(1f)
    }
    private val pushes = mutableStateListOf<Push>()

    fun changed(id: String?): Boolean {
        val before = last
        last = id
        return id != null && id != before
    }

    fun start(scope: CoroutineScope, id: String, key: String, layout: LazyListLayoutInfo) {
        val row = layout.visibleItemsInfo.firstOrNull { it.key == key } ?: return
        val height = layout.viewportEndOffset - layout.afterContentPadding
        val push = Push(id, (height - row.offset + layout.mainAxisItemSpacing).coerceIn(0, layout.viewportSize.height).toFloat())
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            pushes.add(push)
            try {
                push.left.animateTo(0f, tween(codeSendStyle.ms, easing = CubicBezierEasing(.22f, .72f, .24f, 1f)))
            } finally { pushes.remove(push) }
        }
    }

    fun distance() = if (codeSendStyle == CodeSendStyle.Unfold) 0f else pushes.fold(0f) { y, p -> y + p.by * p.left.value }
    fun left(id: String) = pushes.firstOrNull { it.id == id }?.left?.value ?: 0f
}

internal fun Modifier.codeBubble(send: CodeSend?, id: String, color: Color): Modifier {
    if (send == null || codeSendStyle == CodeSendStyle.Slide) return background(color, BUBBLE_SHAPE)
    return drawBehind {
        val left = send.left(id)
        val unfold = codeSendStyle == CodeSendStyle.Unfold
        val alpha = if (unfold) 1 - left else (1 - left / .6f).coerceAtLeast(0f)
        scale(if (unfold) 1 - .92f * left else 1f, 1f, Offset(size.width, size.height / 2)) {
            drawRoundRect(color, cornerRadius = CornerRadius(minOf(size.minDimension / 2, BUBBLE_RADIUS.toPx())), alpha = alpha)
        }
    }
}

internal fun Modifier.codeLift(send: CodeSend?, id: String, own: Moves): Modifier =
    if (send == null || codeSendStyle != CodeSendStyle.Lift) this else graphicsLayer {
        translationX = -(size.width - own.bubble) * send.left(id)
    }
