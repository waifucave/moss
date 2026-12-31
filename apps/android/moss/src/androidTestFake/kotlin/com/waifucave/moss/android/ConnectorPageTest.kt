package com.waifucave.moss.android

import android.graphics.Bitmap
import android.graphics.Rect
import android.os.SystemClock
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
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
    @Test fun goneLight() = gone(dark = false)
    @Test fun goneDark() = gone(dark = true)
    @Test fun codeLight() = use(code = true, dark = false)
    @Test fun codeDark() = use(code = true, dark = true)

    /** What on the screen says [text], the page's own words included. */
    private fun node(text: String): AccessibilityNodeInfo? {
        fun find(n: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
            if (n == null) return null
            if ((n.text?.toString() == text || n.contentDescription?.toString() == text) && n.isVisibleToUser) return n
            for (i in 0 until n.childCount) find(n.getChild(i))?.let { return it }
            return null
        }
        return find(ui.rootInActiveWindow)
    }
    private fun at(text: String): Rect? = node(text)?.let { n -> Rect().also(n::getBoundsInScreen) }
    /** The view that has the keyboard. */
    private fun typesInto(): String? = compose.runOnIdle { compose.activity.currentFocus?.javaClass?.simpleName }
    /** Each time the keyboard went from one view to another, and by what where it went to none. */
    private val moves = mutableListOf<String>()
    private fun watchKeys() = compose.runOnIdle {
        compose.activity.window.decorView.viewTreeObserver.addOnGlobalFocusChangeListener { old, new ->
            moves += "${old?.javaClass?.simpleName} > ${new?.javaClass?.simpleName}" + if (new != null) "" else " by " + Throwable().stackTrace.drop(1).take(24).joinToString(" < ") { "${it.className.substringAfterLast('.')}.${it.methodName}" }
        }
    }
    private fun keysGoToPage() = try { compose.waitUntil("the page to have the keyboard", 5_000) { typesInto() == "PressedWebView" } } catch (e: ComposeTimeoutException) {
        fun views(v: View): List<View> = listOf(v) + ((v as? ViewGroup)?.let { g -> (0 until g.childCount).flatMap { views(g.getChildAt(it)) } } ?: emptyList())
        throw AssertionError(compose.runOnIdle {
            "the page doesn't have the keyboard, ${compose.activity.currentFocus?.javaClass?.simpleName} has; its moves: $moves; the page and what it is in: " +
                generateSequence(views(compose.activity.window.decorView).firstOrNull { it.javaClass.simpleName == "PressedWebView" }) { it.parent as? View }
                    .joinToString(" in ") { "${it.javaClass.simpleName}(${it.width}x${it.height} focused=${it.isFocused} has=${it.hasFocus()} may=${it.isFocusable} byTouch=${it.isFocusableInTouchMode} touch=${it.isInTouchMode} below=${(it as? ViewGroup)?.descendantFocusability})" }
        }, e)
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
    private fun key(code: Int) = InstrumentationRegistry.getInstrumentation().sendKeyDownUpSync(code)

    private fun shot(name: String) {
        compose.waitForIdle()
        SystemClock.sleep(600)
        val dir = File(requireNotNull(InstrumentationRegistry.getArguments().getString("additionalTestOutputDir"))).also { it.mkdirs() }
        File(dir, "moss-page-$name.png").outputStream().use { check(ui.takeScreenshot().compress(Bitmap.CompressFormat.PNG, 100, it)) }
    }

    /** Its connector is gone: the message's words stand, and the bot is asked for the page again by one press. */
    private fun gone(dark: Boolean) {
        val sample = FakeLaunch.of(AppLaunch.Screen.conversation, Scenario.connectorPageGone, openID = "alpha").still()
        val fake = sample.client()
        compose.setContent { MossApp(fake, sample.launch, dark) }
        compose.waitUntil("the way to ask again", 20_000) { compose.onAllNodesWithText("Ask for it again").fetchSemanticsNodes().isNotEmpty() }
        shot(if (dark) "moss-dark-gone" else "moss-light-gone")
        compose.onNodeWithText("Ask for it again").performClick()
        compose.waitUntil("the bot to be asked", 10_000) { fake.sent.any { it.second == "Show me the page from walks again." } }
    }

    private fun use(code: Boolean, dark: Boolean) {
        val sample = FakeLaunch.of(if (code) AppLaunch.Screen.session else AppLaunch.Screen.conversation, Scenario.connectorPage, openID = if (code) "c2" else "alpha").still()
        val fake = sample.client()
        val name = (if (code) "code" else "moss") + (if (dark) "-dark" else "-light")
        compose.setContent { if (code) MossCodeApp(fake, sample.launch, dark) else MossApp(fake, sample.launch, dark) }
        says("Walks, week 1")
        compose.onNodeWithText("walks").assertIsDisplayed()
        // Read at its end, and still there once the page has its height.
        compose.waitUntil("the conversation's end in sight", 5_000) { compose.onAllNodesWithText(if (code) "Saturday was the longest, with 8 km." else "Nice, more than last week").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText(if (code) "Saturday was the longest, with 8 km." else "Nice, more than last week").assertIsDisplayed()
        shot("$name-open")
        watchKeys()
        touch(says("Next week"))
        says("Walks, week 2")
        // By touch in the light, by keys in the dark: what the page tells the bot goes only after the person did it.
        // Touched, the page has the keyboard: from the button that was touched Tab goes to the next one, and Enter presses it.
        keysGoToPage()
        if (dark) { key(KeyEvent.KEYCODE_TAB); SystemClock.sleep(300); key(KeyEvent.KEYCODE_ENTER) } else touch(says("Tell the bot"))
        says("Told")
        // It kept the keyboard all along, touched once more as well.
        val lost = compose.runOnIdle { moves.filter { " > null" in it } }
        check(lost.isEmpty()) { "the keyboard went from the page: $lost" }
        shot("$name-used")
        compose.onNodeWithTag("page-larger").performClick()
        compose.onNodeWithTag("page-back").assertIsDisplayed()
        says("Walks, week 2")
        touch(says("Ask model"))
        says("Which day was longest?")
        compose.onNodeWithTag("page-ask-once").performClick()
        says("Saturday")
        touch(says("Save week"))
        says("week.txt")
        compose.onNodeWithText("Cancel").performClick()
        says("Not saved")
        compose.onNodeWithTag("page-back").performClick()
        says("Walks, week 2")
    }
}
