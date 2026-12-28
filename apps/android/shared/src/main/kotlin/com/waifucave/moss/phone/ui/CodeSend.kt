package com.waifucave.moss.phone.ui

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.AnimationVector1D
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.lazy.LazyListLayoutInfo
import androidx.compose.runtime.mutableStateListOf
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch

/** The list is already scrolled to its final position. Move only the drawing,
 * adding the distance still to go from any send immediately before this one. */
internal class CodeSend(private var last: String?) {
    private val slides = mutableStateListOf<Animatable<Float, AnimationVector1D>>()

    fun changed(id: String?): Boolean {
        val before = last
        last = id
        return id != null && id != before
    }

    fun start(scope: CoroutineScope, key: String, layout: LazyListLayoutInfo) {
        val row = layout.visibleItemsInfo.firstOrNull { it.key == key } ?: return
        val height = layout.viewportEndOffset - layout.afterContentPadding
        val slide = Animatable((height - row.offset + layout.mainAxisItemSpacing).coerceIn(0, layout.viewportSize.height).toFloat())
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            slides.add(slide)
            try {
                slide.animateTo(0f, tween(220, easing = CubicBezierEasing(.22f, .72f, .24f, 1f)))
            } finally { slides.remove(slide) }
        }
    }

    fun distance() = slides.fold(0f) { y, slide -> y + slide.value }
}
