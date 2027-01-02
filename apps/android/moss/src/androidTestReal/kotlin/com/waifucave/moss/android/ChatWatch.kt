package com.waifucave.moss.android

import android.app.Activity
import android.os.Handler
import android.os.HandlerThread
import android.os.Process
import android.os.SystemClock
import android.view.Choreographer
import android.view.FrameMetrics
import android.view.MotionEvent
import android.view.Window
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry
import androidx.test.runner.lifecycle.Stage
import java.util.concurrent.ConcurrentLinkedQueue

/**
 * Where the time goes while the chat is swiped: when the window got the finger's touches, what each frame says of its own time, and the beat of the display as a
 * thread hears it that has nothing else to do and goes before the app's own. Where that one hears nothing the phone itself stood still, and no app on it could have gone
 * on. All in ms, on the clock the frames and the touches have.
 */
class ChatWatch(private val activity: Activity) {
    /** A swipe: the steps the list went under the finger and after the finger had left, and the longest time in it without a beat of the display. Of its lifting: how
     *  late the window got it, and how long the list was then left alone. */
    data class Swipe(val under: Int, val after: Int, val still: Long, val late: Long, val alone: Long)

    /** What the window got, when, and how long after the finger had done it. */
    private val touches = ConcurrentLinkedQueue<Triple<Int, Double, Long>>()
    /** What a frame took of the app's own thread (the touch, Compose, layout, and saying what is to be drawn), and all of it until it was shown. */
    private val frames = ConcurrentLinkedQueue<Pair<Double, Double>>()
    private val beats = ConcurrentLinkedQueue<Double>()
    private val beside = HandlerThread("chat-watch", Process.THREAD_PRIORITY_URGENT_DISPLAY).also { it.start() }
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val before: Window.Callback = activity.window.callback
    @Volatile private var on = true

    private val hears = Window.OnFrameMetricsAvailableListener { _, m, _ ->
        val own = intArrayOf(FrameMetrics.INPUT_HANDLING_DURATION, FrameMetrics.ANIMATION_DURATION, FrameMetrics.LAYOUT_MEASURE_DURATION, FrameMetrics.DRAW_DURATION)
        frames += own.sumOf { m.getMetric(it) } / 1e6 to m.getMetric(FrameMetrics.TOTAL_DURATION) / 1e6
    }

    init {
        val hand = Handler(beside.looper)
        instrumentation.runOnMainSync {
            activity.window.addOnFrameMetricsAvailableListener(hears, hand)
            activity.window.callback = object : Window.Callback by before {
                override fun dispatchTouchEvent(event: MotionEvent): Boolean {
                    if (event.actionMasked != MotionEvent.ACTION_MOVE) SystemClock.uptimeMillis().let { touches += Triple(event.actionMasked, it.toDouble(), it - event.eventTime) }
                    return before.dispatchTouchEvent(event)
                }
            }
        }
        hand.post {
            val clock = Choreographer.getInstance()
            clock.postFrameCallback(object : Choreographer.FrameCallback {
                override fun doFrame(due: Long) { if (on) { beats += System.nanoTime() / 1e6; clock.postFrameCallback(this) } }
            })
        }
    }

    /** The swipes there were, with the [steps] of the list (from when until when). */
    fun swipes(steps: List<Pair<Double, Double>>): List<Swipe> {
        val all = touches.toList(); val downs = all.filter { it.first == MotionEvent.ACTION_DOWN }.map { it.second }; val heard = beats.toList()
        return downs.mapIndexedNotNull { i, down ->
            val next = downs.getOrNull(i + 1) ?: Double.MAX_VALUE
            val lifted = all.firstOrNull { it.first == MotionEvent.ACTION_UP && it.second >= down && it.second < next } ?: return@mapIndexedNotNull null
            val up = lifted.second
            val its = steps.filter { (_, to) -> to >= down && to < next }
            // (The frame that is under way as the finger leaves shows its last place still.)
            val (under, after) = its.partition { (_, to) -> to <= up + 17 }
            val end = maxOf(up, its.lastOrNull()?.second ?: up)
            val within = listOf(down) + heard.filter { it > down && it < end } + end
            Swipe(under.size, after.size, within.zipWithNext { a, b -> b - a }.max().toLong(), lifted.third, if (next == Double.MAX_VALUE) Long.MAX_VALUE else (next - up).toLong())
        }
    }

    /** The middle frame: what it took of the app's own thread, and all of it. */
    fun frame(): Pair<Int, Int> {
        fun middle(of: List<Double>): Int = if (of.isEmpty()) 0 else of.sorted()[of.size / 2].toInt()
        val all = frames.toList()
        return middle(all.map { it.first }) to middle(all.map { it.second })
    }

    fun end() {
        on = false
        instrumentation.runOnMainSync { activity.window.callback = before; try { activity.window.removeOnFrameMetricsAvailableListener(hears) } catch (_: IllegalArgumentException) { /* The window is gone. */ } }
        beside.quitSafely()
    }

    companion object {
        /** On the activity in front. (Asked on the main thread as it is: a character that moves never lets it fall idle.) */
        fun front(): ChatWatch {
            var found: Activity? = null
            InstrumentationRegistry.getInstrumentation().runOnMainSync { found = ActivityLifecycleMonitorRegistry.getInstance().getActivitiesInStage(Stage.RESUMED).firstOrNull() }
            return ChatWatch(requireNotNull(found) { "no activity is in front" })
        }
    }
}
