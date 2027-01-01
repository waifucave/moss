package com.waifucave.moss.phone.ui

import android.content.Context
import android.graphics.Bitmap
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerType
import androidx.compose.ui.input.pointer.isPrimaryPressed
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.vm.ScreenFanAct
import com.waifucave.moss.phone.vm.ScreenWatchModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import kotlin.math.*

private fun angle(index: Int, count: Int) =
    if (count < 2) 0f else Math.toRadians(-76.0 + 152.0 * index / (count - 1)).toFloat()

/** In dp from the inside of the system's gesture inset. Once the pull reaches 70 the radius stays fixed. */
internal data class ScreenFanPull(val middle: Float? = null, val out: Float = 0f, val aim: ScreenFanAct? = null, val stays: Boolean = false,
                                  val dragging: List<ScreenFanAct>? = null) {
    fun move(start: Offset, at: Offset, height: Float, actions: List<ScreenFanAct>): ScreenFanPull {
        val half = min(height / 2, if (height >= 390) 195f else 165f)
        val center = middle ?: start.y.coerceIn(half, height - half)
        val amount = if (out == 1f) 1f else ((at.x - start.x) / 70).coerceIn(0f, 1f)
        val y = at.y - center
        val direction = atan2(y, at.x)
        // Keep the same choices under the finger for this pull. On release the page checks the choice is still offered.
        val choices = dragging ?: actions
        val index = if (amount == 1f && hypot(at.x, y) > 56)
            choices.indices.minByOrNull { abs(angle(it, choices.size) - direction) } else null
        return ScreenFanPull(center, amount, index?.let { choices[it] }, dragging = choices)
    }

    fun released() = if (aim == null && out > 0.35f) copy(out = 1f, stays = true, dragging = null) else ScreenFanPull()
}

/** Where the menu, all that takes the computer's touches and the computer's picture are on the page. They say so as they are laid out. */
internal class ScreenEdge {
    var page: LayoutCoordinates? = null
    var fan: LayoutCoordinates? = null
    var room: LayoutCoordinates? = null
    var picture: LayoutCoordinates? = null

    /** What is seen of [part], in the page's pixels. */
    fun place(part: LayoutCoordinates?): Rect? {
        val on = page
        return if (on != null && on.isAttached && part != null && part.isAttached) on.localBoundingBoxOf(part) else null
    }

    companion object {
        const val STRIP = 26f
        /** How far the handle takes a tap where the picture isn't under it. */
        const val REACH = 48f

        fun handle(height: Float, width: Float) = height * (if (height > width) 0.66f else 0.5f)

        /** A tap at [p], in the fan's dp, is on the handle: over the picture only where it is drawn. */
        fun opens(p: Offset, height: Float, width: Float, overPicture: Boolean): Boolean {
            val off = abs(p.y - handle(height, width))
            return p.x in 0f..16f && off <= 26 || p.x <= REACH && off <= REACH && !overPicture
        }
    }
}

/**
 * The page's left edge. It sees each touch before the picture does and takes only what is the menu's: a pull to the right that begins at the edge, and a tap
 * on the handle. Until it knows, and for all the rest (a tap, a hold, two fingers, a drag up or down), the touch goes on to what lies there as if there
 * were no menu.
 */
@Composable
internal fun Modifier.screenEdge(edge: ScreenEdge, actions: List<ScreenFanAct>, menu: MutableState<ScreenFanPull>, choose: (ScreenFanAct) -> Unit): Modifier {
    val acts by rememberUpdatedState(actions)
    val state = menu
    val current by rememberUpdatedState(choose)
    val haptic = LocalHapticFeedback.current
    return onGloballyPositioned { edge.page = it }.pointerInput(edge, menu) {
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
            val fan = edge.place(edge.fan)
            if (fan == null || acts.isEmpty() || state.value.middle != null) return@awaitEachGesture
            val height = fan.height / density
            val start = (down.position - fan.topLeft) / density
            val overPicture = edge.place(edge.picture)?.contains(down.position) == true
            val inRoom = edge.place(edge.room)?.contains(down.position) == true
            val handle = ScreenEdge.opens(start, height, fan.width / density, overPicture)
            val mouse = down.type == PointerType.Mouse
            // A mouse has the handle to click. The rest of the edge is no place of its own for it.
            if (!handle && (mouse || start.x !in 0f..ScreenEdge.STRIP) || mouse && !currentEvent.buttons.isPrimaryPressed) return@awaitEachGesture
            if (mouse) down.consume()
            var pulling = false
            try {
                while (true) {
                    val event = awaitPointerEvent(PointerEventPass.Initial)
                    // (Taken already: the system took the touch away.)
                    val finger = event.changes.firstOrNull { it.id == down.id && !it.isConsumed } ?: break
                    if (mouse) event.changes.forEach { it.consume() }
                    if (!pulling) {
                        // Two fingers, and one held still on the picture, are the computer's.
                        if (event.changes.size > 1 || !mouse && inRoom && finger.uptimeMillis - down.uptimeMillis >= viewConfiguration.longPressTimeoutMillis) break
                        if (!finger.pressed) {
                            if (handle) {
                                finger.consume()
                                state.value = ScreenFanPull(height / 2, 1f, stays = true)
                            }
                            break
                        }
                        val by = finger.position - down.position
                        // Beside the picture nothing else wants the handle's drag, whichever way it goes.
                        val free = handle && (mouse || !overPicture)
                        if (by.getDistance() <= (if (free) 4.dp.toPx() else viewConfiguration.touchSlop)) continue
                        if (!free && by.x <= abs(by.y)) break
                        pulling = true
                    }
                    event.changes.forEach { it.consume() }
                    val next = state.value.move(start, (finger.position - fan.topLeft) / density, height, acts)
                    if (next.aim != null && state.value.aim != next.aim) haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                    state.value = next
                    if (!finger.pressed) {
                        state.value = next.released()
                        next.aim?.let { current(it) }
                        break
                    }
                }
            } finally {
                if (pulling && !state.value.stays) state.value = ScreenFanPull()
            }
        }
    }
}

