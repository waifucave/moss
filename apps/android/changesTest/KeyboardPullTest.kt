package com.waifucave.moss.phone.changes

import android.content.Intent
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.util.Log
import android.view.InputDevice
import android.view.MotionEvent
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.ComponentActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlin.random.Random
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The same row in both apps: in a conversation the keyboard is pulled down, closed and brought back by the finger, over and over,
 * at a person's uneven pace. The app is still there afterwards. (Real touches, and no Compose test rule: that one holds the frames.)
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

    private fun composer(): Rect? = instrumentation.uiAutomation.rootInActiveWindow?.field()?.let { Rect().also(it::getBoundsInScreen) }

    /** What the window says of the keyboard, each time it says something else: when, whether it is asked to be up, and how high it stands. */
    private class Seen(private val activity: ComponentActivity) {
        data class At(val at: Long, val up: Boolean, val height: Int)
        val all = java.util.concurrent.CopyOnWriteArrayList<At>()
        fun now(): At {
            val i = ViewCompat.getRootWindowInsets(activity.window.decorView)
            return At(SystemClock.uptimeMillis(), i?.isVisible(WindowInsetsCompat.Type.ime()) == true, i?.getInsets(WindowInsetsCompat.Type.ime())?.bottom ?: 0)
        }
        fun note(): At { val n = now(); if (all.lastOrNull()?.let { it.up != n.up || it.height != n.height } != false) all += n; return n }
        /** The touches that came to the app's own window: a keyboard on its way out still takes those that fall on it. */
        val touched = java.util.concurrent.CopyOnWriteArrayList<Triple<Long, Int, Float>>()
        init {
            val before = activity.window.callback
            activity.window.callback = object : android.view.Window.Callback by before {
                override fun dispatchTouchEvent(event: MotionEvent): Boolean { if (event.actionMasked != MotionEvent.ACTION_MOVE) touched += Triple(SystemClock.uptimeMillis(), event.actionMasked, event.y); return before.dispatchTouchEvent(event) }
            }
        }
        init { activity.window.decorView.viewTreeObserver.addOnPreDrawListener { note(); true } }
    }
    private fun Seen.ask(): Seen.At { lateinit var n: Seen.At; instrumentation.runOnMainSync { n = note() }; return n }
    private fun log(line: String) { Log.i("KeyboardPull", line) }
    private fun system(words: String) = android.os.ParcelFileDescriptor.AutoCloseInputStream(instrumentation.uiAutomation.executeShellCommand(words)).use { String(it.readBytes()) }

    /** A person pulls the keyboard away in every way, and taps the box where it stands: how often the keyboard comes all the way up, and how soon. */
    @Test fun aTapOnTheBoxBringsTheKeyboardUp() {
        val asked = InstrumentationRegistry.getArguments().getString("keyboardPulls")
        assumeTrue("not asked for", asked != null)
        val context = instrumentation.targetContext
        System.setProperty("moss.keyboard", InstrumentationRegistry.getArguments().getString("by") ?: "ours")
        val intent = Intent().setClassName(context, context.packageName + ".MainActivity")
            .putExtra("screen", if (".code." in context.packageName) "session" else "conversation").putExtra("scenario", "quiet")
        ActivityScenario.launch<ComponentActivity>(intent).use { app ->
            lateinit var activity: ComponentActivity
            var width = 0f; var height = 0f
            app.onActivity { activity = it; width = it.window.decorView.width.toFloat(); height = it.window.decorView.height.toFloat() }
            lateinit var seen: Seen
            instrumentation.runOnMainSync { seen = Seen(activity) }
            var node: AccessibilityNodeInfo? = null
            fun box(): Rect {
                val until = SystemClock.uptimeMillis() + 20_000
                while (SystemClock.uptimeMillis() < until) {
                    if (node?.refresh() != true) node = instrumentation.uiAutomation.rootInActiveWindow?.field()
                    node?.let { return Rect().also(it::getBoundsInScreen) }
                    SystemClock.sleep(100)
                }
                val there = mutableListOf<String>()
                fun read(n: AccessibilityNodeInfo?) { if (n == null) return; listOfNotNull(n.contentDescription, n.text).joinToString("/") { it.take(40) }.takeIf { it != "" }?.let { there += it }; for (i in 0 until n.childCount) read(n.getChild(i)) }
                read(instrumentation.uiAutomation.rootInActiveWindow)
                log("NO BOX; on the screen: $there; windows: " + system("dumpsys window windows").lines().filter { "mCurrentFocus" in it || "mFocusedApp" in it || "isOnScreen=true" in it }.take(8).joinToString("|"))
                error("no message box")
            }
            /** Waits until the keyboard has stood still for half a second. */
            fun rests(most: Long = 5_000): Seen.At {
                val until = SystemClock.uptimeMillis() + most; var last = seen.ask(); var since = SystemClock.uptimeMillis()
                while (SystemClock.uptimeMillis() < until) {
                    SystemClock.sleep(30); val n = seen.ask()
                    if (n.up != last.up || n.height != last.height) { last = n; since = n.at } else if (n.at - since > 500) return n
                }
                log("it doesn't come to rest: $last"); return last
            }
            box(); SystemClock.sleep(1_000)
            box().let { tap(it.exactCenterX(), it.exactCenterY()) }
            SystemClock.sleep(1_500)
            val full = rests(10_000)
            log("the keyboard stands at $full, box ${box()}")
            val random = Random(InstrumentationRegistry.getArguments().getString("seed")?.toInt() ?: 7)
            val ways = listOf("a slow pull all the way", "a flick", "a short pull", "down and up again", "a tap on the chat")
            val came = mutableListOf<Long>(); val never = mutableListOf<String>(); val half = mutableListOf<String>()
            repeat(50) { turn ->
                val way = ways[turn % ways.size]; val rested = turn % 2 == 0
                if (!seen.ask().up) { tap(box().exactCenterX(), box().exactCenterY()); SystemClock.sleep(800); rests() }
                val top = height * .18f
                when (turn % ways.size) {
                    0 -> pull(width * .5f, top, height * .93f, random.nextInt(400, 800))
                    1 -> pull(width * .5f, top, top + height * .2f, random.nextInt(30, 90))
                    2 -> pull(width * .5f, top, top + height * .28f, random.nextInt(300, 600))
                    3 -> { val down = SystemClock.uptimeMillis(); touch(down, MotionEvent.ACTION_DOWN, width * .5f, top)
                        for (i in 1..30) { SystemClock.sleep(10); touch(down, MotionEvent.ACTION_MOVE, width * .5f, top + height * .7f * i / 30) }
                        for (i in 1..20) { SystemClock.sleep(10); touch(down, MotionEvent.ACTION_MOVE, width * .5f, top + height * .7f - height * .3f * i / 20) }
                        touch(down, MotionEvent.ACTION_UP, width * .5f, top + height * .4f) }
                    else -> tap(6f, top)
                }
                val left = SystemClock.uptimeMillis()
                if (rested) rests().let { if (it.height != 0 && it.height != full.height || it.up != (it.height > 0)) { half += "turn $turn, $way: $it"; log("HALFWAY turn $turn, $way: $it") } } else SystemClock.sleep(random.nextLong(0, 350))
                val at = box(); val was = seen.ask()
                tap(at.exactCenterX(), at.exactCenterY())
                val tapped = SystemClock.uptimeMillis()
                var all: Long? = null
                while (all == null && SystemClock.uptimeMillis() - tapped < 5_000) { val n = seen.ask(); if (n.up && n.height == full.height) { all = n.at - tapped } else SystemClock.sleep(15) }
                SystemClock.sleep(600)
                val after = seen.ask(); val now = box()
                val ok = all != null && after.up && after.height == full.height
                log("tap $turn after $way, ${if (rested) "at rest" else "${tapped - left} ms on"}: the keyboard stood ${was.up}/${was.height}, box $at; ${if (ok) "all up after $all ms" else "NOT UP: $after, all up once after $all, box now $now"}")
                val got = seen.touched.filter { it.first >= tapped - 60 && it.first < tapped + 500 }
                if (got.isEmpty()) log("tap $turn didn't come to the app's window")
                if (ok) came += all!! else {
                    never += "turn $turn after $way, ${if (rested) "at rest" else "${tapped - left} ms on"}: $after"
                    log("touches of the app: ${got.map { "${it.first - tapped}:${it.second}@${it.third.toInt()}" }}; since the finger left: " + seen.all.filter { it.at >= left }.take(60).joinToString(" ") { "${it.at - tapped}:${if (it.up) "u" else "d"}${it.height}" })
                    log("the system: " + system("dumpsys input_method").lines().filter { Regex("mInputShown|mShowRequested|mImeWindowVis|mServedView|mCurFocusedWindow=|mVisibleRequested|mRequestedShow").containsMatchIn(it) }.joinToString(" | ") { it.trim() }.take(900))
                    log("focused: ${node?.also { it.refresh() }?.isFocused}")
                    val again = box(); tap(again.exactCenterX(), again.exactCenterY()); SystemClock.sleep(1_500); log("a second tap: ${seen.ask()}")
                }
            }
            val sorted = came.sorted()
            log("PERSON: all the way up in ${came.size} of 50, the middle after ${sorted.getOrNull(sorted.size / 2)} ms, the last after ${sorted.lastOrNull()} ms; not up ${never.size}; halfway ${half.size}")
            never.forEach { log("PERSON not up: $it") }; half.forEach { log("PERSON halfway: $it") }
            instrumentation.sendStatus(0, Bundle().apply { putString("stream", "KeyboardPerson: up in ${came.size} of 50, halfway ${half.size}\n") })
        }
    }

    @Test fun pullingTheKeyboardAboutDoesNotEndTheApp() {
        assumeTrue("the keyboard follows a finger from Android 11", Build.VERSION.SDK_INT >= 30)
        // Only where it is asked for (scripts/keyboard-pulls.sh, which android-engine.yml runs): it moves the keyboard about for minutes, and an emulator
        // drawing in software can give up under that, which would take the other rows with it. The crash it found is held on
        // every build by `KeyboardWaitedForTest`.
        val asked = InstrumentationRegistry.getArguments().getString("keyboardPulls")
        assumeTrue("not asked for", asked != null)
        val repeats = asked!!.toInt()
        System.setProperty("moss.keyboard", InstrumentationRegistry.getArguments().getString("by") ?: "ours")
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
            lateinit var seen: Seen
            instrumentation.runOnMainSync { seen = Seen(activity) }
            fun composerNow() = composer()?.let { "${it.top}-${it.bottom}" }
            val whys = linkedMapOf<String, Int>()
            val random = Random(repeats)
            var withKeyboard = 0
            // Where the box stands with the keyboard down: found once, before anything is touched.
            var box: Rect? = null
            val asked = SystemClock.uptimeMillis()
            while (box == null && SystemClock.uptimeMillis() - asked < 20_000) { SystemClock.sleep(200); box = composer() }
            checkNotNull(box) { "no message box" }
            repeat(repeats) { turn ->
                val started = seen.ask(); val begun = SystemClock.uptimeMillis(); var tapped: Long? = null
                val up0 = keyboardUp()
                if (!up0) { tap(box.exactCenterX(), box.exactCenterY()); tapped = SystemClock.uptimeMillis() }
                val waits = random.nextLong(0, 450)
                SystemClock.sleep(waits)
                val isUp = keyboardUp()
                if (isUp) withKeyboard++
                val looked = SystemClock.uptimeMillis()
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
                val come = tapped?.let { t -> seen.all.firstOrNull { it.at >= t && it.up }?.let { it.at - t } }
                val why = when { isUp -> "up"; tapped == null -> "was still up as the turn began, and went"; come != null -> "tapped, came after it was looked for"; else -> "tapped, didn't come in the turn" }
                whys.merge(why, 1, Int::plus)
                log("turn $turn: ${if (tapped != null && seen.touched.none { it.first in begun..(tapped + 20) }) "NOT THE APP'S TOUCH, " else ""}box ${composerNow()}, began ${started.up}/${started.height}, ${if (tapped == null) "no tap" else "tapped"}, looked after ${looked - (tapped ?: begun)} ms: $isUp; came after $come ms; the turn ended after ${SystemClock.uptimeMillis() - begun} ms; $why")
                if (turn % 25 == 0) Log.i("KeyboardPull", "turn $turn of $repeats, keyboard was up in $withKeyboard")
            }
            Log.i("KeyboardPull", "done $repeats, keyboard was up in $withKeyboard")
            log("WHY: " + whys.entries.joinToString("; ") { "${it.key}: ${it.value}" })
            instrumentation.sendStatus(0, Bundle().apply { putString("stream", "KeyboardPull: up in $withKeyboard of $repeats\n") })
            // A run whose keyboard never came up proves nothing.
            assertTrue("the keyboard was up in only $withKeyboard of $repeats turns", withKeyboard > repeats / 4)
        }
    }
}
