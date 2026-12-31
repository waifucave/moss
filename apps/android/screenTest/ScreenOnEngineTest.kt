package com.waifucave.moss.phone.screen

import android.app.Activity
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.PointF
import android.graphics.RectF
import android.os.SystemClock
import android.util.Log
import android.view.InputDevice
import android.view.MotionEvent
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.ComposeTimeoutException
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.waifucave.moss.phone.engine.Engines
import com.waifucave.moss.phone.model.ConnectionState
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.vm.PairingModel
import com.waifucave.moss.phone.ui.ScreenFrameCounts
import org.junit.After
import com.waifucave.moss.phonecore.RelayChoice
import java.io.File
import java.net.Socket
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The real app, paired with the runner's engine, watching and driving the runner's own screen by touch: moving pictures come, and a tap, two fingers' tap, a
 * drag, a scroll and typed keys arrive there as what they are. What came is said by the window they land on (`screen-harness card`). Run in both packages.
 */
@RunWith(AndroidJUnit4::class)
class ScreenOnEngineTest {
    // (The v2 rule: what a background task ends waits for the test's clock, which runs on the main thread. The older rule went on
    //  at once on that task's own thread, and now and then a frame was applied there: "addObserver must be called on the main thread".
    //  A new test class on an emulator takes the v2 rule too, and waits for the engine with goesOnWhile.)
    @get:Rule val compose = createEmptyComposeRule()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext
    private val app = if (context.packageName.endsWith(".code.android")) PhoneApp.code else PhoneApp.moss
    private var card = JSONObject()
    private val frames = ScreenFrameCounts()

    @After fun totals() {
        ScreenFrameCounts.observing = null
        Log.i("MossE2E", "screen on $app: final $frames")
    }

    private fun runner(path: String): JSONObject = Socket("10.0.2.2", 8790).use { s ->
        s.soTimeout = 180_000
        s.getOutputStream().write("GET $path HTTP/1.1\r\nHost: 10.0.2.2\r\nConnection: close\r\n\r\n".toByteArray())
        val raw = s.getInputStream().readBytes().decodeToString()
        check(raw.startsWith("HTTP/1.1 200")) { "$path wasn't answered" }
        val body = raw.substringAfter("\r\n\r\n")
        if (body.startsWith("{")) JSONObject(body) else JSONObject().put("text", body)
    }

    private fun there(what: SemanticsMatcher, ms: Long = 60_000) = try { compose.waitUntil(ms) { compose.onAllNodes(what).fetchSemanticsNodes().isNotEmpty() } } catch (e: ComposeTimeoutException) {
        keep("screen-on-engine-stopped")
        throw AssertionError("not there: ${what.description}", e)
    }
    private fun isThere(what: SemanticsMatcher) = compose.onAllNodes(what).fetchSemanticsNodes().isNotEmpty()
    private fun press(what: SemanticsMatcher) { there(what); compose.onAllNodes(what)[0].performClick(); compose.waitForIdle() }

    /** The picture, where it is on the phone's screen. */
    private fun picture(): RectF {
        val n = try {
            compose.onNode(hasTestTag("screen-picture"), useUnmergedTree = true).fetchSemanticsNode()
        } catch (failure: AssertionError) {
            // Capture before ActivityScenario closes the page. A failed screenshot must not replace the assertion.
            runCatching { keep("screen-on-engine-missing-picture") }.onFailure { failure.addSuppressed(it) }
            Log.i("MossE2E", "screen on $app: picture lookup failed, $frames")
            throw failure
        }
        val at = n.positionOnScreen
        return RectF(at.x, at.y, at.x + n.size.width, at.y + n.size.height)
    }
    /** A point of the card, as a place on the phone. */
    private fun on(x: Int, y: Int, bounds: RectF = picture()): PointF = bounds.let {
        PointF(it.left + it.width() * (card.getInt("x") + x) / card.getInt("ofWidth"), it.top + it.height() * (card.getInt("y") + y) / card.getInt("ofHeight"))
    }

