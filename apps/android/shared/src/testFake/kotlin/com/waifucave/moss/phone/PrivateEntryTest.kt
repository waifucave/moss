package com.waifucave.moss.phone

import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.EditText
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.waifucave.moss.phone.client.*
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class PrivateEntryTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private fun input(view: View): EditText? {
        if (view is EditText && view.contentDescription?.toString()?.endsWith("Paste or type it here") == true) return view
        if (view is ViewGroup) for (i in 0 until view.childCount) input(view.getChildAt(i))?.let { return it }
        return null
    }

    @Test fun privateInputIsProtectedRefusedAndNeverPostedToChat() {
        val l = FakeLaunch.of(AppLaunch.Screen.conversation, scenario = FakeEngineClient.Scenario.quiet, openID = "alpha").still()
        val fake = l.client()
        fake.setConversation("s_alpha", listOf(ChatMessage("example", MessageRole.user, "Open my calendar", 1000)))
        val request = SecretPrompt("sample", "alpha", "Calendar access", "Read the schedule", false)
        fake.showPrompts(listOf(request.copy(request = "other", bot = "luna")))
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) {
                MossApp(fake, l.launch, false)
            }
        }
        compose.onNodeWithTag("private-entry-card").assertDoesNotExist()
        compose.runOnIdle { fake.showPrompts(listOf(request)) }
        compose.onNodeWithTag("private-entry-card").assertIsDisplayed()
        val window = compose.activity.window
        val first = compose.runOnIdle {
            assertTrue(window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0)
            val field = requireNotNull(input(window.decorView))
            assertFalse(field.isSaveEnabled)
            assertFalse(field.isSaveFromParentEnabled)
            assertFalse(field.onTextContextMenuItem(android.R.id.copy))
            field.setText("example-only")
            field
        }
        compose.onNodeWithText("Not now").performClick()
        compose.onNodeWithTag("private-entry-card").assertDoesNotExist()
        compose.onNodeWithTag("private-entry-saved").assertDoesNotExist()
        compose.runOnIdle { assertTrue(first.text.isEmpty()) }
        compose.runOnIdle { fake.showPrompts(listOf(request.copy(request = "another"))) }
        compose.onNodeWithTag("private-entry-card").assertIsDisplayed()
        compose.runOnIdle {
            val field = requireNotNull(input(window.decorView))
            assertTrue(field.text.isEmpty())
            field.setText("sample-only")
        }
        compose.onNodeWithText("Save").performClick()
        compose.onNodeWithTag("private-entry-card").assertDoesNotExist()
        compose.onNodeWithTag("private-entry-saved").assertIsDisplayed()
        compose.onNodeWithText("sample-only", substring = true).assertDoesNotExist()
        compose.runOnIdle { assertEquals(0, window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE) }
    }
}
