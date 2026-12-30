package com.waifucave.moss.phone.ui

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.BoxPicture
import com.waifucave.moss.phone.vm.TabWatchModel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** Cuts the part out of the page's picture, as the message carries it and as its chip shows it. */
internal suspend fun cutOut(page: PageReading, at: PageArea): BoxPicture = withContext(Dispatchers.Default) {
    val whole = requireNotNull(BitmapFactory.decodeByteArray(page.picture, 0, page.picture.size))
    val scale = whole.width / page.width
    val x = (at.x * scale).roundToInt().coerceIn(0, whole.width - 1); val y = (at.y * scale).roundToInt().coerceIn(0, whole.height - 1)
    val cut = Bitmap.createBitmap(whole, x, y, (at.width * scale).roundToInt().coerceIn(1, whole.width - x), (at.height * scale).roundToInt().coerceIn(1, whole.height - y))
    val shrink = min(1.0, PagePoints.PICTURE_MAX.toDouble() / max(cut.width, cut.height))
    val sized = if (shrink < 1) Bitmap.createScaledBitmap(cut, max(1, (cut.width * shrink).roundToInt()), max(1, (cut.height * shrink).roundToInt()), true) else cut
    BoxPicture.of(sized, ByteArrayOutputStream().also { check(sized.compress(Bitmap.CompressFormat.PNG, 100, it)) }.toByteArray())
}

/** The picture of the page the person points in: a tap chooses the part under it, a drag marks an area. The page itself gets no press. */
@Composable
internal fun PagePointer(model: TabWatchModel, page: PageReading) {
    val c = MossTheme.colors
    val image = remember(page) { BitmapFactory.decodeByteArray(page.picture, 0, page.picture.size)?.asImageBitmap() }
    var marking by remember(page) { mutableStateOf<PageArea?>(null) }
    val says = phoneText("Choose a part of the page, or drag over an area. It goes into your message.")
    BoxWithConstraints(Modifier.fillMaxSize().testTag("page-pointer").semantics {
        contentDescription = says
        customActions = page.parts.take(60).mapIndexed { i, part -> CustomAccessibilityAction(PagePoints.nameOf(part)) { model.choose(PageChoice.Part(i)); true } }
    }.pointerInput(page) {
        fun x(v: Float) = v / size.width.toDouble() * page.width
        fun y(v: Float) = v / size.height.toDouble() * page.height
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false).also { it.consume() }
            var drags = false
            var last = down.position
            while (true) {
                val event = awaitPointerEvent()
                val now = event.changes.firstOrNull { it.id == down.id } ?: break
                last = now.position
                now.consume()
                if (!drags && (last - down.position).getDistance() > viewConfiguration.touchSlop) drags = true
                val area = if (drags) PagePoints.areaOf(x(down.position.x), y(down.position.y), x(last.x), y(last.y), page) else null
                marking = area
                if (now.pressed) continue
                marking = null
                if (area == null) PagePoints.partAt(page.parts, x(last.x), y(last.y))?.let { model.choose(PageChoice.Part(it)) }
                else if (area.width >= PagePoints.LEAST && area.height >= PagePoints.LEAST) model.choose(PageChoice.Marked(area))
                break
            }
            marking = null
        }
    }) {
        if (image != null) Image(image, null, Modifier.fillMaxSize(), contentScale = ContentScale.FillBounds)
        val at = marking ?: when (val chosen = model.chosen) { is PageChoice.Part -> page.parts.getOrNull(chosen.index)?.at; is PageChoice.Marked -> chosen.at; null -> null }
        if (at != null) {
            val w = maxWidth; val h = maxHeight
            // A line of the text's colour with one of the ground's within: it stands out on any page.
            Box(Modifier.offset(w * (at.x / page.width).toFloat(), h * (at.y / page.height).toFloat()).size(w * (at.width / page.width).toFloat(), h * (at.height / page.height).toFloat())
                .border(2.dp, c.text, RoundedCornerShape(4.dp)).border(4.dp, c.background, RoundedCornerShape(4.dp)).testTag("page-chosen"))
        }
    }
}