    /** One or two fingers put down at `from`, moved to `to` and lifted, through the phone's own input. */
    private fun touch(from: List<PointF>, to: List<PointF> = from, steps: Int = 0) {
        val began = SystemClock.uptimeMillis()
        val who = Array(from.size) { i -> MotionEvent.PointerProperties().apply { id = i; toolType = MotionEvent.TOOL_TYPE_FINGER } }
        fun send(action: Int, count: Int, at: List<PointF>) {
            val where = Array(count) { i -> MotionEvent.PointerCoords().apply { x = at[i].x; y = at[i].y; pressure = 1f; size = 1f } }
            val e = MotionEvent.obtain(began, SystemClock.uptimeMillis(), action, count, who, where, 0, 0, 1f, 1f, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, 0)
            try { check(instrumentation.uiAutomation.injectInputEvent(e, true)) { "the touch wasn't taken" } } finally { e.recycle() }
        }
        send(MotionEvent.ACTION_DOWN, 1, from)
        if (from.size == 2) send(MotionEvent.ACTION_POINTER_DOWN or (1 shl MotionEvent.ACTION_POINTER_INDEX_SHIFT), 2, from)
        for (s in 1..steps) {
            SystemClock.sleep(20)
            send(MotionEvent.ACTION_MOVE, from.size, from.indices.map { i -> PointF(from[i].x + (to[i].x - from[i].x) * s / steps, from[i].y + (to[i].y - from[i].y) * s / steps) })
        }
        SystemClock.sleep(40)
        if (from.size == 2) send(MotionEvent.ACTION_POINTER_UP or (1 shl MotionEvent.ACTION_POINTER_INDEX_SHIFT), 2, to)
        send(MotionEvent.ACTION_UP, 1, to)
    }

    private fun came(): List<String> = runner("/screen/came").getJSONArray("came").let { all -> List(all.length()) { all.getString(it) } }

    /** `wanted` came to the card, in this order and nothing else, the first of it near a point of the card. A drag and a scroll are many steps; all else is counted. */
    private suspend fun says(what: String, wanted: List<String>, near: Pair<Int, Int>? = null, act: () -> Unit) {
        came()
        act()
        val all = mutableListOf<String>()
        val end = SystemClock.uptimeMillis() + 10_000
        while (all.none { it.startsWith(wanted.last()) } && SystemClock.uptimeMillis() < end) { delay(200); all += came() }
        delay(500)
        all += came()
        Log.i("MossE2E", "screen on $app: $what: ${all.joinToString("; ")}")
        val kinds = all.map { one -> wanted.firstOrNull { one.startsWith(it) } ?: one }.fold(listOf<String>()) { l, one -> if (l.lastOrNull() == one && (one.startsWith("drag") || one.startsWith("wheel"))) l else l + one }
        assertEquals(what, wanted, kinds)
        if (near != null) {
            val (x, y) = all.first().substringAfterLast(' ').split(",").map { it.toInt() }
            assertTrue("$what at $x,$y, not near $near", kotlin.math.abs(x - near.first) <= 12 && kotlin.math.abs(y - near.second) <= 12)
        }
    }

    private fun shot(): Bitmap = instrumentation.uiAutomation.takeScreenshot().copy(Bitmap.Config.ARGB_8888, false)
    /** All forty pixels belong to one screenshot. Looking up the live node for each pixel
     *  mixed later layouts into that screenshot and added dozens of UI synchronizations. */
    private fun shown(): List<Int> {
        val bounds = picture()
        val b = shot()
        val y = on(0, 20, bounds).y.toInt()
        return (0 until 40).map { b.getPixel(on(it * 20 + 10, 20, bounds).x.toInt(), y) }
    }
    /** What it shows is another picture each time. */
    private suspend fun moves(what: String) {
        val first = shown()
        val started = SystemClock.uptimeMillis()
        val before = frames.toString()
        delay(1_000)
        val second = shown()
        val changed = first.indices.count { first[it] != second[it] }
        val elapsed = SystemClock.uptimeMillis() - started
        Log.i("MossE2E", "screen on $app: motion $before -> $frames changedBars=$changed elapsedMs=$elapsed")
        assertFalse("$what ($before -> $frames)", first == second)
    }
    private suspend fun eventually(what: String, holds: () -> Boolean) {
        val end = SystemClock.uptimeMillis() + 30_000
        while (!holds()) {
            if (SystemClock.uptimeMillis() > end) { keep("screen-on-engine-stopped"); throw AssertionError("never came: $what") }
            delay(200)
        }
    }
    private fun keep(name: String) {
        val dir = File(requireNotNull(InstrumentationRegistry.getArguments().getString("additionalTestOutputDir"))).also { it.mkdirs() }
        File(dir, "$app-$name.png").outputStream().use { check(shot().compress(Bitmap.CompressFormat.PNG, 100, it)) }
    }