private fun ScreenFanAct.icon(typing: Boolean) = when (this) {
    ScreenFanAct.search -> MossIcon.Search
    ScreenFanAct.windows -> MossIcon.Layers
    ScreenFanAct.copy -> MossIcon.Copy
    ScreenFanAct.keyboard -> if (typing) MossIcon.HideKeyboard else MossIcon.Keyboard
    ScreenFanAct.paste -> MossIcon.Paste
    ScreenFanAct.undo -> MossIcon.Undo
    ScreenFanAct.screenshot -> MossIcon.Screenshot
}

private fun ScreenFanAct.title(typing: Boolean) = when (this) {
    ScreenFanAct.search -> phoneText("Search")
    ScreenFanAct.windows -> phoneText("All windows")
    ScreenFanAct.copy -> phoneText("Copy")
    ScreenFanAct.keyboard -> if (typing) phoneText("Hide keyboard") else phoneText("Keyboard")
    ScreenFanAct.paste -> phoneText("Paste")
    ScreenFanAct.undo -> phoneText("Undo")
    ScreenFanAct.screenshot -> phoneText("Screenshot")
}

@Composable
internal fun ScreenFan(actions: List<ScreenFanAct>, typing: Boolean, state: MutableState<ScreenFanPull>, edge: ScreenEdge, choose: (ScreenFanAct) -> Unit) {
    var pull by state
    val current by rememberUpdatedState(choose)
    val still = LocalStill.current || animationsOff()
    val metrics = LocalDensity.current
    fun close() { pull = ScreenFanPull() }
    fun select(action: ScreenFanAct) { close(); current(action) }
    BackHandler(pull.middle != null) { close() }
    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
        // Never exclude Back. With button navigation the gesture inset is zero.
        val inset = with(metrics) { max(WindowInsets.systemGestures.getLeft(this, LayoutDirection.Ltr), WindowInsets.safeDrawing.getLeft(this, LayoutDirection.Ltr)).toDp() }
        Box(Modifier.fillMaxSize()) {
            pull.middle?.let { center ->
                // Keep the names legible over a busy desktop, across the system insets too.
                val shade = Color.Black.copy(alpha = 0.6f * pull.out)
                val origin = Offset((inset.value + 74) * metrics.density, WindowInsets.safeDrawing.getTop(metrics) + center * metrics.density)
                Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.45f * pull.out))
                    .background(Brush.radialGradient(0f to shade, 0.52f to shade, 1f to Color.Transparent, center = origin, radius = 310 * metrics.density))
                    .clickable(role = Role.Button) { if (pull.stays) close() }
                    .semantics { contentDescription = phoneText("Close"); traversalIndex = 10f }.testTag("screen-fan-close"))
            }
            BoxWithConstraints(Modifier.fillMaxSize().padding(start = inset).windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Vertical + WindowInsetsSides.Right)).onGloballyPositioned { edge.fan = it }) {
                val height = maxHeight.value
                fun open() { pull = ScreenFanPull(height / 2, 1f, stays = true) }
                val middle = pull.middle
                if (middle != null) {
                    if (pull.stays && (metrics.fontScale > 1.35f || height < 330 || maxWidth < 310.dp)) {
                        Column(Modifier.padding(end = 44.dp).widthIn(max = 390.dp).background(Color.Black.copy(alpha = 0.8f), RoundedCornerShape(22.dp))
                            .verticalScroll(rememberScrollState()).padding(16.dp)) {
                            for (action in actions) {
                                Row(Modifier.fillMaxWidth().heightIn(min = 50.dp).clickable(role = Role.Button) { select(action) }
                                    .testTag("screen-fan-${action.name}"), verticalAlignment = Alignment.CenterVertically) {
                                    Icon(action.icon(typing).vector, null, Modifier.size(22.dp), tint = Color.White)
                                    Text(action.title(typing), Modifier.padding(start = 12.dp), color = Color.White, style = MossType.body)
                                }
                            }
                        }
                    } else {
                        val choices = pull.dragging ?: actions
                        choices.forEachIndexed { n, action ->
                            val on = pull.aim == action
                            val far = 132 * pull.out + 8
                            val a = angle(n, choices.size)
                            val x = cos(a) * far
                            val y = middle + sin(a) * far
                            val scale by animateFloatAsState(if (on && !still) 1.16f else 1f, spring(), label = "selection")
                            Box(Modifier.offset((x - 25).dp, (y - 25).dp).size(50.dp).alpha(pull.out).scale(scale * (0.4f + 0.6f * pull.out))
                                .shadow(4.dp, CircleShape).clip(CircleShape)
                                .background(if (on) Color.White else Color.Black.copy(alpha = 0.58f))
                                .background(Brush.verticalGradient(listOf(Color.White.copy(alpha = 0.23f), Color.White.copy(alpha = 0.1f))))
                                .border(1.dp, Color.White.copy(alpha = 0.36f), CircleShape)
                                .clickable(role = Role.Button) { select(action) }
                                .semantics { contentDescription = action.title(typing); selected = on; traversalIndex = n.toFloat() }
                                .testTag("screen-fan-${action.name}"), contentAlignment = Alignment.Center) {
                                Icon(action.icon(typing).vector, null, Modifier.size(22.dp), tint = if (on) Color.Black else Color.White)
                            }
                            if (on || pull.stays) {
                                val end = when (n) { 0 -> -1; choices.lastIndex -> 1; else -> 0 }
                                val outside = end != 0 && height >= 390
                                val nameX = if (outside) 10f else if (end == 0) x + 32 else 128f
                                val nameY = y + end * (if (outside) 43 else 6)
                                Box(Modifier.offset(nameX.dp, (nameY - 20).dp).widthIn(max = (maxWidth - nameX.dp - 4.dp).coerceAtLeast(1.dp))
                                    .height(40.dp).clearAndSetSemantics {}.clickable { select(action) }, contentAlignment = Alignment.CenterStart) {
                                    FadingText(action.title(typing), modifier = Modifier.background(Color.Black.copy(alpha = 0.75f), CircleShape).padding(horizontal = 9.dp, vertical = 4.dp),
                                        color = Color.White, style = MossType.footnote, maxLines = 1)
                                }
                            }
                        }
                    }
                }
                if (!pull.stays) {
                    if (middle == null) Box(Modifier.offset(4.dp, (ScreenEdge.handle(height, maxWidth.value) - 22).dp)
                        .size(4.dp, 44.dp).shadow(3.dp, CircleShape).background(Color.White.copy(alpha = 0.65f), CircleShape))
                    // Read out, the whole edge is one button. It takes no touch of its own: Modifier.screenEdge tells the menu's from the computer's.
                    Box(Modifier.width(ScreenEdge.STRIP.dp).fillMaxHeight().testTag("screen-fan-edge")
                        .semantics { role = Role.Button; contentDescription = phoneText("Screen controls"); onClick { open(); true } })
                }
            }
        }
    }
}

/** Share just the received frame, without the pointer, overlays or other apps. */
internal suspend fun shareScreen(context: Context, model: ScreenWatchModel) {
    try {
        val frame = if (model.showsVideo) (model.video as? H264SurfaceDecoder)?.snapshot() else model.picture?.image?.asAndroidBitmap()
        requireNotNull(frame)
        val file = withContext(Dispatchers.IO) {
            val dir = File(context.cacheDir, "reply-files/screenshots").apply { mkdirs() }
            dir.listFiles()?.filter { it.lastModified() < System.currentTimeMillis() - 86_400_000 }?.forEach { it.delete() }
            File.createTempFile("Screenshot-", ".png", dir).also { target ->
                target.outputStream().use { check(frame.compress(Bitmap.CompressFormat.PNG, 100, it)) }
            }
        }
        shareFile(context, file)
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        Toast.makeText(context, phoneText("Couldn’t share this file."), Toast.LENGTH_SHORT).show()
    }
}
