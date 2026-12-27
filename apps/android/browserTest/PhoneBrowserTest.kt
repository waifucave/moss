package com.waifucave.moss.phone.browser

import android.app.Activity
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Rect
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.util.Log
import android.view.InputDevice
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import android.view.inspector.WindowInspector
import android.webkit.WebView
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.waifucave.moss.phone.engine.Engines
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.vm.PairingModel
import com.waifucave.moss.phonecore.RelayChoice
import java.io.File
import java.net.Socket
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import org.junit.Test
import org.junit.runner.RunWith

/** The real app, a fresh pairing, the real OpenSky kernel and an offline sample route. Run in both packages. */
@RunWith(AndroidJUnit4::class)
class PhoneBrowserTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext
    private val app = if (context.packageName.endsWith(".code.android")) PhoneApp.code else PhoneApp.moss

    private fun request(path: String): String = Socket("10.0.2.2", 8790).use { socket ->
        socket.soTimeout = 90_000
        socket.getOutputStream().write("GET $path HTTP/1.1\r\nHost: 10.0.2.2\r\nConnection: close\r\n\r\n".toByteArray())
        val raw = socket.getInputStream().readBytes().decodeToString()
        val body = raw.substringAfter("\r\n\r\n")
        check(raw.startsWith("HTTP/1.1 200")) { if (path.startsWith("/browser")) body else "Pairing request failed." }
        body
    }

    private fun row(name: String) {
        check(request("/browser?step=$name&app=$app") == "true")
        Log.i("MossE2E", "OpenSky js on $app: $name passed")
    }

    // Use the device's input dispatcher and the visible window. The Compose test rule's Espresso
    // dependency expects an InputManager method that Android 17 no longer has.
    private fun View.page(): WebView? {
        if (!isShown || width == 0 || height == 0) return null
        if (this is WebView && title == "Harbour walks") return this
        if (this is ViewGroup) for (i in 0 until childCount) getChildAt(i).page()?.let { return it }
        return null
    }

    private fun onPage(block: (WebView) -> Unit): Boolean {
        var found = false
        instrumentation.runOnMainSync {
            WindowInspector.getGlobalWindowViews().firstNotNullOfOrNull { it.page() }?.let {
                block(it)
                found = true
            }
        }
        return found
    }

    private fun bounds(label: String): Rect? {
        fun find(node: AccessibilityNodeInfo): Rect? {
            if (node.isVisibleToUser && (node.text?.toString() == label || node.contentDescription?.toString() == label)) {
                return Rect().also { node.getBoundsInScreen(it) }
            }
            for (i in 0 until node.childCount) {
                val child = node.getChild(i) ?: continue
                find(child)?.let { return it }
            }
            return null
        }
        return instrumentation.uiAutomation.rootInActiveWindow?.let(::find)
    }

    private fun tap(x: Float, y: Float) {
        val down = SystemClock.uptimeMillis()
        for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
            val event = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action, x, y, 0)
            event.source = InputDevice.SOURCE_TOUCHSCREEN
            try { check(instrumentation.uiAutomation.injectInputEvent(event, true)) } finally { event.recycle() }
        }
    }

    private suspend fun shown(what: String, ready: () -> Boolean) {
        val end = SystemClock.uptimeMillis() + 10_000
        while (!ready()) {
            check(SystemClock.uptimeMillis() < end) { "Waiting for $what" }
            delay(50)
        }
        instrumentation.waitForIdleSync()
    }

    @Test fun agentAndPersonUseTheSameTab(): Unit = runBlocking {
        Log.i("MossE2E", "WebView " + WebView.getCurrentWebViewPackage()?.versionName)
        instrumentation.uiAutomation.grantRuntimePermission(context.packageName, "android.permission.POST_NOTIFICATIONS")
        val client = Engines.client(context, app, RelayChoice.Disabled)
        client.unpair()
        val offer = JSONObject(request("/pair"))
        val pairing = PairingModel(client, app)
        pairing.scanned(offer.getString("qr"))
        val proposal = (pairing.step as PairingModel.Step.Confirming).proposal
        check(proposal.words == request("/words?pairing=" + offer.getString("pairingId")).split(" "))
        pairing.confirm()
        check(pairing.step is PairingModel.Step.Paired)
        withTimeout(60_000) {
            while (client.connectionState() != com.waifucave.moss.phone.model.ConnectionState.Connected) delay(100)
        }
        row("background")
        val intent = Intent().setClassName(context, context.packageName + ".MainActivity").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        ActivityScenario.launch<Activity>(intent).use { scenario ->
            row("foreground")
            row("open")
            shown("the page and its title") { onPage {} && bounds("Harbour walks") != null }
            row("act")
            val point = IntArray(2)
            check(onPage { it.getLocationOnScreen(point) })
            tap(point[0] + 52f, point[1] + 52f)
            shown("Give back") { bounds("Give back") != null }
            row("held")
            if (app == PhoneApp.moss) pictures(scenario)
            shown("the held page") { onPage {} && bounds("Give back") != null }
            val button = checkNotNull(bounds("Give back"))
            tap(button.exactCenterX(), button.exactCenterY())
            shown("the released page") { onPage {} && bounds("Give back") == null }
            row("foreground")
            row("finish")
            shown("the tab to close") { !onPage {} }
        }
        client.unpair()
    }

    private suspend fun pictures(scenario: ActivityScenario<Activity>) {
        fun system(command: String) {
            ParcelFileDescriptor.AutoCloseInputStream(instrumentation.uiAutomation.executeShellCommand(command)).use { it.readBytes() }
        }
        val dir = File(requireNotNull(InstrumentationRegistry.getArguments().getString("additionalTestOutputDir")))
        dir.mkdirs()
        try {
            for (device in listOf("phone", "tablet")) {
                if (device == "tablet") {
                    system("wm size 1920x1280")
                    system("wm density 240")
                }
                for (dark in listOf(false, true)) {
                    system("cmd uimode night " + if (dark) "yes" else "no")
                    shown("the held tab in the selected appearance and size") {
                        var ready = false
                        scenario.onActivity { activity ->
                            val config = activity.resources.configuration
                            ready = (config.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES) == dark &&
                                (config.smallestScreenWidthDp >= 600) == (device == "tablet")
                        }
                        ready && onPage {} && bounds("Give back") != null && bounds("Harbour walks") != null
                    }
                    lateinit var image: Bitmap
                    check(onPage { page ->
                        val root = page.rootView
                        image = Bitmap.createBitmap(root.width, root.height, Bitmap.Config.ARGB_8888)
                        root.draw(Canvas(image))
                    })
                    val theme = if (dark) "dark" else "light"
                    File(dir, "android-$device-browser-$theme.png").outputStream().use { check(image.compress(Bitmap.CompressFormat.PNG, 100, it)) }
                    image.recycle()
                }
            }
        } finally {
            system("wm size reset")
            system("wm density reset")
            system("cmd uimode night no")
        }
    }
}