    private suspend fun pair() {
        val client = Engines.client(context, app, RelayChoice.Disabled)
        client.unpair()
        val offer = runner("/pair")
        val pairing = PairingModel(client, app)
        pairing.scanned(offer.getString("qr"))
        check((pairing.step as PairingModel.Step.Confirming).proposal.words == runner("/words?pairing=" + offer.getString("pairingId")).getString("text").split(" "))
        pairing.confirm()
        check(pairing.step is PairingModel.Step.Paired)
        withTimeout(60_000) { while (client.connectionState() != ConnectionState.Connected) delay(100) }
    }

    /** As a person goes there: Settings, Phone, Screen. */
    private fun openScreen() {
        val settings = hasContentDescription("Settings") and hasClickAction()
        val panel = hasContentDescription("Open the side panel") and hasClickAction()
        // Once on this phone, before anything can be sent.
        val agree = hasTestTag("messages-go-agree")
        compose.waitUntil(60_000) { isThere(agree) || isThere(settings) || isThere(panel) }
        // The opening lies over it for a moment and takes what is pressed.
        if (isThere(agree)) { Thread.sleep(4_000); press(agree) }
        compose.waitUntil(60_000) { isThere(settings) || isThere(panel) }
        if (isThere(panel)) press(panel)
        press(settings)
        // (This phone's own page has no name in its tag.)
        val phone = hasTestTag("settings-tab-")
        there(phone)
        compose.onNode(phone).performScrollTo().performClick()
        val row = hasTestTag("settings-screen-watch")
        there(row)
        compose.onNode(row).performScrollTo().performSemanticsAction(SemanticsActions.OnClick)
    }

