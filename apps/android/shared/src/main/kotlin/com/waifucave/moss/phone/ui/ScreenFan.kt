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
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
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
internal data class ScreenFanPull(val middle: Float? = null, val out: Float = 0f, val aim: ScreenFanAct? = null, val stays: Boolean = false) {
    fun move(start: Offset, at: Offset, height: Float, actions: List<ScreenFanAct>): ScreenFanPull {
        val half = min(height / 2, if (height >= 390) 195f else 165f)
        val center = middle ?: start.y.coerceIn(half, height - half)
        val amount = if (out == 1f) 1f else ((at.x - start.x) / 70).coerceIn(0f, 1f)
        val y = at.y - center
        val direction = atan2(y, at.x)
        val index = if (amount == 1f && hypot(at.x, y) > 56)
            actions.indices.minByOrNull { abs(angle(it, actions.size) - direction) } else null
        return ScreenFanPull(center, amount, index?.let { actions[it] })
    }

    fun released() = if (aim == null && out > 0.35f) copy(out = 1f, stays = true) else ScreenFanPull()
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
internal fun ScreenFan(actions: List<ScreenFanAct>, typing: Boolean, state: MutableState<ScreenFanPull>, choose: (ScreenFanAct) -> Unit) {
    var pull by state
    val current by rememberUpdatedState(choose)
    val haptic = LocalHapticFeedback.current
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
                    .clickable(role = Role.Button, onClick = ::close)
                    .semantics { contentDescription = phoneText("Close"); traversalIndex = 10f }.testTag("screen-fan-close"))
            }
            BoxWithConstraints(Modifier.fillMaxSize().padding(start = inset).windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Vertical + WindowInsetsSides.Right))) {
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
                        actions.forEachIndexed { n, action ->
                            val on = pull.aim == action
                            val far = 132 * pull.out + 8
                            val a = angle(n, actions.size)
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
                                val end = when (n) { 0 -> -1; actions.lastIndex -> 1; else -> 0 }
                                val outside = end != 0 && height >= 390
                                val nameX = if (outside) 10f else if (end == 0) x + 32 else 128f
                                val nameY = y + end * (if (outside) 43 else 6)
                                Box(Modifier.offset(nameX.dp, (nameY - 20).dp).widthIn(max = (maxWidth - nameX.dp - 4.dp).coerceAtLeast(1.dp))
                                    .height(40.dp).clearAndSetSemantics {}.clickable { select(action) }, contentAlignment = Alignment.CenterStart) {
                                    Text(action.title(typing), Modifier.background(Color.Black.copy(alpha = 0.75f), CircleShape).padding(horizontal = 9.dp, vertical = 4.dp),
                                        color = Color.White, style = MossType.footnote, maxLines = 1)
                                }
                            }
                        }
                    }
                }
                if (!pull.stays) {
                    if (middle == null) Box(Modifier.offset(4.dp, (height * (if (maxHeight > maxWidth) 0.66f else 0.5f) - 22).dp)
                        .size(4.dp, 44.dp).shadow(3.dp, CircleShape).background(Color.White.copy(alpha = 0.65f), CircleShape))
                    Box(Modifier.width(26.dp).fillMaxHeight().testTag("screen-fan-edge")
                        .semantics { role = Role.Button; contentDescription = phoneText("Screen controls"); onClick { open(); true } }
                        .pointerInput(actions, height) {
                            awaitEachGesture {
                                val down = awaitFirstDown()
                                down.consume()
                                val start = down.position / metrics.density
                                var moved = false
                                try {
                                    while (true) {
                                        val event = awaitPointerEvent()
                                        val finger = event.changes.singleOrNull { it.id == down.id } ?: break
                                        if (event.changes.size > 1 || finger.isConsumed) break
                                        finger.consume()
                                        val at = finger.position / metrics.density
                                        if ((at - start).getDistance() > 4) moved = true
                                        if (moved) {
                                            val next = pull.move(start, at, height, actions)
                                            if (next.aim != null && pull.aim != next.aim) haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                            pull = next
                                        }
                                        if (!finger.pressed) {
                                            val choice = pull.aim
                                            if (!moved) open() else if (choice != null) select(choice) else pull = pull.released()
                                            break
                                        }
                                    }
                                } finally {
                                    if (!pull.stays) close()
                                }
                            }
                        })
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