/** Under the picture the person points in: what they chose and where it goes. */
@Composable
internal fun PointControls(model: TabWatchModel, page: PageReading, added: () -> Unit) {
    val c = MossTheme.colors
    val chosen = model.chosen
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        FadingText(when (chosen) {
            null -> phoneText("Choose a part of the page, or drag over an area. It goes into your message.")
            is PageChoice.Part -> PagePoints.nameOf(page.parts.getOrNull(chosen.index))
            is PageChoice.Marked -> PagePoints.nameOf(null)
        }, style = MossType.footnote, color = if (chosen == null) c.secondary else c.text, textAlign = TextAlign.Center, maxLines = 4, modifier = Modifier.testTag("page-chosen-name").semantics { liveRegion = LiveRegionMode.Polite })
        model.pointNote?.let { Text(phoneText(it), style = MossType.footnote, color = c.secondary, textAlign = TextAlign.Center, modifier = Modifier.testTag("point-note")) }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(10.dp, Alignment.CenterHorizontally)) {
            OutlinedButton({ model.stopPointing() }, Modifier.heightIn(min = 48.dp).testTag("point-stop")) { Text(phoneText("Cancel"), color = c.text) }
            Button({ model.addPointed(added) }, Modifier.heightIn(min = 48.dp).testTag("point-add"), enabled = chosen != null && !model.pointBusy,
                colors = ButtonDefaults.buttonColors(containerColor = c.inverse, contentColor = c.onInverse)) { Text(phoneText("Add to message")) }
        }
    }
}

/** The page as wide as the environment has it, or as a phone's or a tablet's, at a size of the person's choosing. */
@Composable
internal fun PageSizeSheet(model: TabWatchModel, close: () -> Unit) {
    val now = model.device
    fun show(d: PageDevice?) { model.show(d) }
    BottomSheet(phoneText("Device"), "page-size", close) {
        model.deviceNote?.let { CodeNote(phoneText(it)) }
        SheetGroup {
            SheetRow(phoneText("Fit"), null, now == null, "page-fit", MossIcon.Monitor.vector) { show(null) }
            PageDevice.Kind.entries.forEach { k ->
                SheetRow(phoneText(k.title), phoneText("{0} × {1}", k.width, k.height), now?.kind == k, "page-" + k.name, (if (k == PageDevice.Kind.phone) MossIcon.Phone else MossIcon.Tablet).vector) { show(PageDevice.of(k)) }
            }
        }
        if (now != null) {
            var width by remember(now) { mutableStateOf(now.width.toString()) }
            var height by remember(now) { mutableStateOf(now.height.toString()) }
            SheetSection(phoneText("Size")) {
                SheetRow(phoneText("Rotate"), phoneText("{0} × {1}", now.width, now.height), false, "page-rotate", MossIcon.RotateDevice.vector) { show(now.turned) }
                Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
                    @Composable fun side(value: String, title: String, tag: String, change: (String) -> Unit) = OutlinedTextField(value, { t -> change(t.filter { it in '0'..'9' }.take(4)) }, label = { Text(title) }, singleLine = true,
                        isError = value.toIntOrNull().let { it == null || it !in PageDevice.SIDE }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), modifier = Modifier.weight(1f).testTag(tag))
                    side(width, phoneText("Width"), "page-width") { width = it }
                    side(height, phoneText("Height"), "page-height") { height = it }
                    val own = width.toIntOrNull()?.takeIf { it in PageDevice.SIDE }?.let { w -> height.toIntOrNull()?.takeIf { it in PageDevice.SIDE }?.let { h -> now.copy(width = w, height = h) } }
                    TextButton({ own?.let(::show) }, enabled = own != null && own != now, modifier = Modifier.testTag("page-apply")) { Text(phoneText("Apply")) }
                }
                if (listOf(width, height).any { t -> t.toIntOrNull().let { it == null || it !in PageDevice.SIDE } }) CodeNote(phoneText("Each side is between {0} and {1}.", PageDevice.SIDE.first, PageDevice.SIDE.last))
            }
        }
    }
}
