package com.waifucave.moss.phone.changes

import android.accessibilityservice.AccessibilityService
import android.content.Intent
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.util.Log
import android.view.InputDevice
import android.view.MotionEvent
import android.view.Window
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.ComponentActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.view.WindowInsetsCompat
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.math.abs
import kotlin.random.Random
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The same rows in both apps, in a conversation: the keyboard is pulled down, closed and brought back by the finger, over and over,
 * at a person's uneven pace, and the app is still there afterwards; and however it was put away, a tap on the message box brings it
 * all the way up. (Real touches, and no Compose test rule: that one holds the frames.)
 */
@RunWith(AndroidJUnit4::class)
class KeyboardPullTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()

    private fun touch(down: Long, action: Int, x: Float, y: Float) {
        val event = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action, x, y, 0)
        event.source = InputDevice.SOURCE_TOUCHSCREEN
        instrumentation.uiAutomation.injectInputEvent(event, true)
        event.recycle()
    }

    private fun tap(x: Float, y: Float) {
        val down = SystemClock.uptimeMillis()
        touch(down, MotionEvent.ACTION_DOWN, x, y)
        SystemClock.sleep(20)
        touch(down, MotionEvent.ACTION_UP, x, y)
    }

    private fun pull(x: Float, from: Float, to: Float, millis: Int) {
        val down = SystemClock.uptimeMillis()
        touch(down, MotionEvent.ACTION_DOWN, x, from)
        val steps = (millis / 10).coerceAtLeast(2)
        for (step in 1..steps) {
            SystemClock.sleep(10)
            touch(down, MotionEvent.ACTION_MOVE, x, from + (to - from) * step / steps)
        }
        touch(down, MotionEvent.ACTION_UP, x, to)
    }

    private fun AccessibilityNodeInfo.field(): AccessibilityNodeInfo? =
        if (className == "android.widget.EditText") this else (0 until childCount).firstNotNullOfOrNull { getChild(it)?.field() }

    /** Where the box stands now. (Asked anew: Android keeps what it last read of the screen, and the box moves with the keyboard.) */
    private fun composer(): Rect? = instrumentation.uiAutomation.rootInActiveWindow?.field()?.takeIf { it.refresh() }?.let { Rect().also(it::getBoundsInScreen) }

    @Test fun pullingTheKeyboardAboutDoesNotEndTheApp() {
        assumeTrue("the keyboard follows a finger from Android 11", Build.VERSION.SDK_INT >= 30)
        // Only where it is asked for (scripts/keyboard-pulls.sh, which android-engine.yml runs): it moves the keyboard about for minutes, and an emulator
        // drawing in software can give up under that, which would take the other rows with it. The crash it found is held on
        // every build by `KeyboardWaitedForTest`.
        val asked = InstrumentationRegistry.getArguments().getString("keyboardPulls")
        assumeTrue("not asked for", asked != null)
        val repeats = asked!!.toInt()
        val context = instrumentation.targetContext
        val intent = Intent().setClassName(context, context.packageName + ".MainActivity")
            // (MOSS Code calls its conversations sessions.)
            .putExtra("screen", if (".code." in context.packageName) "session" else "conversation").putExtra("scenario", "quiet")
        ActivityScenario.launch<ComponentActivity>(intent).use { app ->
            lateinit var activity: ComponentActivity
            var width = 0f
            var height = 0f
            app.onActivity { activity = it; width = it.window.decorView.width.toFloat(); height = it.window.decorView.height.toFloat() }
            // Asked of the main thread as it is: `onActivity` waits for it to fall idle, which a bot's moving face never lets it.
            fun keyboardUp(): Boolean {
                var up = false
                instrumentation.runOnMainSync { up = ViewCompat.getRootWindowInsets(activity.window.decorView)?.isVisible(WindowInsetsCompat.Type.ime()) == true }
                return up
            }
            val random = Random(repeats)
            var withKeyboard = 0
            var box: Rect? = null
            val asked = SystemClock.uptimeMillis()
            while (box == null && SystemClock.uptimeMillis() - asked < 20_000) { SystemClock.sleep(200); box = composer() }
            checkNotNull(box) { "no message box" }
            repeat(repeats) { turn ->
                // Where the box stands now, as a person taps it. MOSS Code's stands higher while it has the focus, which a keyboard that was pulled away leaves it:
                // where it stood at first there are its buttons then.
                if (!keyboardUp()) { val at = composer() ?: box!!; box = at; tap(at.exactCenterX(), at.exactCenterY()) }
                SystemClock.sleep(random.nextLong(0, 450))
                if (keyboardUp()) withKeyboard++
                // Over the conversation: under its title and above where the box stands with the keyboard up, so no touch begins on a key.
                val top = height * .14f + random.nextFloat() * height * .08f
                val length = height * (.03f + random.nextFloat() * .24f)
                pull(width * (.3f + random.nextFloat() * .4f), top, top + length, random.nextInt(20, 220))
                SystemClock.sleep(random.nextLong(0, 90))
                when (random.nextInt(4)) {
                    0 -> tap(6f, top)
                    1 -> pull(width * .5f, top + length, top, random.nextInt(20, 160))
                    2 -> pull(width * .5f, top, top + length, random.nextInt(20, 120))
                }
                SystemClock.sleep(random.nextLong(0, 160))
                if (turn % 25 == 0) Log.i("KeyboardPull", "turn $turn of $repeats, keyboard was up in $withKeyboard")
            }
            Log.i("KeyboardPull", "done $repeats, keyboard was up in $withKeyboard")
            instrumentation.sendStatus(0, Bundle().apply { putString("stream", "KeyboardPull: up in $withKeyboard of $repeats\n") })
            // A run whose keyboard never came up proves nothing.
            assertTrue("the keyboard was up in only $withKeyboard of $repeats turns", withKeyboard > repeats / 4)
        }
    }

    /** The keyboard as the app's window has it, and the touches that came to that window. (A keyboard on its way out still takes those that fall on it.) */
    private class Keyboard(private val activity: ComponentActivity) {
        data class At(val up: Boolean, val height: Int)
        val touched = CopyOnWriteArrayList<Pair<MotionEvent, At>>()
        /** How high it stands while it moves: what the window says of it is where it is to end. */
        private var moving: Int? = null
        fun now() = ViewCompat.getRootWindowInsets(activity.window.decorView).let { At(it?.isVisible(WindowInsetsCompat.Type.ime()) == true, moving ?: it?.getInsets(WindowInsetsCompat.Type.ime())?.bottom ?: 0) }
        init {
            ViewCompat.setWindowInsetsAnimationCallback(activity.window.decorView, object : WindowInsetsAnimationCompat.Callback(DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
                override fun onProgress(insets: WindowInsetsCompat, running: MutableList<WindowInsetsAnimationCompat>): WindowInsetsCompat {
                    if (running.any { it.typeMask and WindowInsetsCompat.Type.ime() != 0 }) moving = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
                    return insets
                }
                override fun onEnd(animation: WindowInsetsAnimationCompat) { if (animation.typeMask and WindowInsetsCompat.Type.ime() != 0) moving = null }
            })
            val before = activity.window.callback
            activity.window.callback = object : Window.Callback by before {
                override fun dispatchTouchEvent(event: MotionEvent): Boolean { if (event.actionMasked == MotionEvent.ACTION_DOWN) touched += MotionEvent.obtain(event) to now(); return before.dispatchTouchEvent(event) }
            }
        }
    }

    /** However the keyboard was put away: it goes all the way, and a tap on the box brings it all the way up again, where the box has come to rest and while the keyboard is
     *  still going. */
    @Test fun aTapOnTheBoxBringsTheKeyboardUp() {
        assumeTrue("the keyboard follows a finger from Android 11", Build.VERSION.SDK_INT >= 30)
        assumeTrue("not asked for", InstrumentationRegistry.getArguments().getString("keyboardPulls") != null)
        val context = instrumentation.targetContext
        val intent = Intent().setClassName(context, context.packageName + ".MainActivity")
            .putExtra("screen", if (".code." in context.packageName) "session" else "conversation").putExtra("scenario", "quiet")
        ActivityScenario.launch<ComponentActivity>(intent).use { app ->
            lateinit var keyboard: Keyboard
            var width = 0f
            var height = 0f
            app.onActivity { keyboard = Keyboard(it); width = it.window.decorView.width.toFloat(); height = it.window.decorView.height.toFloat() }
            fun now(): Keyboard.At { lateinit var n: Keyboard.At; instrumentation.runOnMainSync { n = keyboard.now() }; return n }
            // As a screen's glass gives it: every 8 ms by its own clock, whether or not the app is through with the last. (One that waits for a slow app is a finger that has
            // stopped.)
            fun finger(vararg way: Float, millis: Int) {
                val down = SystemClock.uptimeMillis()
                fun send(action: Int, at: Long, y: Float) { val e = MotionEvent.obtain(down, at, action, width * .5f, y, 0); e.source = InputDevice.SOURCE_TOUCHSCREEN; instrumentation.uiAutomation.injectInputEvent(e, false); e.recycle() }
                send(MotionEvent.ACTION_DOWN, down, way[0])
                for (at in 8..millis step 8) {
                    SystemClock.sleep((down + at - SystemClock.uptimeMillis()).coerceAtLeast(0))
                    val part = at.toFloat() / millis * (way.size - 1); val leg = part.toInt().coerceAtMost(way.size - 2)
                    send(MotionEvent.ACTION_MOVE, down + at, way[leg] + (way[leg + 1] - way[leg]) * (part - leg))
                }
                send(MotionEvent.ACTION_UP, down + millis, way.last())
            }
            /** The keyboard as it stands, and the box with it: both the same for most of a second. Null: not so in [within] ms. */
            fun stands(within: Long = 15_000, fits: (Keyboard.At) -> Boolean = { true }): Pair<Keyboard.At, Rect>? {
                val until = SystemClock.uptimeMillis() + within
                var last: Pair<Keyboard.At, Rect>? = null; var same = 0
                while (SystemClock.uptimeMillis() < until) {
                    val n = now(); val b = composer()
                    if (b != null && fits(n) && last == n to b) { if (++same == 4) return n to b } else same = 0
                    last = b?.let { n to it }
                    SystemClock.sleep(200)
                }
                return null
            }
            fun rests(what: String, fits: (Keyboard.At) -> Boolean = { true }) = stands(fits = fits) ?: throw AssertionError("$what: after 15 s the keyboard stands at ${now()}, the box at ${composer()}")
            /** What is on the screen, in words. */
            fun there(): List<String> {
                val out = mutableListOf<String>()
                fun read(n: AccessibilityNodeInfo?) { if (n == null) return; listOfNotNull(n.contentDescription, n.text).joinToString("/") { it.take(40) }.takeIf { it != "" }?.let { out += it }; for (i in 0 until n.childCount) read(n.getChild(i)) }
                read(instrumentation.uiAutomation.rootInActiveWindow)
                return out.take(40)
            }
            fun system(words: String) = ParcelFileDescriptor.AutoCloseInputStream(instrumentation.uiAutomation.executeShellCommand(words)).use { String(it.readBytes()) }
            val (_, first) = rests("at first")
            tap(first.exactCenterX(), first.exactCenterY())
            val (full, high) = rests("the first tap") { it.up && it.height > 0 }
            val missed = mutableListOf<String>()
            /** The keyboard comes all the way up. Where it doesn't, what is known of it is told, a second tap is tried, and the row goes on to its end. */
            fun comesUp(what: String) {
                val from = SystemClock.uptimeMillis()
                while (now() != full && SystemClock.uptimeMillis() - from < 5_000) SystemClock.sleep(20)
                val after = SystemClock.uptimeMillis() - from
                // (Android 11 may take it away once more, late with what was before; the box asks for it again then. What counts is that it stands.)
                if (after < 5_000 && stands { it == full } != null) { Log.i("KeyboardPull", "$what: up, after $after ms"); return }
                val got = keyboard.touched.lastOrNull()?.let { "the last touch of the app's window was ${SystemClock.uptimeMillis() - it.first.eventTime} ms ago at ${it.first.y.toInt()}, the keyboard at ${it.second}" }
                val told = system("dumpsys input_method").lines().map { it.trim() }.filter { Regex("mInputShown|mShowRequested|mImeWindowVis|mWindowVisible|mDecorViewVisible|mServedView|mIsInputViewShown").containsMatchIn(it) }.joinToString(" | ").take(900)
                val stood = now(); val at = composer(); val has = instrumentation.uiAutomation.rootInActiveWindow?.field()?.isFocused
                if (at != null) tap(at.exactCenterX(), at.exactCenterY())
                val again = stands(5_000) { it == full } != null
                missed += "$what: the keyboard stands at $stood, not at $full, the box at $at, with the focus: $has; $got; a second tap ${if (again) "brings it" else "doesn't bring it either"}"
                Log.i("KeyboardPull", "MISSED ${missed.last()}; the system: $told")
            }
            val top = height * .18f
            val conversation = "a tap on the conversation"
            val ways = linkedMapOf<String, () -> Unit>(
                "a slow pull all the way" to { finger(top, height * .93f, millis = 600) },
                "a flick" to { finger(top, top + height * .2f, millis = 60) },
                // (Over before the system has given the app the keyboard.)
                "a flick of a moment" to { finger(top, top + height * .12f, millis = 24) },
                "a shorter pull" to { finger(top, top + height * .3f, millis = 300) },
                "down, up a little and down" to { finger(top, height * .7f, height * .6f, height * .8f, millis = 700) },
                conversation to { tap(6f, top) })
            // Where the box rests with the focus, which a pull leaves it, and without, as after a tap on the conversation: MOSS Code's is higher with it.
            var low = high; var freed = high
            repeat(3) { for ((way, does) in ways) {
                does()
                val lifted = SystemClock.uptimeMillis()
                while (now().height > 0 && SystemClock.uptimeMillis() - lifted < 15_000) SystemClock.sleep(8)
                Log.i("KeyboardPull", "$way: the keyboard is down ${SystemClock.uptimeMillis() - lifted} ms after the finger left")
                val (_, box) = rests(way) { !it.up && it.height == 0 }
                if (way == conversation) freed = box else low = box
                tap(box.exactCenterX(), box.exactCenterY())
                comesUp("a tap on the box after $way")
            } }
            // While it is still going, and just as it has gone: the box is tapped where it stands then.
            var going = 0; var taken = 0
            fun centre(at: Keyboard.At) = minOf(high.exactCenterY() + full.height - at.height, low.exactCenterY())
            for (wait in 0L..450L step 50) for (way in listOf("a flick", "a shorter pull", conversation)) {
                ways.getValue(way)()
                SystemClock.sleep(wait)
                keyboard.touched.clear()
                val aimed = now()
                // (After a tap on the conversation the box takes its other shape on the way, so it is judged once the keyboard has gone.)
                fun boxAt(at: Keyboard.At) = if (way != conversation) centre(at) else if (at.height == 0) freed.exactCenterY() else Float.NaN
                tap(high.exactCenterX(), if (way == conversation) freed.exactCenterY() else centre(aimed))
                SystemClock.sleep(150)
                val came = keyboard.touched.firstOrNull()
                val said = "a tap on the box $wait ms after $way, the keyboard at ${aimed.height} as it was aimed"
                if (came != null && abs(came.first.y - boxAt(came.second)) < high.height() / 2) { going++; comesUp("$said and at ${came.second.height} as it came") }
                // (A keyboard on its way out still takes what falls where it stood: that is Android's, in every app. And the box may have moved on from under the finger.)
                else {
                    taken++; Log.i("KeyboardPull", "$said: ${if (came == null) "the leaving keyboard took it" else "the box had moved on"}")
                    // Then the tap fell on the conversation, and may have opened what stands there: back to it. (Only from something else, never from the conversation itself.)
                    if (came != null && stands(3_000) == null) {
                        Log.i("KeyboardPull", "it opened: ${there()}")
                        instrumentation.uiAutomation.performGlobalAction(AccessibilityService.GLOBAL_ACTION_BACK)
                    }
                    val (n, b) = rests(way); if (!n.up) tap(b.exactCenterX(), b.exactCenterY()); comesUp("a tap on the box after $way")
                }
            }
            Log.i("KeyboardPull", "tapped ${ways.size * 3} times at rest, $going while it was going ($taken more the leaving keyboard took, or the box had moved on), missed ${missed.size}")
            assertTrue("${missed.size} taps brought no keyboard:\n${missed.joinToString("\n")}", missed.isEmpty())
            instrumentation.sendStatus(0, Bundle().apply { putString("stream", "KeyboardPull: up after ${ways.size * 3} taps at rest and $going on the way\n") })
        }
    }
}
