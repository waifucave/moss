package com.waifucave.moss.phone.browser

import android.app.Activity
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Bitmap
import android.os.ParcelFileDescriptor
import android.util.Log
import android.webkit.WebView
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createEmptyComposeRule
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
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** The real app, a fresh pairing, the real OpenSky kernel and an offline sample route. Run in both packages. */
@RunWith(AndroidJUnit4::class)
class PhoneBrowserTest {
    @get:Rule val compose = createEmptyComposeRule()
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
            val page = compose.onNodeWithTag("phone-tab")
            compose.waitUntil(10_000) { compose.onAllNodesWithText("Harbour walks").fetchSemanticsNodes().isNotEmpty() }
            page.assertIsDisplayed()
            compose.onNodeWithText("Harbour walks").assertIsDisplayed()
            row("act")
            page.assertIsDisplayed().performTouchInput { click(Offset(36f, 36f)) }
            compose.onNodeWithTag("phone-tab-give-back").assertIsDisplayed()
            row("held")
            if (app == PhoneApp.moss) pictures(scenario)
            compose.onNodeWithTag("phone-tab-give-back").performClick()
            compose.waitUntil(10_000) { compose.onAllNodesWithTag("phone-tab-give-back").fetchSemanticsNodes().isEmpty() }
            row("foreground")
            row("finish")
            page.assertDoesNotExist()
        }
        client.unpair()
    }

    private fun pictures(scenario: ActivityScenario<Activity>) {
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
                    compose.waitUntil(10_000) {
                        var ready = false
                        scenario.onActivity { activity ->
                            val config = activity.resources.configuration
                            ready = (config.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES) == dark &&
                                (config.smallestScreenWidthDp >= 600) == (device == "tablet")
                        }
                        ready && compose.onAllNodesWithTag("phone-tab-give-back").fetchSemanticsNodes().isNotEmpty()
                    }
                    compose.onNodeWithTag("phone-tab").assertIsDisplayed()
                    compose.onNodeWithText("Harbour walks").assertIsDisplayed()
                    compose.waitForIdle()
                    val image = checkNotNull(instrumentation.uiAutomation.takeScreenshot())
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
