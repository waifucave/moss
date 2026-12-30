package com.waifucave.moss.phone.ui

import android.content.pm.ApplicationInfo
import android.util.Log
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import com.waifucave.moss.phone.vm.BotFigureModel
import kotlinx.coroutines.delay

/** Whether a phone's frames keep up while the chat is scrolled and its bot's character moves over it. The frames alone say it, never the phone's name: once more than
 *  a quarter of a stretch of them came late it is [slow], and stays so while the chat is open. A phone that keeps up is looked at again and again. */
internal class ScrollFrames {
    var slow = false; private set
    private var last = 0L; private var seen = 0; private var late = 0

    /** A scroll begins: what was before it is no frame of it. */
    fun begins() { last = 0L }
    /** A frame at [at], where the display has one [every] so many nanoseconds. */
    fun frame(at: Long, every: Long): Boolean {
        if (last != 0L) { seen++; if (at - last > every * 3 / 2) late++ }
        last = at
        if (seen >= STRETCH) { if (late * 4 > seen) slow = true; seen = 0; late = 0 }
        return slow
    }
    companion object {
        /** How many frames are judged together: a fifth of a second where all of them come. */
        const val STRETCH = 12
        /** A display with more pictures than sixty a second isn't slow for one it leaves out. */
        const val LEAST_NANOS = 1_000_000_000L / 60
        /** Between a finger's lifting and the list's running on by itself there may be a moment without either. */
        const val COMES_TO_REST_MS = 150L
    }
}

/** Where the frames don't keep up, the character holds her pose while the chat is scrolled, and goes on once it has come to rest. */
@Composable
internal fun HoldsWhileScrolled(figure: BotFigureModel, list: LazyListState) {
    val scrolls by remember(list) { derivedStateOf { list.isScrollInProgress } }
    val frames = remember(figure) { ScrollFrames() }
    val stands = figure.state == BotFigureModel.State.Stands
    val display = LocalView.current.display?.refreshRate?.takeIf { it > 1f } ?: 60f
    val context = LocalContext.current
    LaunchedEffect(figure, scrolls, stands) {
        if (!scrolls || !stands) { delay(ScrollFrames.COMES_TO_REST_MS); figure.holds(false); return@LaunchedEffect }
        // (What it is measured against: a build for tests can be told to let her move on.)
        if (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0 && System.getProperty("moss.character.scrolled") == "moves") return@LaunchedEffect
        if (!frames.slow) {
            val every = maxOf(ScrollFrames.LEAST_NANOS, (1_000_000_000L / display).toLong())
            frames.begins()
            while (!frames.frame(withFrameNanos { it }, every)) { /* The next one. */ }
            Log.i("MossCharacter", "the frames don't keep up: she holds her pose while the chat is scrolled")
        }
        figure.holds(true)
    }
}