    @Test fun thePhoneWatchesAndDrivesTheRunnersScreen(): Unit = runBlocking {
        instrumentation.uiAutomation.grantRuntimePermission(context.packageName, "android.permission.POST_NOTIFICATIONS")
        ScreenFrameCounts.observing = frames
        card = runner("/screen/show")
        pair()
        val intent = Intent().setClassName(context, context.packageName + ".MainActivity").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        ActivityScenario.launch<Activity>(intent).use {
            openScreen()
            val began = SystemClock.uptimeMillis()
            there(hasContentDescription("Keyboard") and hasClickAction(), 90_000)
            Log.i("MossE2E", "screen on $app: the first picture ${SystemClock.uptimeMillis() - began} ms after the page opened")
            val shape = picture()
            assertEquals("the runner's own screen", card.getDouble("ofWidth") / card.getDouble("ofHeight"), (shape.width() / shape.height()).toDouble(), 0.02)
            eventually("the card's bars on the phone") { shown().toSet().size > 1 }
            moves("the picture stands still")
            keep("screen-on-engine")

            says("a tap", listOf("down left", "up left"), 400 to 100) { touch(listOf(on(400, 100))) }
            says("a drag", listOf("down left", "drag left", "up left"), 200 to 100) { touch(listOf(on(200, 100)), listOf(on(600, 100)), 20) }
            press(hasContentDescription("Keyboard") and hasClickAction())
            there(hasSetTextAction())
            says("typed letters, each once", listOf("key m", "key o", "key s", "key s")) { for (l in listOf("m", "o", "s", "s")) compose.onNode(hasSetTextAction()).performTextInput(l) }
            says("a key only a computer has", listOf("key escape")) { compose.onNode(hasContentDescription("Escape") and hasClickAction()).performClick() }
            press(hasContentDescription("Hide keyboard") and hasClickAction())

            press(hasContentDescription("More") and hasClickAction())
            press(hasTestTag("screen-direct-touch"))
            if (isThere(hasTestTag("screen-direct-touch"))) { instrumentation.uiAutomation.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK); compose.waitForIdle() }
            // Like a trackpad they are where the pointer was left, on the card.
            val middle = picture().let { p -> listOf(PointF(p.centerX() - 80, p.centerY()), PointF(p.centerX() + 80, p.centerY())) }
            says("two fingers' tap", listOf("down right", "up right")) { touch(middle) }
            says("two fingers down the picture", listOf("wheel up")) { touch(middle, middle.map { p -> PointF(p.x, p.y + 90) }, 12) }
            says("two fingers up the picture", listOf("wheel down")) { touch(middle, middle.map { p -> PointF(p.x, p.y - 90) }, 12) }
            moves("the picture stands still after all that")
            keep("screen-on-engine-after")
            press(hasContentDescription("Done") and hasClickAction())
            compose.waitUntil(20_000) { !isThere(hasTestTag("screen-picture")) }
            Log.i("MossE2E", "screen on $app: watched and driven by touch, and left")
        }
        context.getSharedPreferences("moss.screen", 0).edit().clear().commit()
    }

    /** A picture once the phone has drawn what is there: the app's screen goes on only while the test waits by its clock. */
    private fun keepDrawn(name: String) {
        val since = SystemClock.uptimeMillis()
        compose.waitUntil(20_000) { SystemClock.uptimeMillis() - since > 1_500 }
        SystemClock.sleep(300)
        keep(name)
    }

    /** MOSS: the test's bot, picked in the side panel. MOSS Code: the coding session of the list. */
    private fun openTheOneAtWork() {
        if (app == PhoneApp.code) return press(hasContentDescription("Phone test session.", substring = true) and hasClickAction())
        press(hasContentDescription("Open the side panel") and hasClickAction())
        val row = hasTestTag("rail-" + runner("/bot").getString("id"))
        compose.waitUntil(60_000) { compose.onAllNodes(row, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(row, useUnmergedTree = true).performClick()
        there(hasTestTag("bot-top-title") and hasContentDescription("Echo"))
    }

    private val inControl = hasContentDescription("Keyboard") and hasClickAction()
    private fun shell(command: String): String = android.os.ParcelFileDescriptor.AutoCloseInputStream(instrumentation.uiAutomation.executeShellCommand(command)).use { it.readBytes().decodeToString() }
    /** Android starts the app's window again, and `back` is there again; how long that took is said. */
    private fun startedAgain(scenario: ActivityScenario<Activity>, back: () -> Unit) {
        val began = SystemClock.uptimeMillis()
        scenario.recreate()
        back()
        Log.i("MossE2E", "screen on $app: back ${SystemClock.uptimeMillis() - began} ms after the window was started again")
    }

    /** The app's next window comes up as on a slow phone: `ms` go by as it is made, after the one before it is gone. */
    private fun slowly(ms: Long, run: () -> Unit) {
        val application = context.applicationContext as android.app.Application
        val slow = object : android.app.Application.ActivityLifecycleCallbacks {
            override fun onActivityCreated(a: Activity, kept: android.os.Bundle?) { SystemClock.sleep(ms) }
            override fun onActivityStarted(a: Activity) {}
            override fun onActivityResumed(a: Activity) {}
            override fun onActivityPaused(a: Activity) {}
            override fun onActivityStopped(a: Activity) {}
            override fun onActivitySaveInstanceState(a: Activity, out: android.os.Bundle) {}
            override fun onActivityDestroyed(a: Activity) {}
        }
        application.registerActivityLifecycleCallbacks(slow)
        try { run() } finally { application.unregisterActivityLifecycleCallbacks(slow) }
    }

    /** What a phone does by itself while a screen is watched: a change of the system's look (an overlay, as a new wallpaper brings one) leaves the page as it is, and a
     *  window that Android starts again comes back to the same computer's screen. */
    @Test fun theScreenPageStaysWhenAndroidStartsTheWindowAgain(): Unit = runBlocking {
        instrumentation.uiAutomation.grantRuntimePermission(context.packageName, "android.permission.POST_NOTIFICATIONS")
        card = runner("/screen/show")
        pair()
        val intent = Intent().setClassName(context, context.packageName + ".MainActivity").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        ActivityScenario.launch<Activity>(intent).use { scenario ->
            openScreen()
            there(inControl, 90_000)
            var first: Activity? = null
            scenario.onActivity { first = it }
            val overlay = "com.android.theme.font.notoserifsource"
            Log.i("MossE2E", "screen on $app: overlay ${shell("cmd overlay list").lines().firstOrNull { overlay in it }}")
            try {
                shell("cmd overlay enable --user 0 $overlay")
                val since = SystemClock.uptimeMillis()
                compose.waitUntil(30_000) { SystemClock.uptimeMillis() - since > 6_000 }
                var now: Activity? = null
                scenario.onActivity { now = it }
                Log.i("MossE2E", "screen on $app: after a change of the system's look the window is ${if (now === first) "the same" else "another"}, the page ${if (isThere(inControl)) "there" else "gone"}")
                if (!isThere(inControl)) keep("screen-on-engine-look-changed")
                assertTrue("the page after a change of the system's look", isThere(inControl))
            } finally { shell("cmd overlay disable --user 0 $overlay") }
            startedAgain(scenario) { there(inControl) }
            eventually("the card's bars on the phone again") { shown().toSet().size > 1 }
            keepDrawn("screen-on-engine-started-again")
            press(hasContentDescription("Done") and hasClickAction())
            compose.waitUntil(20_000) { !isThere(hasTestTag("screen-picture")) }
        }
    }

    /** A bot, in MOSS Code a coding session, works on the runner's screen by the engine's own calls: its card comes into the chat with the picture it took,
     *  a press opens the page where the person takes over, and the card goes when it is done. */
    @Test fun theComputerInUseIsInTheChatUntilTheTurnEnds(): Unit = runBlocking {
        instrumentation.uiAutomation.grantRuntimePermission(context.packageName, "android.permission.POST_NOTIFICATIONS")
        val code = app == PhoneApp.code
        runner(if (code) "/coding" else "/bot")
        pair()
        val intent = Intent().setClassName(context, context.packageName + ".MainActivity").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        ActivityScenario.launch<Activity>(intent).use {
            openTheOneAtWork()
            val card = hasTestTag("computer-card")
            assertFalse("a card before anything is used", isThere(card))
            try {
                val began = SystemClock.uptimeMillis()
                runner("/screen/work?of=" + if (code) "coding" else "bot")
                there(card and hasContentDescription((if (code) "MOSS Code" else "Echo") + " is using Studio: Writing in Notes"), 90_000)
                val picture = hasTestTag("computer-card-picture")
                try { compose.waitUntil(60_000) { compose.onAllNodes(picture, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() } } catch (e: ComposeTimeoutException) {
                    keep("screen-on-engine-card-stopped")
                    throw AssertionError("the card has no picture", e)
                }
                Log.i("MossE2E", "computer card on $app: with its picture ${SystemClock.uptimeMillis() - began} ms after the work began")
                keepDrawn("screen-on-engine-card")
                compose.onNode(card).performSemanticsAction(SemanticsActions.OnClick)
                there(hasTestTag("screen-take-over") and hasClickAction(), 90_000)
                there(hasTestTag("bot-screen-picture"))
                keepDrawn("screen-on-engine-card-page")
                press(hasContentDescription("Close") and hasClickAction())
                there(card)
                press(card)
                // Taken over: the screen is in the person's hands, and the one that worked there has stopped.
                val refused = runner("/screen/acts").getInt("refused")
                press(hasTestTag("screen-take-over") and hasClickAction())
                there(inControl, 90_000)
                eventually("it stopped") { runner("/screen/acts").getInt("refused") == refused + 1 }
                keepDrawn("screen-on-engine-card-taken")
                // Android starts the app's window again: still in control, and it isn't told to go on in between.
                val acted = runner("/screen/acts").getInt("acted")
                startedAgain(it) { there(inControl and hasClickAction()) }
                assertEquals("it went on meanwhile", acted, runner("/screen/acts").getInt("acted"))
                assertTrue("in the person's hands", runner("/screen/acts").getBoolean("held"))
                keepDrawn("screen-on-engine-card-taken-again")
                // A slow phone, whose window needs longer than the environment waits: the bot has its screen back by then and goes on, and the page takes it over once more.
                slowly(4_500) { startedAgain(it) { there(inControl and hasClickAction()) } }
                assertTrue("in the person's hands after a slow start", runner("/screen/acts").getBoolean("held"))
                assertTrue("it had its screen back in between", runner("/screen/acts").getInt("acted") > acted)
                keepDrawn("screen-on-engine-card-taken-slowly")
                val before = runner("/screen/acts").getInt("acted")
                press(hasTestTag("screen-done") and hasClickAction())
                eventually("it goes on") { runner("/screen/acts").getInt("acted") > before }
                assertFalse("given back", runner("/screen/acts").getBoolean("held"))
                press(hasContentDescription("Close") and hasClickAction())
            } finally { runner("/screen/done") }
            compose.waitUntil(60_000) { !isThere(card) }
            keepDrawn("screen-on-engine-card-gone")
            Log.i("MossE2E", "computer card on $app: it came, opened its page and went")
        }
    }
}
