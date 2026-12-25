package com.waifucave.moss.phone

import android.view.WindowManager
import android.view.inspector.WindowInspector
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.foundation.layout.MutableWindowInsets
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.ui.*
import com.waifucave.moss.phone.vm.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** With the keyboard up the plus's menu stands over its top rows in a window that takes no focus; without one it is where it was. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
class OverKeysTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val inset = MutableWindowInsets(WindowInsets(bottom = 0))
    private val scale get() = compose.activity.resources.displayMetrics.density

    private fun show(code: Boolean, dark: Boolean = false) {
        val client = FakeEngineClient(if (code) FakeEngineClient.Scenario.composerControls else FakeEngineClient.Scenario.quiet)
        val source = if (code) ConversationModel.Source.OfSession(SampleData.sessions.first { it.id == "c2" }) else ConversationModel.Source.OfBot(SampleData.bots.first())
        val model = ConversationModel(source, client)
        val cards = CardsModel(client, if (code) PhoneApp.code else PhoneApp.moss, now = { SampleData.now })
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity, LocalStill provides true) {
                MossTheme(dark) { ConversationScreen(model, cards, onBack = {}, keyboardInsets = inset) }
            }
        }
        compose.waitUntil(20_000) { model.offers != null }
        compose.waitForIdle()
    }
    private fun keyboard(dp: Int) {
        compose.runOnUiThread { inset.insets = WindowInsets(bottom = (dp * scale).toInt()) }
        compose.waitForIdle()
    }
    private fun open() { compose.onNodeWithTag("composer-plus", useUnmergedTree = true).performClick(); compose.waitForIdle() }

    private fun overTheKeys(code: Boolean, dark: Boolean) {
        show(code, dark)
        keyboard(300)
        open()
        val card = compose.onNodeWithTag("over-keys-card").fetchSemanticsNode()
        compose.onNodeWithText("Photos").assertIsDisplayed()
        val flags = WindowInspector.getGlobalWindowViews().mapNotNull { it.layoutParams as? WindowManager.LayoutParams }.last().flags
        assertTrue("the menu's window takes no focus", flags and WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE != 0)
        assertEquals("nor asks for the keyboard", 0, flags and WindowManager.LayoutParams.FLAG_ALT_FOCUSABLE_IM)
        val top = compose.activity.window.decorView.height - 300 * scale
        println("OVER KEYS ${if (code) "code" else "moss"} card ${card.boundsInWindow} keyboard top $top")
        assertEquals("it reaches over the keyboard's top rows", top + 84 * scale, card.boundsInWindow.bottom, 2f)
        compose.onNodeWithContentDescription("Close").performTouchInput { click(androidx.compose.ui.geometry.Offset(right - 20, top + 40 * scale)) }
        compose.waitForIdle()
        compose.onNodeWithTag("over-keys").assertDoesNotExist()
        open()
        compose.onNodeWithTag("over-keys").assertExists()
        keyboard(0)
        compose.onNodeWithText("Photos").assertDoesNotExist()
    }

    @Test fun aBotsMenuInLight() = overTheKeys(code = false, dark = false)
    @Test fun aBotsMenuInDark() = overTheKeys(code = false, dark = true)
    @Test fun aSessionsMenuInLight() = overTheKeys(code = true, dark = false)
    @Test fun aSessionsMenuInDark() = overTheKeys(code = true, dark = true)

    @Test fun withAHardwareKeyboardsBarABotsMenuIsWhereItWas() {
        show(code = false)
        keyboard(48)
        open()
        compose.onNodeWithText("Photos").assertIsDisplayed()
        compose.onNodeWithTag("over-keys").assertDoesNotExist()
    }
}
