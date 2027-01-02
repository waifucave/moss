package com.waifucave.moss.android

import android.graphics.Bitmap
import android.graphics.Rect
import android.os.SystemClock
import android.util.Log
import android.view.InputDevice
import android.view.MotionEvent
import android.view.accessibility.AccessibilityNodeInfo
import androidx.compose.ui.test.ComposeTimeoutException
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.test.platform.app.InstrumentationRegistry
import com.waifucave.moss.phone.screen.goesOnWhile
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull

/**
 * A bot's message with a connector's page, on the runner's engine and in the app's own screen, which shows that bot's conversation: drawn under the words
 * with the connector's name, refused when it tells the bot something by itself, and heard once after a touch of its button.
 */
class ConnectorPageOnEngine(private val compose: ComposeTestRule) {
    private val ui = InstrumentationRegistry.getInstrumentation().uiAutomation

    private fun at(text: String): Rect? {
        fun find(n: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
            if (n == null) return null
            if ((n.text?.toString() == text || n.contentDescription?.toString() == text) && n.isVisibleToUser) return n
            for (i in 0 until n.childCount) find(n.getChild(i))?.let { return it }
            return null
        }
        return find(ui.rootInActiveWindow)?.let { Rect().also(it::getBoundsInScreen) }
    }
    private fun says(text: String): Rect {
        var found: Rect? = null
        try { compose.waitUntil(120_000) { found = at(text); found != null } } catch (e: ComposeTimeoutException) {
            fun words(n: AccessibilityNodeInfo?): List<String> = if (n == null) emptyList() else
                listOfNotNull((n.text ?: n.contentDescription)?.toString()?.take(60)) + (0 until n.childCount).flatMap { words(n.getChild(it)) }
            throw AssertionError("nothing says \"$text\"; the screen says ${words(ui.rootInActiveWindow)}", e)
        }
        return found!!
    }

    /** `ask`: the person's "show me the page", sent. */
    suspend fun drawnAndUsed(ask: suspend () -> Unit) {
        ask()
        says("Here is the page.")
        says("by itself refused")
        says("walks")
        assertEquals("by itself it told the bot nothing", 0, Runner.json("/page/told").getInt("told"))
        compose.waitForIdle()
        val button = says("Tell the bot"); val began = SystemClock.uptimeMillis()
        for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
            val e = MotionEvent.obtain(began, SystemClock.uptimeMillis(), action, button.exactCenterX(), button.exactCenterY(), 0).apply { source = InputDevice.SOURCE_TOUCHSCREEN }
            check(ui.injectInputEvent(e, true)) { "the touch wasn't taken" }
            e.recycle()
            SystemClock.sleep(40)
        }
        says("pressed told")
        compose.goesOnWhile { eventually("the press reaching the bot") { Runner.json("/page/told").getInt("told") == 1 } }
        // What only the bot is told isn't in its chat: the page's words to it neither.
        // The screen goes on only while the test waits by its clock: the bot's turn ends and its thinking bubble goes, then three seconds more.
        compose.waitUntil(60_000) { at("Thinking") == null }
        val since = SystemClock.uptimeMillis()
        compose.waitUntil(30_000) { SystemClock.uptimeMillis() - since > 3_000 }
        assertNull("the bot's turn has ended, and it still says it thinks", at("Thinking"))
        assertNull("the page's words to the bot stand in its chat", at("ACCEPTANCE-TAG-MOSSPAGEPRESS the person pressed the page's button"))
        val dir = File(requireNotNull(InstrumentationRegistry.getArguments().getString("additionalTestOutputDir"))).also { it.mkdirs() }
        File(dir, "moss-engine-page.png").outputStream().use { check(ui.takeScreenshot().compress(Bitmap.CompressFormat.PNG, 100, it)) }
        Log.i("MossE2E", "a connector's page was drawn, refused by itself, and after a touch the bot was told once")
    }
}
