package com.waifucave.moss.phone.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties

private object WholeWindow : PopupPositionProvider {
    override fun calculatePosition(anchorBounds: IntRect, windowSize: IntSize, layoutDirection: LayoutDirection, popupContentSize: IntSize) = IntOffset.Zero
}

/**
 * A composer's menu over the keyboard's top rows, the keyboard still up. A window that takes no focus (FLAG_NOT_FOCUSABLE) is one
 * the keyboard has nothing to do with, so Android draws it above the keyboard, and the text field keeps its focus and its cursor.
 * [keyboardTop] is in pixels from the window's top. A tap beside the card, over the keys too, closes it.
 */
@Composable
internal fun OverKeys(keyboardTop: Int, onClose: () -> Unit, card: @Composable () -> Unit) {
    Popup(WholeWindow, properties = PopupProperties(focusable = false, dismissOnBackPress = false, dismissOnClickOutside = false, clippingEnabled = false)) {
        Box(Modifier.fillMaxSize().testTag("over-keys")) {
            Box(Modifier.matchParentSize().clickable(remember { MutableInteractionSource() }, null, onClick = onClose).semantics { contentDescription = phoneText("Close") })
            Box(Modifier.layout { measurable, space ->
                val side = 16.dp.roundToPx()
                val top = 56.dp.roundToPx()
                // Over the suggestions and the first row of keys; a card too tall for that reaches further down before it scrolls.
                val floor = space.maxHeight - side
                val placed = measurable.measure(space.copy(minWidth = 0, minHeight = 0, maxWidth = space.maxWidth - side * 2, maxHeight = (floor - top).coerceAtLeast(0)))
                val foot = (keyboardTop + 84.dp.roundToPx()).coerceAtLeast(top + placed.height).coerceAtMost(floor)
                layout(space.maxWidth, space.maxHeight) { placed.placeRelative(side, foot - placed.height) }
            }.testTag("over-keys-card")) { card() }
        }
    }
}
