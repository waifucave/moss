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
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.concurrent.thread
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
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

    /** A page busy with itself for twenty seconds: the other tab opens and answers meanwhile, and the busy one closes at once. */
    @Test fun aPageWhoseScriptDoesntEndHoldsUpNoOtherTab(): Unit = runBlocking {
        val site = ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))
        val serves = thread(isDaemon = true) {
            while (true) {
                val visit = try { site.accept() } catch (_: IOException) { return@thread }
                visit.use {
                    val asked = it.getInputStream().bufferedReader()
                    while (!asked.readLine().isNullOrEmpty()) Unit
                    val page = "<!doctype html><title>A page</title><p>Hello"
                    it.getOutputStream().write("HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: ${page.length}\r\nConnection: close\r\n\r\n$page".toByteArray())
                }
            }
        }
        val said = CopyOnWriteArrayList<JSONObject>()
        val link = Channel<String?>(Channel.UNLIMITED)
        val browser = withContext(Dispatchers.Main) { PhoneBrowser(context).also { it.inFront(true) } }
        val serving = launch(Dispatchers.Default) { browser.serve(link.receiveAsFlow()) { said.add(JSONObject(it)) } }
        var last = 0
        fun ask(method: String, params: String): Int = (++last).also { link.trySend("""{"id":$it,"method":"$method","params":$params}""") }
        fun answer(id: Int) = said.firstOrNull { it.optInt("id") == id }
        suspend fun answered(id: Int, ms: Long): JSONObject = withTimeout(ms) {
            var got = answer(id)
            while (got == null) { delay(25); got = answer(id) }
            got
        }
        fun script(tab: String, js: String) = ask("tab.command",
            JSONObject().put("id", tab).put("command", JSONObject().put("kind", "cdp").put("method", "Runtime.evaluate").put("params", JSONObject().put("expression", js))).toString())
        fun open(tab: String) = ask("tab.open", """{"id":"$tab","owner":{"kind":"user"},"url":"http://127.0.0.1:${site.localPort}/"}""")
        /** Asked again only while the page isn't there yet. */
        suspend fun loaded(tab: String, ms: Long) = withTimeout(ms) {
            while (true) {
                val got = answered(script(tab, "6 * 7"), ms)
                if (got.getBoolean("ok")) { check(got.getJSONObject("value").getJSONObject("result").getInt("value") == 42); break }
                delay(100)
            }
        }
        try {
            check(answered(open("busy"), 10_000).getBoolean("ok"))
            loaded("busy", 20_000)
            val busy = script("busy", "(() => { const end = Date.now() + 20000; while (Date.now() < end) {} return 1; })()")
            val behind = ask("tab.command", """{"id":"busy","command":{"kind":"cdp","method":"Page.getFrameTree"}}""")
            delay(1_000)
            val began = SystemClock.uptimeMillis()
            check(answered(open("next"), 5_000).getBoolean("ok"))
            loaded("next", 10_000)
            check(answer(busy) == null) { "the busy page is still at it" }
            check(answer(behind) == null) { "a tab's requests keep their order" }
            check(answered(ask("tab.command", """{"id":"busy","command":{"kind":"close"}}"""), 5_000).getBoolean("ok"))
            check(answered(busy, 2_000).getJSONObject("error").getString("code") == "tab_closed")
            check(answered(behind, 2_000).getJSONObject("error").getString("code") == "no_tab")
            Log.i("MossE2E", "a busy page on $app held up nobody: the other tab and the close took ${SystemClock.uptimeMillis() - began} ms")
        } finally {
            link.close()
            serving.join()
            site.close()
            serves.join(2_000)
        }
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
