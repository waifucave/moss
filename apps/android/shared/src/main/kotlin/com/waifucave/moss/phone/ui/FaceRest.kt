package com.waifucave.moss.phone.ui

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.PowerManager
import android.view.View
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.unit.dp

/** The pages that lie over others in windows of their own (a sheet, a page over the whole screen), and how much of the screen each takes. */
internal object FaceCover {
    private class Page(val order: Int, val place: Rect)
    private val pages = mutableStateMapOf<View, Page>()
    private var last = 0

    /** `page`: a view of the page's own window. (By the view itself: a window that goes takes its root from it before it says so.) */
    fun lies(page: View, place: Rect) { pages[page] = Page(pages[page]?.order ?: ++last, place) }
    fun gone(page: View) { pages.remove(page) }

    /** Whether a page that came later than the face's own window (any view of it) lies over all of it. */
    fun covers(window: View, face: Rect): Boolean {
        val here = window.rootView
        val own = pages.entries.filter { it.key.rootView === here }.maxOfOrNull { it.value.order } ?: 0
        return !face.isEmpty && pages.any { (over, page) -> over.rootView !== here && page.order > own && covers(face, page.place) }
    }
    fun covers(face: Rect, page: Rect): Boolean =
        page.left <= face.left && page.top <= face.top && page.right >= face.right && page.bottom >= face.bottom
}

/** Where it stands on the screen, whichever window it is in. */
internal fun LayoutCoordinates.onScreen(view: View): Rect {
    if (!isAttached) return Rect.Zero
    val at = IntArray(2)
    view.rootView.getLocationOnScreen(at)
    return boundsInWindow().translate(at[0].toFloat(), at[1].toFloat())
}

/** For what a window of its own over the whole screen shows: the bots' faces it lies over hold still, and go on where they were when they are seen again. */
internal fun Modifier.coversFaces(): Modifier = composed {
    val view = LocalView.current
    DisposableEffect(view) { onDispose { FaceCover.gone(view) } }
    Modifier.onGloballyPositioned { FaceCover.lies(view, it.onScreen(view)) }
}

/** The first line of a sheet's content: from the sheet's own top (its handle stands above this line) it lies over what is below it. */
@Composable
internal fun SheetOverFaces() {
    val view = LocalView.current
    val handle = with(LocalDensity.current) { 48.dp.toPx() }
    DisposableEffect(view) { onDispose { FaceCover.gone(view) } }
    Spacer(Modifier.fillMaxWidth().onGloballyPositioned {
        if (it.isAttached) {
            val at = IntArray(2)
            view.rootView.getLocationOnScreen(at)
            val line = it.positionInWindow()
            FaceCover.lies(view, Rect(line.x + at[0], line.y + at[1] - handle, line.x + at[0] + it.size.width, Float.MAX_VALUE))
        }
    })
}

/** Whether the phone saves its battery. */
@Composable
internal fun savesBattery(): Boolean {
    val context = LocalContext.current
    val power = remember(context) { context.getSystemService(Context.POWER_SERVICE) as? PowerManager } ?: return false
    var saves by remember(power) { mutableStateOf(power.isPowerSaveMode) }
    DisposableEffect(power) {
        val changed = object : BroadcastReceiver() { override fun onReceive(c: Context?, i: Intent?) { saves = power.isPowerSaveMode } }
        context.registerReceiver(changed, IntentFilter(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED))
        onDispose { context.unregisterReceiver(changed) }
    }
    return saves
}

/** How long a face sleeps until just before its next picture is due, in milliseconds. It asked for every frame of the display before, 60 to 120 a second, and
 *  let most of them go by. */
internal fun faceSleepMillis(untilDue: Long): Long = maxOf(0L, (untilDue - 6_000_000L) / 1_000_000L)
