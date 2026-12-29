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
            // Where the box stands with the keyboard down: found once, before anything is touched.
            var box: Rect? = null
            val asked = SystemClock.uptimeMillis()
            while (box == null && SystemClock.uptimeMillis() - asked < 20_000) { SystemClock.sleep(200); box = composer() }
            checkNotNull(box) { "no message box" }
            repeat(repeats) { turn ->
                if (!keyboardUp()) tap(box.exactCenterX(), box.exactCenterY())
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
}
