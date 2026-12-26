package com.waifucave.moss.android

import android.graphics.Bitmap
import android.graphics.Rect
import android.os.SystemClock
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.ui.AppLaunch
import com.waifucave.moss.phone.ui.MossApp
import com.waifucave.moss.phone.ui.MossCodeApp
import java.io.File
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** A connector's page (MCP Apps) in both apps' conversations on the emulator, in the system's own web view: drawn, whose it is, used by touch and by keys. */
@RunWith(AndroidJUnit4::class)
class ConnectorPageTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val ui = InstrumentationRegistry.getInstrumentation().uiAutomation

    @Test fun mossLight() = use(code = false, dark = false)
    @Test fun mossDark() = use(code = false, dark = true)
    @Test fun codeLight() = use(code = true, dark = false)
    @Test fun codeDark() = use(code = true, dark = true)

    /** Where the screen says [text], the page's own words included. */
    private fun at(text: String): Rect? {
        fun find(n: AccessibilityNodeInfo?): Rect? {
            if (n == null) return null
            if ((n.text?.toString() == text || n.contentDescription?.toString() == text) && n.isVisibleToUser) return Rect().also(n::getBoundsInScreen)
            for (i in 0 until n.childCount) find(n.getChild(i))?.let { return it }
            return null
        }
        return find(ui.rootInActiveWindow)
    }
    private fun says(text: String): Rect {
        var found: Rect? = null
        compose.waitUntil("the page to say $text", 30_000) { found = at(text); found != null }
        return found!!
    }
    private fun touch(r: Rect) {
        val began = SystemClock.uptimeMillis()
        for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
            val e = MotionEvent.obtain(began, SystemClock.uptimeMillis(), action, r.exactCenterX(), r.exactCenterY(), 0).apply { source = InputDevice.SOURCE_TOUCHSCREEN }
            check(ui.injectInputEvent(e, true)) { "the touch wasn't taken" }
            e.recycle()
            SystemClock.sleep(40)
        }
    }
    private fun key(code: Int) { for (action in listOf(KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP)) check(ui.injectInputEvent(KeyEvent(action, code), true)) { "the key wasn't taken" } }

    private fun shot(name: String) {
        compose.waitForIdle()
        SystemClock.sleep(600)
        val dir = File(requireNotNull(InstrumentationRegistry.getArguments().getString("additionalTestOutputDir"))).also { it.mkdirs() }
        File(dir, "moss-page-$name.png").outputStream().use { check(ui.takeScreenshot().compress(Bitmap.CompressFormat.PNG, 100, it)) }
    }

    private fun use(code: Boolean, dark: Boolean) {
        val sample = FakeLaunch.of(if (code) AppLaunch.Screen.session else AppLaunch.Screen.conversation, Scenario.connectorPage, openID = if (code) "c2" else "alpha").still()
        val fake = sample.client()
        val name = (if (code) "code" else "moss") + (if (dark) "-dark" else "-light")
        compose.setContent { if (code) MossCodeApp(fake, sample.launch, dark) else MossApp(fake, sample.launch, dark) }
        says("Walks, week 1")
        compose.onNodeWithText("walks").assertIsDisplayed()
        shot("$name-open")
        touch(says("Next week"))
        says("Walks, week 2")
        // By touch in the light, by keys in the dark: what the page tells the bot goes only after the person did it.
        if (dark) { key(KeyEvent.KEYCODE_TAB); key(KeyEvent.KEYCODE_ENTER) } else touch(says("Tell the bot"))
        says("Told")
        shot("$name-used")
    }
}
