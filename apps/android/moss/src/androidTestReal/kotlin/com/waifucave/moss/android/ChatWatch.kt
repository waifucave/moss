package com.waifucave.moss.android

import android.app.Activity
import android.os.Handler
import android.os.HandlerThread
import android.os.Process
import android.os.SystemClock
import android.view.Choreographer
import android.view.FrameMetrics
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.Window
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry
import androidx.test.runner.lifecycle.Stage
import java.io.File
import java.util.concurrent.ConcurrentLinkedQueue

/**
 * What happens in the app and in the phone while the chat is swiped: the touches as the window gets them, each frame's own account of its time, and the phone's
 * clockwork, seen from a thread that has nothing else to do. Where that thread too has to wait, the phone itself stood still, and no app on it could have gone on.
 * Times are milliseconds on the clock the frames and the touches have.
 */
class ChatWatch(private val activity: Activity) {
    /** A touch as the window got it: which, when it was made, when it came, and how many places it brought. */
    data class Touch(val action: Int, val made: Long, val came: Long, val places: Int, val y: Float)
    /** A frame: when it was due, and what each part of it took. */
    data class Frame(val due: Double, val parts: Map<String, Double>) { val whole get() = parts.getValue("whole") }
    /** One beat of the display on the idle thread: when it came there, and what the app's main thread had by then of the processor, and waited for it. */
    data class Beat(val at: Double, val ran: Double, val waited: Double)

    val touches = ConcurrentLinkedQueue<Touch>()
    val frames = ConcurrentLinkedQueue<Frame>()
    val beats = ConcurrentLinkedQueue<Beat>()
    private val beside = HandlerThread("chat-watch", Process.THREAD_PRIORITY_URGENT_DISPLAY).also { it.start() }
    private val hand = Handler(beside.looper)
    @Volatile private var on = true

    private val listener = Window.OnFrameMetricsAvailableListener { _, m, _ ->
        fun ms(of: Int) = m.getMetric(of) / 1e6
        frames += Frame(ms(FrameMetrics.INTENDED_VSYNC_TIMESTAMP), linkedMapOf(
            "late" to ms(FrameMetrics.UNKNOWN_DELAY_DURATION), "touch" to ms(FrameMetrics.INPUT_HANDLING_DURATION), "compose" to ms(FrameMetrics.ANIMATION_DURATION),
            "layout" to ms(FrameMetrics.LAYOUT_MEASURE_DURATION), "draw" to ms(FrameMetrics.DRAW_DURATION), "sync" to ms(FrameMetrics.SYNC_DURATION),
            "issue" to ms(FrameMetrics.COMMAND_ISSUE_DURATION), "swap" to ms(FrameMetrics.SWAP_BUFFERS_DURATION), "whole" to ms(FrameMetrics.TOTAL_DURATION)))
    }
    private val before: Window.Callback = activity.window.callback
    private fun sched(): Pair<Double, Double> = try { File("/proc/self/task/${Process.myPid()}/schedstat").readText().trim().split(" ").let { it[0].toLong() / 1e6 to it[1].toLong() / 1e6 } } catch (_: java.io.IOException) { 0.0 to 0.0 }

    init {
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            activity.window.addOnFrameMetricsAvailableListener(listener, hand)
            activity.window.callback = object : Window.Callback by before {
                override fun dispatchTouchEvent(event: MotionEvent): Boolean {
                    touches += Touch(event.actionMasked, event.eventTime, SystemClock.uptimeMillis(), event.historySize + 1, event.y)
                    return before.dispatchTouchEvent(event)
                }
                override fun dispatchKeyEvent(event: KeyEvent) = before.dispatchKeyEvent(event)
            }
        }
        hand.post {
            val clock = Choreographer.getInstance()
            clock.postFrameCallback(object : Choreographer.FrameCallback {
                override fun doFrame(due: Long) {
                    if (!on) return
                    val (ran, waited) = sched()
                    beats += Beat(System.nanoTime() / 1e6, ran, waited)
                    clock.postFrameCallback(this)
                }
            })
        }
    }

    fun clear() { touches.clear(); frames.clear(); beats.clear() }

    /** In words, what lay between [from] and [to]. */
    fun between(from: Double, to: Double): String {
        val b = beats.toList().filter { it.at in from..to }
        val gap = b.zipWithNext().maxOfOrNull { (x, y) -> y.at - x.at } ?: 0.0
        val ran = if (b.size < 2) 0.0 else b.last().ran - b.first().ran; val waited = if (b.size < 2) 0.0 else b.last().waited - b.first().waited
        val f = frames.toList().filter { it.due in from - 20..to }
        fun n(x: Double) = "%.0f".format(x)
        return "beats ${b.size}, the longest without ${n(gap)}; main ran ${n(ran)}, waited ${n(waited)}; frames ${f.size}" +
            f.sortedByDescending { it.whole }.take(3).joinToString("") { x -> " [at ${n(x.due - from)}: ${x.parts.entries.joinToString(" ") { "${it.key} ${n(it.value)}" }}]" }
    }

    fun end() {
        on = false
        InstrumentationRegistry.getInstrumentation().runOnMainSync { activity.window.callback = before; try { activity.window.removeOnFrameMetricsAvailableListener(listener) } catch (_: IllegalArgumentException) {} }
        beside.quitSafely()
    }

    companion object {
        /** On the activity that is in front now. (Asked on the main thread as it is: a moving character never lets it fall idle.) */
        fun front(): ChatWatch {
            var found: Activity? = null
            InstrumentationRegistry.getInstrumentation().runOnMainSync { found = ActivityLifecycleMonitorRegistry.getInstance().getActivitiesInStage(Stage.RESUMED).firstOrNull() }
            return ChatWatch(requireNotNull(found) { "no activity is in front" })
        }
    }
}
